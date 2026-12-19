// Per-IP token buckets for the OAuth endpoints. In memory, per replica: a restart or a second replica resets them,
// which is acceptable for abuse control (DECISIONS.md). Answers 429 with a JSON body and Retry-After.
import type { NextFunction, Request, Response } from "express";
import crypto from "node:crypto";
import { log } from "./log.js";

// Random per process and never stored, so a tag shows only whether two requests share an address.
const SHAPE_SALT = crypto.randomBytes(16);
const tag = (ip: string | undefined) => (ip ? crypto.createHmac("sha256", SHAPE_SALT).update(ip).digest("hex").slice(0, 6) : "none");

export interface BucketSpec {
  /** Burst size: requests allowed at once from one IP. */
  capacity: number;
  /** Sustained rate: tokens added per minute. */
  perMinute: number;
}

/** Limits per route. /register and /token are called by client back ends (claude.ai, for one), which share IPs. */
export const RATE_LIMITS = {
  register: { capacity: 60, perMinute: 120 },
  authorize: { capacity: 30, perMinute: 60 },
  consent: { capacity: 20, perMinute: 20 },
  token: { capacity: 300, perMinute: 600 },
} as const satisfies Record<string, BucketSpec>;

const MAX_KEYS = 50_000;

export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private now: () => number = Date.now) {}

  /** Takes one token. Returns 0 when allowed, otherwise the seconds until one is available. */
  take(key: string, spec: BucketSpec): number {
    const t = this.now();
    const ratePerMs = spec.perMinute / 60_000;
    let b = this.buckets.get(key);
    if (b) {
      b.tokens = Math.min(spec.capacity, b.tokens + (t - b.at) * ratePerMs);
      b.at = t;
      this.buckets.delete(key); // re-insert so Map order tracks recency for eviction
    } else {
      b = { tokens: spec.capacity, at: t };
      if (this.buckets.size >= MAX_KEYS) this.buckets.delete(this.buckets.keys().next().value!);
    }
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - b.tokens) / ratePerMs / 1000));
  }

  get size(): number {
    return this.buckets.size;
  }
}

/**
 * The client IP. Measured live (DECISIONS 53): Railway's edge sets X-Real-IP to the client address and rewrites
 * X-Forwarded-For as "<client>, <edge node>", discarding what the client sent. The rightmost entry varies by edge
 * node, so it cannot key a bucket. `header` is configurable for another proxy in front (cf-connecting-ip behind
 * proxied Cloudflare); empty means the socket address (no proxy).
 */
export function clientIp(req: Request, header = "x-real-ip"): string {
  const v = header ? req.headers[header] : undefined;
  const first = (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || "unknown";
}

/** Address class only (never the address): enough to see which forwarding header holds the client. */
function addrClass(ip: string | undefined): string {
  if (!ip) return "none";
  const v = ip.replace(/^::ffff:/, "");
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|fd|fc|::1$)/i.test(v)) return "private";
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v)) return "cgnat";
  return v.includes(":") ? "public6" : "public4";
}

let shapesLogged = 0;
/** Logs the shape of the first few forwarded requests after boot (counts and address classes, no addresses). */
function logForwardShape(req: Request): void {
  if (shapesLogged >= 5) return;
  shapesLogged++;
  const xff = String(req.headers["x-forwarded-for"] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const real = req.headers["x-real-ip"] as string | undefined;
  const envoy = req.headers["x-envoy-external-address"] as string | undefined;
  log("info", "forward_shape", {
    xff_count: xff.length,
    xff_classes: xff.map(addrClass).join(","),
    xff_tags: xff.map(tag).join(","),
    socket_class: addrClass(req.socket.remoteAddress),
    socket_tag: tag(req.socket.remoteAddress),
    x_real_ip_tag: tag(real),
    x_real_ip: real ? addrClass(real) : "absent",
    x_real_ip_position: real ? xff.indexOf(real.trim()) : -2,
    envoy_external: envoy ? addrClass(envoy) : "absent",
    envoy_position: envoy ? xff.indexOf(envoy.trim()) : -2,
  });
}

export function rateLimit(limiter: RateLimiter, name: keyof typeof RATE_LIMITS, ipHeader = "x-real-ip") {
  const spec = RATE_LIMITS[name];
  return (req: Request, res: Response, next: NextFunction) => {
    logForwardShape(req);
    const wait = limiter.take(`${name}:${clientIp(req, ipHeader)}`, spec);
    if (wait === 0) return next();
    log("warn", "rate_limited", { route: name });
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ error: "rate_limited", error_description: `Too many requests. Try again in ${wait} seconds.` });
  };
}
