// OAuth 2.1 authorization server for MCP clients (RFC 8414 metadata, RFC 9728 protected resource metadata,
// RFC 7591 dynamic client registration, PKCE S256). Sign-in is delegated to Google; Bing is connected later.
// Pattern adapted from the Omnipresence MCP connector (not imported).
import crypto from "node:crypto";
import express, { type Request, type Response, type NextFunction, type Router } from "express";
import { omniTrialEnabled, type Config } from "../config.js";
import type { Store } from "../store.js";
import { buildGoogleAuthUrl, decodeIdToken, exchangeGoogleCode, GOOGLE_SCOPES, type FetchFn, type GoogleScopeLevel } from "./google.js";
import { buildBingAuthUrl, BING_SCOPES, exchangeBingCode, type BingScopeLevel } from "./bing.js";
import { hashToken, safeEqualHex, verifyPkce } from "./crypto.js";
import { BingClient } from "../apis/bing.js";
import { errInfo, log } from "../log.js";
import { LEGACY_MCP_PATH, MCP_PATH, PRM_PATH, clientHash, legacyMcpUrl, logLegacyResourceToken, mcpUrl, prmUrlForPath, resourceForPath } from "../endpoint.js";
import { RateLimiter, rateLimit } from "../rate-limit.js";
import { OMNI_TRIAL_SOURCE, startOmniTrial } from "../omni-trial.js";
import type { AuthRequest } from "../store.js";

export const MCP_SCOPE = "gsc:read gsc:write";

export function cors(methods: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", methods);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}

function oauthError(res: Response, error: string, description: string, status = 400) {
  res.status(status).json({ error, error_description: description });
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function page(title: string, body: string, brand: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title === brand ? esc(brand) : `${esc(title)} | ${esc(brand)}`}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:60px auto;padding:0 20px;color:#111;line-height:1.5}h1{font-size:22px}a.btn,button{display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;border:0;font-size:15px;cursor:pointer}input{width:100%;padding:10px;font-size:15px;border:1px solid #ccc;border-radius:8px;box-sizing:border-box;margin:8px 0}.muted{color:#666;font-size:14px}button.secondary{background:#fff;color:#111;border:1px solid #ccc;margin-left:8px}label.check{display:flex;gap:10px;align-items:flex-start;font-size:14px;margin:18px 0}label.check input{width:auto;margin:3px 0 0}hr{border:0;border-top:1px solid #eee;margin:28px 0}</style></head>
<body><h1>${esc(title)}</h1>${body}<p class="muted">${esc(brand)} &middot; <a href="/privacy">Privacy</a></p></body></html>`;
}

function validRedirect(uri: unknown): boolean {
  if (typeof uri !== "string") return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]")) return true;
    // Native-app custom schemes (e.g. cursor://) are allowed per RFC 8252, but never javascript: or data:.
    return !["http:", "javascript:", "data:", "file:", "vbscript:"].includes(u.protocol) && /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
  } catch {
    return false;
  }
}

export function authorizationServerMetadata(cfg: Config) {
  return {
    issuer: cfg.baseUrl,
    authorization_endpoint: `${cfg.baseUrl}/authorize`,
    token_endpoint: `${cfg.baseUrl}/token`,
    registration_endpoint: `${cfg.baseUrl}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: MCP_SCOPE.split(" "),
    service_documentation: "https://github.com/omnipresence-os/gsc-bing-mcp",
  };
}

/**
 * RFC 9728 metadata. The canonical document advertises MCP_PATH. The legacy path-suffixed document advertises the
 * legacy alias, because MCP clients reject metadata whose resource is not a prefix of the URL they connected to.
 */
export function protectedResourceMetadata(cfg: Config, endpointPath: string = MCP_PATH) {
  return {
    resource: resourceForPath(cfg.baseUrl, endpointPath),
    authorization_servers: [cfg.baseUrl],
    bearer_methods_supported: ["header"],
    scopes_supported: MCP_SCOPE.split(" "),
    resource_documentation: "https://github.com/omnipresence-os/gsc-bing-mcp",
  };
}

type AuthFields = Pick<AuthRequest, "client_id" | "redirect_uri" | "code_challenge" | "client_state" | "scope" | "resource">;

