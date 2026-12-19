// Upstream Bing Webmaster Tools auth: OAuth 2.0 (webmaster.read / webmaster.manage) or a user API key.
// Source: https://learn.microsoft.com/en-us/bingwebmaster/oauth2
import { readOAuthResponse, UpstreamAuthError, type FetchFn } from "./google.js";

export const BING_ENDPOINTS = {
  authorize: "https://www.bing.com/webmasters/oauth/authorize",
  exchange: "https://www.bing.com/webmasters/oauth/token",
} as const;

export const BING_SCOPES = {
  read: "webmaster.read",
  manage: "webmaster.manage",
} as const;

export type BingScopeLevel = keyof typeof BING_SCOPES;

export function bingRedirectUri(baseUrl: string): string {
  return `${baseUrl}/oauth/bing/callback`;
}

/** An API key has full account access; OAuth access depends on the granted scope. */
export function hasBingScope(authType: "oauth" | "api_key", granted: string[], level: BingScopeLevel): boolean {
  if (authType === "api_key") return true;
  if (level === "read") return granted.includes(BING_SCOPES.read) || granted.includes(BING_SCOPES.manage);
  return granted.includes(BING_SCOPES.manage);
}

export function buildBingAuthUrl(opts: { clientId: string; baseUrl: string; state: string; level: BingScopeLevel }): string {
  const u = new URL(BING_ENDPOINTS.authorize);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", bingRedirectUri(opts.baseUrl));
  u.searchParams.set("scope", BING_SCOPES[opts.level]);
  u.searchParams.set("state", opts.state);
  return u.toString();
}

export interface BingGrantResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

async function postForm(fetchFn: FetchFn, form: Record<string, string>): Promise<BingGrantResponse> {
  const res = await fetchFn(BING_ENDPOINTS.exchange, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const body = await readOAuthResponse("bing", res);
  if (!body.access_token) throw new UpstreamAuthError("bing", `oauth endpoint ${res.status}: no access_token`, res.status);
  return body;
}

export function exchangeBingCode(fetchFn: FetchFn, opts: { clientId: string; clientSecret: string; baseUrl: string; code: string }): Promise<BingGrantResponse> {
  return postForm(fetchFn, {
    code: opts.code,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    redirect_uri: bingRedirectUri(opts.baseUrl),
    grant_type: "authorization_code",
  });
}

export function refreshBing(fetchFn: FetchFn, opts: { clientId: string; clientSecret: string; refresh: string }): Promise<BingGrantResponse> {
  return postForm(fetchFn, {
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    refresh_token: opts.refresh,
    grant_type: "refresh_token",
  });
}
