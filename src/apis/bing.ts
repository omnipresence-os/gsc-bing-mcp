// Client for the Bing Webmaster Tools JSON API: https://www.bing.com/webmaster/api.svc/json/<Method>
// (the host Microsoft's OAuth documentation uses). Get* methods are HTTP GET with query parameters, except the
// few listed in POST_GETTERS; all others are HTTP POST with a JSON body.
// Responses are wrapped as {"d": ...}; WCF dates look like "/Date(1700000000000-0800)/".
import type { FetchFn } from "../auth/google.js";
import type { BingAuth } from "../auth/providers.js";
import { ApiError } from "./gsc.js";

export const BING_API_BASE = "https://www.bing.com/webmaster/api.svc/json";

/** Get* methods that are WebInvoke (POST) rather than WebGet, per the method pages. */
export const POST_GETTERS = new Set(["GetChildrenUrlInfo"]);

const WCF_DATE =/^\/Date\((-?\d+)([+-]\d{4})?\)\/$/;

/** Recursively converts WCF date strings to ISO-8601. */
export function normalizeBing(value: unknown): unknown {
  if (typeof value === "string") {
    const m = WCF_DATE.exec(value);
    return m ? new Date(Number(m[1])).toISOString() : value;
  }
  if (Array.isArray(value)) return value.map(normalizeBing);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__type") continue;
      out[k] = normalizeBing(v);
    }
    return out;
  }
  return value;
}

/** ISO date (or Date) to the WCF format Bing expects in POST bodies. */
export function toWcfDate(d: string | Date): string {
  const t = typeof d === "string" ? Date.parse(d) : d.getTime();
  if (Number.isNaN(t)) throw new Error(`Invalid date: ${String(d)}`);
  return `/Date(${t})/`;
}

export class BingClient {
  constructor(private fetchFn: FetchFn, private getAuth: () => Promise<BingAuth>, private base = BING_API_BASE) {}

  async call(method: string, params: Record<string, unknown> = {}, httpMethod?: "GET" | "POST"): Promise<unknown> {
    const auth = await this.getAuth();
    const isGet = httpMethod ? httpMethod === "GET" : method.startsWith("Get") && !POST_GETTERS.has(method);
    const url = new URL(`${this.base}/${method}`);
    const headers: Record<string, string> = {};
    if (auth.kind === "api_key") url.searchParams.set("apikey", auth.apiKey);
    else headers.authorization = `Bearer ${auth.bearer}`;
    let body: string | undefined;
    if (isGet) {
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null) continue;
        url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
      }
    } else {
      headers["content-type"] = "application/json; charset=utf-8";
      body = JSON.stringify(params);
    }
    const res = await this.fetchFn(url.toString(), { method: isGet ? "GET" : "POST", headers, body });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.Message ?? json?.message ?? `HTTP ${res.status}`;
      throw new ApiError("bing", res.status, String(msg));
    }
    return normalizeBing(json && typeof json === "object" && "d" in json ? json.d : json);
  }
}
