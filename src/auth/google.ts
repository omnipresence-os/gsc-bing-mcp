// Upstream Google OAuth (Search Console + Indexing API). Credentials never leave this module unencrypted except as
// short-lived access credentials held in memory.

export type FetchFn = typeof fetch;

export const GOOGLE_SCOPES = {
  read: "https://www.googleapis.com/auth/webmasters.readonly",
  write: "https://www.googleapis.com/auth/webmasters",
  indexing: "https://www.googleapis.com/auth/indexing",
} as const;

export type GoogleScopeLevel = keyof typeof GOOGLE_SCOPES;

export const GOOGLE_ENDPOINTS = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  exchange: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
} as const;

export function googleRedirectUri(baseUrl: string): string {
  return `${baseUrl}/oauth/google/callback`;
}

/** True when the granted scopes satisfy a level. The full webmasters scope implies read. */
export function hasGoogleScope(granted: string[], level: GoogleScopeLevel): boolean {
  if (level === "read") return granted.includes(GOOGLE_SCOPES.read) || granted.includes(GOOGLE_SCOPES.write);
  return granted.includes(GOOGLE_SCOPES[level]);
}

export function buildGoogleAuthUrl(opts: { clientId: string; baseUrl: string; state: string; scopes: string[]; loginHint?: string }): string {
  const u = new URL(GOOGLE_ENDPOINTS.authorize);
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", googleRedirectUri(opts.baseUrl));
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", ["openid", "email", ...opts.scopes].join(" "));
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("include_granted_scopes", "true"); // incremental consent
  u.searchParams.set("prompt", "consent"); // guarantees a refresh credential is returned
  u.searchParams.set("state", opts.state);
  if (opts.loginHint) u.searchParams.set("login_hint", opts.loginHint);
  return u.toString();
}

export interface GoogleGrantResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

export class UpstreamAuthError extends Error {
  /**
   * @param status HTTP status from the OAuth endpoint (0 if no response)
   * @param code   the OAuth "error" field, only when the body was JSON with a string "error"; otherwise undefined
   */
  constructor(public provider: "google" | "bing", message: string, public status = 0, public code?: string) {
    super(message);
    this.name = "UpstreamAuthError";
  }
}

/** Parses an OAuth endpoint response. Throws UpstreamAuthError with status and exact error code on failure. */
export async function readOAuthResponse(provider: "google" | "bing", res: Response): Promise<any> {
  const text = await res.text();
  let body: any = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const code = body && typeof body === "object" && typeof body.error === "string" ? body.error : undefined;
  if (!res.ok) {
    // Only the status and OAuth error code are surfaced, never the request or response body.
    throw new UpstreamAuthError(provider, `oauth endpoint ${res.status}: ${code ?? "unrecognized error body"}`, res.status, code);
  }
  if (!body || typeof body !== "object") throw new UpstreamAuthError(provider, `oauth endpoint ${res.status}: non-JSON success body`, res.status);
  return body;
}

async function postForm(fetchFn: FetchFn, url: string, form: Record<string, string>): Promise<any> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  return readOAuthResponse("google", res);
}

export async function exchangeGoogleCode(fetchFn: FetchFn, opts: { clientId: string; clientSecret: string; baseUrl: string; code: string }): Promise<GoogleGrantResponse> {
  return postForm(fetchFn, GOOGLE_ENDPOINTS.exchange, {
    code: opts.code,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    redirect_uri: googleRedirectUri(opts.baseUrl),
    grant_type: "authorization_code",
  });
}

export async function refreshGoogle(fetchFn: FetchFn, opts: { clientId: string; clientSecret: string; refresh: string }): Promise<GoogleGrantResponse> {
  return postForm(fetchFn, GOOGLE_ENDPOINTS.exchange, {
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    refresh_token: opts.refresh,
    grant_type: "refresh_token",
  });
}

export async function revokeGoogle(fetchFn: FetchFn, credential: string): Promise<boolean> {
  const res = await fetchFn(GOOGLE_ENDPOINTS.revoke, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: credential }).toString(),
  });
  return res.ok;
}

/**
 * Reads the subject and email from an ID token. It came straight from Google's endpoint over TLS in the code
 * exchange, so per OpenID Connect Core 3.1.3.7 its signature does not need re-verification here.
 */
export function decodeIdToken(idToken: string): { sub: string; email: string | null; emailVerified: boolean; name: string | null } {
  const part = idToken.split(".")[1];
  if (!part) throw new Error("malformed id_token");
  const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  if (!payload.sub) throw new Error("id_token has no sub");
  return {
    sub: String(payload.sub),
    email: payload.email ? String(payload.email) : null,
    // Google sends a boolean; only an explicit true counts.
    emailVerified: payload.email_verified === true || payload.email_verified === "true",
    // Present only when the profile scope was granted; sign-in does not ask for it, so this is usually null.
    name: typeof payload.name === "string" && payload.name ? payload.name : null,
  };
}
