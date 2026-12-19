import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { newDb } from "pg-mem";
import { loadConfig, type Config } from "../src/config.js";
import { migrate, type Db } from "../src/db/index.js";
import { createApp, type App } from "../src/server.js";
import { setLogSink } from "../src/log.js";

export const TEST_KEY = crypto.randomBytes(32).toString("base64");

export function testConfig(over: Partial<Config> = {}, env: Record<string, string> = {}): Config {
  const base = loadConfig({
    TOKEN_ENCRYPTION_KEY: TEST_KEY,
    PUBLIC_BASE_URL: "http://localhost:9999",
    GOOGLE_CLIENT_ID: "google-client-id",
    GOOGLE_CLIENT_SECRET: "test-google-client-pw",
    BING_CLIENT_ID: "bing-client-id",
    BING_CLIENT_SECRET: "test-bing-client-pw",
    ADMIN_TOKEN: "admin-test-value",
    ...env,
  } as NodeJS.ProcessEnv);
  return { ...base, ...over };
}

export async function memDb(): Promise<Db> {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const db = new Pool() as unknown as Db;
  await migrate(db);
  return db;
}

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Responder = (url: URL, call: Call) => { status?: number; json?: unknown; text?: string; hang?: boolean; networkError?: boolean } | undefined;

/** A fake fetch for upstream APIs. Handlers run in order; the first one that returns a response wins. */
export class MockUpstream {
  calls: Call[] = [];
  handlers: Responder[] = [];

  on(h: Responder): this {
    this.handlers.push(h);
    return this;
  }

  fetch = async (input: any, init: any = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v);
    const call: Call = { url: url.toString(), method: (init.method ?? "GET").toUpperCase(), headers, body: init.body };
    this.calls.push(call);
    for (const h of this.handlers) {
      const r = h(url, call);
      if (r) {
        if (r.hang) return new Promise<Response>(() => {});
        if (r.networkError) throw new TypeError("fetch failed");
        const body = r.text ?? (r.json === undefined ? "" : JSON.stringify(r.json));
        return new Response(body, { status: r.status ?? 200, headers: { "content-type": "application/json" } });
      }
    }
    return new Response(JSON.stringify({ error: { message: `unmocked ${call.method} ${url}` } }), { status: 599 });
  };

  callsTo(fragment: string): Call[] {
    return this.calls.filter((c) => c.url.includes(fragment));
  }
}

export function idToken(sub: string, email: string, extra: Record<string, unknown> = {}): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "RS256" })}.${b({ sub, email, iss: "https://accounts.google.com", ...extra })}.sig`;
}

/** Google OAuth endpoint mock: hands out access credentials and echoes configured scopes. */
export function mockGoogleOAuth(up: MockUpstream, opts: { scope: string; sub?: string; email?: string; claims?: Record<string, unknown> }) {
  up.on((u, c) => {
    if (u.hostname !== "oauth2.googleapis.com") return;
    if (u.pathname === "/revoke") return { json: {} };
    const form = new URLSearchParams(c.body ?? "");
    if (form.get("grant_type") === "authorization_code") {
      return { json: { access_token: "ya29.fresh", expires_in: 3599, refresh_token: "1//upstream-refresh", scope: opts.scope, id_token: idToken(opts.sub ?? "sub-123", opts.email ?? "owner@example.com", opts.claims) } };
    }
    if (form.get("grant_type") === "refresh_token") {
      return { json: { access_token: "ya29.refreshed", expires_in: 3599, scope: opts.scope } };
    }
  });
}

export async function listen(app: App["app"]): Promise<{ base: string; close: () => Promise<void> }> {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

export async function makeApp(over: Partial<Config> = {}) {
  const up = new MockUpstream();
  const db = await memDb();
  const cfg = testConfig(over);
  const app = createApp({ cfg, db, fetchFn: up.fetch as unknown as typeof fetch });
  return { up, db, cfg, ...app };
}

/** Captures log lines for assertions (and keeps test output quiet). */
export function captureLogs(): string[] {
  const lines: string[] = [];
  setLogSink((l) => lines.push(l));
  return lines;
}

export const GSC_SCOPES = {
  read: "https://www.googleapis.com/auth/webmasters.readonly",
  write: "https://www.googleapis.com/auth/webmasters",
  indexing: "https://www.googleapis.com/auth/indexing",
};

/** A minimal browser cookie jar for multi-step flows. */
export class Jar {
  m = new Map<string, string>();
  take(res: Response): this {
    for (const c of res.headers.getSetCookie()) {
      const kv = c.split(";")[0]!;
      const i = kv.indexOf("=");
      const k = kv.slice(0, i).trim();
      if (/max-age=0(;|$)/i.test(c.replace(/\s/g, ""))) this.m.delete(k);
      else this.m.set(k, kv.slice(i + 1));
    }
    return this;
  }
  header(): string {
    return [...this.m].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

/** Reads a hidden form field from the consent page. */
export function formField(html: string, name: string): string {
  const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`));
  if (!m) throw new Error(`no ${name} field on the page`);
  return m[1]!.replace(/&amp;/g, "&");
}

/**
 * Opens /authorize in a browser (the jar) and, when the consent page shows, answers it. Returns the final response:
 * a 302 to Google on Allow (or straight away when the browser already approved this client).
 */
export async function passConsent(base: string, qs: URLSearchParams | string, opts: { jar?: Jar; action?: "allow" | "cancel"; trial?: boolean } = {}) {
  const jar = opts.jar ?? new Jar();
  const page = await fetch(`${base}/authorize?${qs}`, { redirect: "manual", headers: { cookie: jar.header() } });
  jar.take(page);
  if (page.status !== 200) return { res: page, jar, skipped: true, html: "" };
  const html = await page.text();
  const form = new URLSearchParams({ state: formField(html, "state"), csrf: formField(html, "csrf"), action: opts.action ?? "allow" });
  if (opts.trial) form.set("omni_trial", "on");
  const res = await fetch(`${base}/authorize/consent`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.header() },
    body: form.toString(),
  });
  jar.take(res);
  return { res, jar, skipped: false, html };
}
