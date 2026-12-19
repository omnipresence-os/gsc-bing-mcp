// Turns a user's stored (encrypted) upstream credential into a usable access credential, and builds
// incremental-consent links when a tool needs a scope the user has not granted yet.
import type { Config } from "../config.js";
import type { Store } from "../store.js";
import { GOOGLE_SCOPES, hasGoogleScope, refreshGoogle, UpstreamAuthError, type FetchFn, type GoogleScopeLevel } from "./google.js";
import { hasBingScope, refreshBing, type BingScopeLevel } from "./bing.js";

export class NeedsConsentError extends Error {
  constructor(public provider: "google" | "bing", public level: string, public url: string, message: string) {
    super(message);
    this.name = "NeedsConsentError";
  }
}

export type BingAuth = { kind: "oauth"; bearer: string } | { kind: "api_key"; apiKey: string };

interface Cached {
  value: string;
  expiresAt: number;
}

export class Providers {
  private googleCache = new Map<string, Cached>();
  private bingCache = new Map<string, Cached>();

  constructor(private cfg: Config, private store: Store, private fetchFn: FetchFn) {}

  async consentLink(userId: string, kind: "google_upgrade" | "bing_connect", scope: string): Promise<string> {
    const state = await this.store.createAuthRequest({ kind, user_id: userId, scope }, 1800);
    const path = kind === "google_upgrade" ? "/connect/google" : "/connect/bing";
    return `${this.cfg.baseUrl}${path}?state=${encodeURIComponent(state)}`;
  }

  /** Access credential for Google with at least the given scope level. */
  async google(userId: string, level: GoogleScopeLevel, opts: { force?: boolean } = {}): Promise<string> {
    // The Indexing scope is never requested unless the server opted in (the tools are not registered either).
    if (level === "indexing" && !this.cfg.enableIndexingApi) throw new Error("The Indexing API is turned off on this server.");
    const cred = await this.store.getCred(userId, "google");
    if (!cred) {
      throw new NeedsConsentError("google", level, await this.consentLink(userId, "google_upgrade", level), "Google is not connected for this account.");
    }
    if (!hasGoogleScope(cred.scopes, level)) {
      const what = level === "indexing" ? "the Indexing API scope" : "write access to Search Console";
      throw new NeedsConsentError(
        "google",
        level,
        await this.consentLink(userId, "google_upgrade", level),
        `This tool needs ${what} (${GOOGLE_SCOPES[level]}). You signed in with read-only access.`,
      );
    }
    const cacheKey = userId;
    const hit = this.googleCache.get(cacheKey);
    if (!opts.force && hit && hit.expiresAt > Date.now() + 60_000) return hit.value;
    try {
      const r = await refreshGoogle(this.fetchFn, {
        clientId: this.cfg.google.clientId,
        clientSecret: this.cfg.google.clientSecret,
        refresh: cred.secret,
      });
      this.googleCache.set(cacheKey, { value: r.access_token, expiresAt: Date.now() + (r.expires_in ?? 3600) * 1000 });
      return r.access_token;
    } catch (e) {
      if (e instanceof UpstreamAuthError && e.code === "invalid_grant") {
        throw new NeedsConsentError("google", level, await this.consentLink(userId, "google_upgrade", level), "Google access was revoked or expired. Reconnect Google.");
      }
      throw e;
    }
  }

  async bing(userId: string, level: BingScopeLevel): Promise<BingAuth> {
    const cred = await this.store.getCred(userId, "bing");
    if (!cred) {
      throw new NeedsConsentError("bing", level, await this.consentLink(userId, "bing_connect", level), "Bing Webmaster Tools is not connected. Open the link to connect it (OAuth sign-in or an API key).");
    }
    if (!hasBingScope(cred.authType, cred.scopes, level)) {
      throw new NeedsConsentError("bing", level, await this.consentLink(userId, "bing_connect", level), "This tool needs Bing manage access (webmaster.manage). You connected Bing with read-only access.");
    }
    if (cred.authType === "api_key") return { kind: "api_key", apiKey: cred.secret };
    const hit = this.bingCache.get(userId);
    if (hit && hit.expiresAt > Date.now() + 60_000) return { kind: "oauth", bearer: hit.value };
    try {
      const r = await refreshBing(this.fetchFn, { clientId: this.cfg.bing.clientId, clientSecret: this.cfg.bing.clientSecret, refresh: cred.secret });
      if (r.refresh_token && r.refresh_token !== cred.secret) {
        await this.store.saveCred(userId, "bing", "oauth", r.refresh_token, cred.scopes);
      }
      this.bingCache.set(userId, { value: r.access_token, expiresAt: Date.now() + (r.expires_in ?? 3600) * 1000 });
      return { kind: "oauth", bearer: r.access_token };
    } catch (e) {
      if (e instanceof UpstreamAuthError) {
        throw new NeedsConsentError("bing", level, await this.consentLink(userId, "bing_connect", level), "Bing access was revoked or expired. Reconnect Bing.");
      }
      throw e;
    }
  }

  forget(userId: string): void {
    this.googleCache.delete(userId);
    this.bingCache.delete(userId);
  }
}