export function oauthRouter(cfg: Config, store: Store, fetchFn: FetchFn): Router {
  const r = express.Router();
  const brand = cfg.brandName;
  const html = (res: Response, title: string, body: string, status = 200) => res.status(status).type("html").send(page(title, body, brand));
  const limiter = new RateLimiter();
  const rl = (name: Parameters<typeof rateLimit>[1]) => rateLimit(limiter, name, cfg.clientIpHeader);

  // ---------- cookies (HttpOnly, signed with keys derived from the encryption key) ----------
  const secureCookie = cfg.baseUrl.startsWith("https://");
  const cookie = (name: string, value: string, maxAge: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie ? "; Secure" : ""}`;
  const readCookie = (req: Request, name: string): string | undefined => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0 && part.slice(0, i).trim() === name) {
        try {
          return decodeURIComponent(part.slice(i + 1).trim());
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  };
  const safeEq = (a: string | undefined, b: string): boolean => !!a && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const consentKey = crypto.createHmac("sha256", cfg.encryptionKey).update("gsc-mcp consent v1").digest();
  const mac = (msg: string) => crypto.createHmac("sha256", consentKey).update(msg).digest("base64url");

  // ---------- consent page state ----------
  // CSRF: the form token is an HMAC over the consent state AND a random per-browser nonce held in an HttpOnly cookie,
  // so a form posted from another site, or a token copied from the attacker's own browser, never validates.
  const CSRF_COOKIE = "gmcp_csrf";
  const csrfToken = (state: string, nonce: string) => mac(`csrf:${hashToken(state)}:${nonce}`);
  // Flow binding: the Google callback for an MCP authorize only completes in the browser that approved it. Without
  // this, an attacker could approve their own request and send the victim the resulting Google link.
  const flowCookieName = (state: string) => `gmcp_flow_${hashToken(state).slice(0, 16)}`;
  const flowValue = (state: string) => mac(`flow:${hashToken(state)}`);
  // Remembered approvals: one signed cookie listing (client_id, redirect_uri) pairs this browser approved.
  const APPROVED_COOKIE = "gmcp_approved";
  const APPROVED_MAX = 20;
  const APPROVED_TTL_SEC = 90 * 86400;
  const approvalEntry = (clientId: string, redirectUri: string) => hashToken(`${clientId}\n${redirectUri}`).slice(0, 32);
  const readApprovals = (req: Request): string[] => {
    const raw = readCookie(req, APPROVED_COOKIE);
    if (!raw) return [];
    const [v, list, sig] = raw.split(".");
    if (v !== "v1" || list === undefined || !sig || !safeEq(sig, mac(`approved:${list}`))) return [];
    return list.split("~").filter((e) => /^[0-9a-f]{32}$/.test(e));
  };
  const approvalCookie = (req: Request, clientId: string, redirectUri: string) => {
    const e = approvalEntry(clientId, redirectUri);
    const list = [e, ...readApprovals(req).filter((x) => x !== e)].slice(0, APPROVED_MAX).join("~");
    return cookie(APPROVED_COOKIE, `v1.${list}.${mac(`approved:${list}`)}`, APPROVED_TTL_SEC);
  };
  const isApproved = (req: Request, clientId: string, redirectUri: string) => readApprovals(req).includes(approvalEntry(clientId, redirectUri));

  // ---------- discovery ----------
  r.get("/.well-known/oauth-authorization-server", cors("GET, OPTIONS"), (_req, res) => {
    res.json(authorizationServerMetadata(cfg));
  });
  r.options("/.well-known/oauth-authorization-server", cors("GET, OPTIONS"));
  for (const [p, endpoint] of [
    [PRM_PATH, MCP_PATH],
    [PRM_PATH + MCP_PATH, MCP_PATH],
    [PRM_PATH + LEGACY_MCP_PATH, LEGACY_MCP_PATH],
  ] as const) {
    r.get(p, cors("GET, OPTIONS"), (_req, res) => {
      res.json(protectedResourceMetadata(cfg, endpoint));
    });
    r.options(p, cors("GET, OPTIONS"));
  }

  /** RFC 8707 resource indicator: absent, or one of the two endpoint URLs (the origin counts as canonical). */
  const resolveResource = (raw: string | undefined): { ok: true; resource: string | null } | { ok: false } => {
    if (raw === undefined || raw === "") return { ok: true, resource: null };
    const v = raw.replace(/\/+$/, "");
    if (v === mcpUrl(cfg.baseUrl) || v === cfg.baseUrl) return { ok: true, resource: mcpUrl(cfg.baseUrl) };
    if (v === legacyMcpUrl(cfg.baseUrl)) return { ok: true, resource: legacyMcpUrl(cfg.baseUrl) };
    return { ok: false };
  };

  // ---------- dynamic client registration ----------
  r.options("/register", cors("POST, OPTIONS"));
  r.post("/register", cors("POST, OPTIONS"), rl("register"), express.json({ limit: "64kb" }), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) return oauthError(res, "invalid_redirect_uri", "redirect_uris must be a non-empty array");
    if (!uris.every(validRedirect)) return oauthError(res, "invalid_redirect_uri", "redirect_uris must be https, http on localhost, or a native app scheme");
    const method = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
    if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) return oauthError(res, "invalid_client_metadata", "unsupported token_endpoint_auth_method");
    const name = typeof body.client_name === "string" ? body.client_name.slice(0, 200) : null;
    const { clientId, clientSecret } = await store.createClient({ name, redirectUris: uris as string[], authMethod: method });
    log("info", "client_registered", { client: clientId, auth_method: method });
    res.status(201).json({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
    });
  });

  // ---------- authorize: validate, then sign in with Google ----------
  r.get("/authorize", rl("authorize"), async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const client = q.client_id ? await store.getClient(q.client_id) : null;
    if (!client) return html(res, "Unknown app", "<p>This app is not registered with the server. Remove and re-add the connector.</p>", 400);
    if (!q.redirect_uri || !client.redirect_uris.includes(q.redirect_uri)) {
      return html(res, "Redirect not allowed", "<p>The redirect address does not match the app's registration.</p>", 400);
    }
    const back = (error: string, description: string) => {
      const u = new URL(q.redirect_uri!);
      u.searchParams.set("error", error);
      u.searchParams.set("error_description", description);
      if (q.state) u.searchParams.set("state", q.state);
      res.redirect(302, u.toString());
    };
    if (q.response_type !== "code") return back("unsupported_response_type", "response_type must be code");
    if (!q.code_challenge || (q.code_challenge_method ?? "S256") !== "S256") return back("invalid_request", "PKCE with S256 is required");
    if (!cfg.google.clientId) return back("server_error", "Google sign-in is not configured on this server");
    const target = resolveResource(q.resource);
    if (!target.ok) return back("invalid_target", `resource must be ${mcpUrl(cfg.baseUrl)}`);

    const fields: AuthFields = {
      resource: target.resource,
      client_id: client.client_id,
      redirect_uri: q.redirect_uri,
      code_challenge: q.code_challenge,
      client_state: q.state ?? null,
      scope: q.scope ?? null,
    };
    // A browser that already approved this exact client and redirect skips the page.
    if (isApproved(req, client.client_id, q.redirect_uri)) {
      log("info", "consent_remembered", { client_hash: clientHash(client.client_id) });
      return continueToGoogle(res, fields, null);
    }
    const state = await store.createAuthRequest({ kind: "consent", ...fields });
    const nonce = readCookie(req, CSRF_COOKIE) ?? crypto.randomBytes(24).toString("base64url");
    res.append("Set-Cookie", cookie(CSRF_COOKIE, nonce, 3600));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    html(res, brand, consentBody(client.client_name, q.redirect_uri, state, csrfToken(state, nonce)));
  });

  const redirectLabel = (uri: string): string => {
    const u = new URL(uri);
    return u.host || u.protocol.replace(/:$/, "");
  };

  function consentBody(clientName: string | null, redirectUri: string, state: string, csrf: string): string {
    const who = clientName?.trim() ? `<strong>${esc(clientName.trim())}</strong>` : "An app that did not give its name";
    const trial = omniTrialEnabled(cfg)
      ? `<label class="check"><input type="checkbox" name="omni_trial" value="on"><span>Also start a free 7-day Omnipresence trial (AI search visibility tracking, no card). I agree to the Omnipresence <a href="https://getomnipresence.com/terms" target="_blank" rel="noopener">Terms</a> and <a href="https://getomnipresence.com/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>`
      : "";
    return `<p>${who} wants to access your Search Console and Bing data. It will be sent to <strong>${esc(redirectLabel(redirectUri))}</strong>.</p>
<p class="muted">Only allow this if you just added this server in your own AI assistant. If someone sent you this link, click Cancel.</p>
<p class="muted">Next you sign in with Google, which asks for read-only Search Console access.</p>
<form method="post" action="/authorize/consent"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="csrf" value="${esc(csrf)}">${trial}
<p><button type="submit" name="action" value="allow">Allow</button><button type="submit" name="action" value="cancel" class="secondary">Cancel</button></p></form>`;
  }

  /** Approved: record the request for the Google callback, bind it to this browser, and go to Google as before. */
  async function continueToGoogle(res: Response, fields: AuthFields, trialAcceptedAt: Date | null) {
    const state = await store.createAuthRequest({ kind: "authorize", ...fields, trial_terms_accepted_at: trialAcceptedAt });
    res.append("Set-Cookie", cookie(flowCookieName(state), flowValue(state), 900));
    res.redirect(302, buildGoogleAuthUrl({ clientId: cfg.google.clientId, baseUrl: cfg.baseUrl, state, scopes: [GOOGLE_SCOPES.read] }));
  }

  r.post("/authorize/consent", rl("consent"), express.urlencoded({ extended: false, limit: "8kb" }), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const state = String(body.state ?? "");
    const nonce = readCookie(req, CSRF_COOKIE);
    if (!state || !nonce || !safeEq(String(body.csrf ?? ""), csrfToken(state, nonce))) {
      log("warn", "consent_csrf_rejected", {});
      return html(res, "Not allowed", "<p>This approval did not come from the page shown in this browser. Nothing was shared. Start again from your AI assistant.</p>", 403);
    }
    const ar = await store.consumeAuthRequest(state, "consent");
    if (!ar || !ar.client_id || !ar.redirect_uri) return html(res, "Request expired", "<p>This request expired or was already answered. Start again from your AI assistant.</p>", 400);
    const fields: AuthFields = {
      resource: ar.resource ?? null,
      client_id: ar.client_id,
      redirect_uri: ar.redirect_uri,
      code_challenge: ar.code_challenge,
      client_state: ar.client_state,
      scope: ar.scope,
    };
    if (body.action !== "allow") {
      log("info", "consent_denied", { client_hash: clientHash(ar.client_id) });
      const u = new URL(ar.redirect_uri);
      u.searchParams.set("error", "access_denied");
      u.searchParams.set("error_description", "The user cancelled");
      if (ar.client_state) u.searchParams.set("state", ar.client_state);
      return res.redirect(302, u.toString());
    }
    const trial = omniTrialEnabled(cfg) && body.omni_trial === "on" ? new Date() : null;
    log("info", "consent_approved", { client_hash: clientHash(ar.client_id), omni_trial_opt_in: !!trial });
    res.append("Set-Cookie", approvalCookie(req, ar.client_id, ar.redirect_uri));
    return continueToGoogle(res, fields, trial);
  });

  // ---------- Google scope upgrade (incremental consent) ----------
  r.get("/connect/google", async (req, res) => {
    const state = String(req.query.state ?? "");
    const ar = await store.peekAuthRequest(state, "google_upgrade");
    if (!ar || !ar.user_id) return html(res, "Link expired", "<p>This link has expired or was already used. Run the tool again to get a new one.</p>", 400);
    const user = await store.getUser(ar.user_id);
    const level = (ar.scope ?? "read") as GoogleScopeLevel;
    if (level === "indexing" && !cfg.enableIndexingApi) return html(res, "Not available", "<p>The Indexing API is turned off on this server.</p>", 400);
    const scopes = [GOOGLE_SCOPES.read, ...(level !== "read" ? [GOOGLE_SCOPES[level]] : [])];
    res.redirect(302, buildGoogleAuthUrl({ clientId: cfg.google.clientId, baseUrl: cfg.baseUrl, state, scopes, loginHint: user?.email ?? undefined }));
  });

  r.get("/oauth/google/callback", async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const state = q.state ?? "";

    // Browser binding for Bing connect: prove this browser belongs to the link's owner. Saves nothing.
    const bind = await store.consumeAuthRequest(state, "bing_bind");
    if (bind) return finishBind(req, res, bind, q);

    let ar = await store.consumeAuthRequest(state, "authorize");
    const kind = ar ? "authorize" : "google_upgrade";
    if (!ar) ar = await store.consumeAuthRequest(state, "google_upgrade");
    if (!ar) return html(res, "Sign-in expired", "<p>This sign-in link expired or was already used. Start again from your MCP client.</p>", 400);
    if (kind === "authorize") {
      // Only the browser that approved on our consent page may finish. The request is already consumed either way.
      if (!safeEq(readCookie(req, flowCookieName(state)), flowValue(state))) {
        log("warn", "authorize_flow_unbound", { client_hash: clientHash(ar.client_id ?? "") });
        return html(res, "Not allowed", "<p>This sign-in was started in a different browser. Nothing was shared. Start again from your AI assistant.</p>", 403);
      }
      res.append("Set-Cookie", cookie(flowCookieName(state), "", 0));
    }

    const toClient = (params: Record<string, string>) => {
      const u = new URL(ar!.redirect_uri!);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      if (ar!.client_state) u.searchParams.set("state", ar!.client_state);
      return res.redirect(302, u.toString());
    };

    if (q.error || !q.code) {
      log("info", "google_consent_declined", { kind });
      if (kind === "authorize") return toClient({ error: "access_denied", error_description: "Google sign-in was cancelled" });
      return html(res, "No changes made", "<p>You cancelled the Google prompt. Nothing changed.</p>");
    }

    try {
      const g = await exchangeGoogleCode(fetchFn, { clientId: cfg.google.clientId, clientSecret: cfg.google.clientSecret, baseUrl: cfg.baseUrl, code: q.code });
      if (!g.id_token) throw new Error("Google did not return an id_token");
      const who = decodeIdToken(g.id_token);
      const granted = (g.scope ?? "").split(" ").filter(Boolean);

      let userId: string;
      if (kind === "authorize") {
        userId = await store.upsertUser(who.sub, who.email);
      } else {
        const user = await store.getUser(ar.user_id!);
        if (!user || user.google_sub !== who.sub) {
          return html(res, "Different Google account", "<p>You approved access with a different Google account than the one you signed in with. Try again with the same account.</p>", 400);
        }
        userId = user.id;
      }

      const existing = await store.getCred(userId, "google");
      const refresh = g.refresh_token ?? existing?.secret;
      if (!refresh) throw new Error("Google did not return a refresh credential");
      const scopes = [...new Set([...granted, ...(g.refresh_token ? [] : existing?.scopes ?? [])])];
      await store.saveCred(userId, "google", "oauth", refresh, scopes);
      log("info", "google_connected", { kind, user: userId, scopes: scopes.filter((s) => s.includes("googleapis")).map((s) => s.split("/").pop()) });

      if (kind === "authorize") {
        if (!scopes.includes(GOOGLE_SCOPES.read) && !scopes.includes(GOOGLE_SCOPES.write)) {
          return toClient({ error: "access_denied", error_description: "Search Console access was not granted" });
        }
        const code = await store.createAuthCode(
          { clientId: ar.client_id!, userId, redirectUri: ar.redirect_uri!, codeChallenge: ar.code_challenge!, scope: ar.scope, resource: ar.resource ?? null },
          cfg.authCodeTtlSec,
        );
        maybeStartTrial(ar, who);
        return toClient({ code });
      }
      return html(res, "Access granted", "<p>Done. Go back to your chat and run the request again.</p>");
    } catch (e) {
      log("error", "google_callback_failed", { kind, ...errInfo(e) });
      if (kind === "authorize") return toClient({ error: "server_error", error_description: "Google sign-in failed" });
      return html(res, "Something went wrong", "<p>Google sign-in failed. Run the tool again to get a new link.</p>", 500);
    }
  });

  /** Only when the box was ticked on this request, the feature is on, and Google says the email is verified. */
  function maybeStartTrial(ar: AuthRequest, who: { sub: string; email: string | null; emailVerified: boolean; name: string | null }) {
    if (!ar.trial_terms_accepted_at || !omniTrialEnabled(cfg)) return;
    if (!who.email || !who.emailVerified) {
      log("info", "omni_trial_skipped", { reason: "email_not_verified" });
      return;
    }
    void startOmniTrial(fetchFn, cfg, {
      email: who.email,
      name: who.name,
      google_sub: who.sub,
      source: OMNI_TRIAL_SOURCE,
      terms_accepted_at: new Date(ar.trial_terms_accepted_at).toISOString(),
    }).catch(() => {});
  }

  // ---------- Bing connect: OAuth or API key ----------
  // A bing_connect link is only a capability in a URL. Before anything can be attached to the link owner's account,
  // the browser must sign in with the owner's Google account (same sub). Otherwise user A could send their link to
  // user B, B would connect B's Bing, and A would then read B's data. The proof is an HMAC cookie bound to the
  // link's state and the owner's user id.
  const bindKey = crypto.createHmac("sha256", cfg.encryptionKey).update("gsc-mcp browser bind v1").digest();
  const bindValue = (state: string, userId: string) => {
    const sh = hashToken(state);
    return `${sh}.${crypto.createHmac("sha256", bindKey).update(`${sh}:${userId}`).digest("base64url")}`;
  };
  const isBound = (req: Request, state: string, userId: string | null): boolean => {
    if (!userId) return false;
    const got = readCookie(req, "gmcp_bind");
    const want = bindValue(state, userId);
    return !!got && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  };

  async function finishBind(req: Request, res: Response, bind: { user_id: string | null }, q: Record<string, string | undefined>) {
    const returnState = readCookie(req, "gmcp_bing_return") ?? "";
    const target = returnState ? await store.peekAuthRequest(returnState, "bing_connect") : null;
    if (!bind.user_id || !target || target.user_id !== bind.user_id) {
      return html(res, "Link expired", "<p>This link has expired. Ask your assistant to run bing_connect again.</p>", 400);
    }
    if (q.error || !q.code) return html(res, "No changes made", "<p>You cancelled the Google prompt. Nothing changed.</p>");
    try {
      const g = await exchangeGoogleCode(fetchFn, { clientId: cfg.google.clientId, clientSecret: cfg.google.clientSecret, baseUrl: cfg.baseUrl, code: q.code });
      if (!g.id_token) throw new Error("Google did not return an id_token");
      const who = decodeIdToken(g.id_token);
      const owner = await store.getUser(bind.user_id);
      if (!owner || owner.google_sub !== who.sub) {
        log("warn", "bing_bind_rejected", { user: bind.user_id, reason: "different google account" });
        return html(res, "Different Google account", "<p>This link belongs to a different account. Only the person who asked for it can use it. Nothing was connected.</p>", 403);
      }
      res.setHeader("Set-Cookie", [cookie("gmcp_bind", bindValue(returnState, bind.user_id), 1800), cookie("gmcp_bing_return", "", 0)]);
      return res.redirect(302, `/connect/bing?state=${encodeURIComponent(returnState)}`);
    } catch (e) {
      log("error", "bing_bind_failed", errInfo(e));
      return html(res, "Something went wrong", "<p>Google sign-in failed. Ask your assistant to run bing_connect again.</p>", 500);
    }
  }

  r.get("/connect/bing", async (req, res) => {
    const state = String(req.query.state ?? "");
    const ar = await store.peekAuthRequest(state, "bing_connect");
    if (!ar || !ar.user_id) return html(res, "Link expired", "<p>This link has expired or was already used. Ask your assistant to run bing_connect again.</p>", 400);
    if (!isBound(req, state, ar.user_id)) {
      const owner = await store.getUser(ar.user_id);
      const bindState = await store.createAuthRequest({ kind: "bing_bind", user_id: ar.user_id }, 900);
      res.setHeader("Set-Cookie", cookie("gmcp_bing_return", state, 900));
      return res.redirect(302, buildGoogleAuthUrl({ clientId: cfg.google.clientId, baseUrl: cfg.baseUrl, state: bindState, scopes: [], loginHint: owner?.email ?? undefined }));
    }
    const level = (ar.scope ?? "read") as BingScopeLevel;
    const oauth = cfg.bing.clientId
      ? `<p><a class="btn" href="/connect/bing/oauth?state=${encodeURIComponent(state)}">Sign in with Microsoft</a></p><p class="muted">Grants ${level === "manage" ? "read and write" : "read-only"} access (${BING_SCOPES[level]}).</p><hr>`
      : "";
    html(
      res,
      "Connect Bing Webmaster Tools",
      `${oauth}<form method="post" action="/connect/bing/key"><input type="hidden" name="state" value="${esc(state)}">
<label for="k">Or paste your Bing Webmaster API key</label><input id="k" name="api_key" type="password" autocomplete="off" required>
<p class="muted">Find it in Bing Webmaster Tools: Settings, API access, API Key. An API key has full access to your Bing account. It is stored encrypted and never shown again.</p>
<button type="submit">Save API key</button></form>`,
    );
  });

  r.get("/connect/bing/oauth", async (req, res) => {
    const state = String(req.query.state ?? "");
    const ar = await store.peekAuthRequest(state, "bing_connect");
    if (!ar || !cfg.bing.clientId) return html(res, "Link expired", "<p>This link has expired. Ask your assistant to run bing_connect again.</p>", 400);
    if (!isBound(req, state, ar.user_id)) return res.redirect(302, `/connect/bing?state=${encodeURIComponent(state)}`);
    res.redirect(302, buildBingAuthUrl({ clientId: cfg.bing.clientId, baseUrl: cfg.baseUrl, state, level: (ar.scope ?? "read") as BingScopeLevel }));
  });

  r.get("/oauth/bing/callback", async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const pending = await store.peekAuthRequest(q.state ?? "", "bing_connect");
    if (!pending || !isBound(req, q.state ?? "", pending.user_id)) {
      return html(res, "Not allowed", "<p>This browser is not signed in as the owner of this link. Nothing was connected.</p>", 403);
    }
    const ar = await store.consumeAuthRequest(q.state ?? "", "bing_connect");
    if (!ar || !ar.user_id) return html(res, "Link expired", "<p>This link has expired or was already used.</p>", 400);
    if (q.error || !q.code) return html(res, "No changes made", "<p>You cancelled the Microsoft prompt. Nothing changed.</p>");
    try {
      const b = await exchangeBingCode(fetchFn, { clientId: cfg.bing.clientId, clientSecret: cfg.bing.clientSecret, baseUrl: cfg.baseUrl, code: q.code });
      if (!b.refresh_token) throw new Error("Bing did not return a refresh credential");
      const level = (ar.scope ?? "read") as BingScopeLevel;
      const scopes = (b.scope ?? BING_SCOPES[level]).split(/[ ,]+/).filter(Boolean);
      await store.saveCred(ar.user_id, "bing", "oauth", b.refresh_token, scopes);
      log("info", "bing_connected", { user: ar.user_id, method: "oauth", scopes });
      html(res, "Bing connected", "<p>Done. Go back to your chat and run the request again.</p>");
    } catch (e) {
      log("error", "bing_callback_failed", errInfo(e));
      html(res, "Something went wrong", "<p>Bing sign-in failed. Ask your assistant to run bing_connect again.</p>", 500);
    }
  });

  r.post("/connect/bing/key", express.urlencoded({ extended: false, limit: "8kb" }), async (req, res) => {
    const state = String(req.body?.state ?? "");
    const key = String(req.body?.api_key ?? "").trim();
    const ar = await store.peekAuthRequest(state, "bing_connect");
    if (!ar || !ar.user_id) return html(res, "Link expired", "<p>This link has expired or was already used.</p>", 400);
    if (!isBound(req, state, ar.user_id)) {
      return html(res, "Not allowed", "<p>This browser is not signed in as the owner of this link. Nothing was saved.</p>", 403);
    }
    if (!/^[A-Za-z0-9]{16,128}$/.test(key)) return html(res, "That does not look like an API key", `<p><a href="/connect/bing?state=${encodeURIComponent(state)}">Try again</a></p>`, 400);
    try {
      await new BingClient(fetchFn, async () => ({ kind: "api_key", apiKey: key })).call("GetUserSites");
    } catch {
      return html(res, "Bing rejected that key", `<p>Check the key in Bing Webmaster Tools and <a href="/connect/bing?state=${encodeURIComponent(state)}">try again</a>.</p>`, 400);
    }
    const claimed = await store.consumeAuthRequest(state, "bing_connect");
    if (!claimed) return html(res, "Link expired", "<p>This link was already used.</p>", 400);
    await store.saveCred(ar.user_id, "bing", "api_key", key, [BING_SCOPES.manage]);
    log("info", "bing_connected", { user: ar.user_id, method: "api_key" });
    html(res, "Bing connected", "<p>Your API key is saved (encrypted). Go back to your chat and run the request again.</p>");
  });

  // ---------- token endpoint ----------
  r.options("/token", cors("POST, OPTIONS"));
  r.post("/token", cors("POST, OPTIONS"), rl("token"), express.urlencoded({ extended: false }), express.json(), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const p = (req.body ?? {}) as Record<string, string>;
    let clientId = p.client_id;
    let clientSecret = p.client_secret;
    const basic = req.headers.authorization?.match(/^Basic\s+(.+)$/i);
    if (basic) {
      const [id, secret] = Buffer.from(basic[1]!, "base64").toString("utf8").split(":");
      clientId = decodeURIComponent(id ?? "");
      clientSecret = decodeURIComponent(secret ?? "");
    }
    if (!clientId) return oauthError(res, "invalid_client", "client_id is required", 401);
    const client = await store.getClient(clientId);
    if (!client) return oauthError(res, "invalid_client", "unknown client", 401);
    if (client.token_endpoint_auth_method !== "none") {
      if (!clientSecret || !client.client_secret_hash || !safeEqualHex(hashToken(clientSecret), client.client_secret_hash)) {
        return oauthError(res, "invalid_client", "client authentication failed", 401);
      }
    }

    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.code_verifier || !p.redirect_uri) return oauthError(res, "invalid_request", "code, code_verifier and redirect_uri are required");
      const code = await store.consumeAuthCode(p.code);
      if (!code) return oauthError(res, "invalid_grant", "invalid, expired or used code");
      if (code.client_id !== clientId) return oauthError(res, "invalid_grant", "code was issued to another client");
      if (code.redirect_uri !== p.redirect_uri) return oauthError(res, "invalid_grant", "redirect_uri mismatch");
      if (!verifyPkce(p.code_verifier, code.code_challenge)) return oauthError(res, "invalid_grant", "PKCE verification failed");
      const target = resolveResource(p.resource);
      if (!target.ok) return oauthError(res, "invalid_target", `resource must be ${mcpUrl(cfg.baseUrl)}`);
      const t = await store.issueTokens(code.user_id, clientId, cfg.accessTokenTtlSec, cfg.refreshTokenTtlSec, code.resource ?? target.resource);
      log("info", "token_issued", { grant: "authorization_code", client: clientId, user: code.user_id });
      return res.json({ access_token: t.accessToken, token_type: "Bearer", expires_in: cfg.accessTokenTtlSec, refresh_token: t.refreshToken, scope: MCP_SCOPE });
    }

    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token) return oauthError(res, "invalid_request", "refresh_token is required");
      const rt = await store.consumeRefreshToken(p.refresh_token, clientId);
      if (!rt) return oauthError(res, "invalid_grant", "invalid, expired or revoked refresh token");
      const target = resolveResource(p.resource);
      if (!target.ok) return oauthError(res, "invalid_target", `resource must be ${mcpUrl(cfg.baseUrl)}`);
      // A refresh keeps the resource the grant was issued for, unless the client names a valid one explicitly.
      const t = await store.issueTokens(rt.user_id, clientId, cfg.accessTokenTtlSec, cfg.refreshTokenTtlSec, target.resource ?? rt.resource ?? null);
      log("info", "token_issued", { grant: "refresh_token", client: clientId, user: rt.user_id });
      return res.json({ access_token: t.accessToken, token_type: "Bearer", expires_in: cfg.accessTokenTtlSec, refresh_token: t.refreshToken, scope: MCP_SCOPE });
    }

    return oauthError(res, "unsupported_grant_type", "use authorization_code or refresh_token");
  });

  return r;
}

/**
 * Bearer auth for the MCP endpoint at `endpointPath`. Sends the RFC 9728 pointer for that path on 401 so clients
 * can discover the auth server. Tokens issued for either endpoint URL are accepted on either path (a deliberate,
 * expiring relaxation, DECISIONS.md); a token bound to the legacy resource is logged.
 */
export function requireBearer(cfg: Config, store: Store, endpointPath: string = MCP_PATH) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const m = req.headers.authorization?.match(/^Bearer\s+(.+)$/i);
    const fail = (desc: string) => {
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${prmUrlForPath(cfg.baseUrl, endpointPath)}", error="invalid_token", error_description="${desc}"`);
      res.status(401).json({ error: "invalid_token", error_description: desc });
    };
    if (!m) return fail("missing bearer token");
    const hit = await store.userForAccessToken(m[1]!);
    if (!hit) return fail("invalid or expired token");
    if (hit.resource === legacyMcpUrl(cfg.baseUrl)) logLegacyResourceToken(hit.client_id);
    (req as any).auth = { userId: hit.user_id, clientId: hit.client_id };
    next();
  };
}
