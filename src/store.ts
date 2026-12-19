import crypto from "node:crypto";
import type { Db } from "./db/index.js";
import { decrypt, encrypt, hashToken, randomToken } from "./auth/crypto.js";

export type Provider = "google" | "bing";
export type AuthType = "oauth" | "api_key";

export interface ProviderCred {
  provider: Provider;
  authType: AuthType;
  secret: string; // decrypted refresh token or API key; never log
  scopes: string[];
}

export interface AuthRequest {
  /** consent: an MCP authorize waiting on our consent page. authorize: approved, now at Google. */
  kind: "consent" | "authorize" | "google_upgrade" | "bing_connect" | "bing_key" | "bing_bind";
  user_id: string | null;
  client_id: string | null;
  redirect_uri: string | null;
  code_challenge: string | null;
  client_state: string | null;
  scope: string | null;
  resource?: string | null;
  /** Set only when the consent page's optional Omnipresence trial box was ticked. */
  trial_terms_accepted_at?: Date | string | null;
}

/** Data access for users, credentials and OAuth state. All secrets are hashed or encrypted at rest. */
export class Store {
  constructor(private db: Db, private key: Buffer) {}

  // ---------- users ----------
  async upsertUser(googleSub: string, email: string | null): Promise<string> {
    const existing = await this.db.query<{ id: string }>("SELECT id FROM users WHERE google_sub = $1", [googleSub]);
    if (existing.rows[0]) {
      await this.db.query("UPDATE users SET email = $1, last_seen_at = now() WHERE id = $2", [email, existing.rows[0].id]);
      return existing.rows[0].id;
    }
    const id = crypto.randomUUID();
    await this.db.query("INSERT INTO users (id, google_sub, email, last_seen_at) VALUES ($1, $2, $3, now())", [id, googleSub, email]);
    return id;
  }

  async getUser(id: string): Promise<{ id: string; google_sub: string; email: string | null } | null> {
    const r = await this.db.query("SELECT id, google_sub, email FROM users WHERE id = $1", [id]);
    return r.rows[0] ?? null;
  }

  /** Health check only. Returns null unless exactly one user has this email, so an ambiguous match is never guessed. */
  async findUserByEmail(email: string): Promise<{ id: string } | null> {
    const r = await this.db.query("SELECT id FROM users WHERE email = $1", [email]);
    return r.rows.length === 1 ? r.rows[0] : null;
  }

  async deleteUser(id: string): Promise<void> {
    await this.db.query("DELETE FROM provider_tokens WHERE user_id = $1", [id]);
    await this.db.query("DELETE FROM access_tokens WHERE user_id = $1", [id]);
    await this.db.query("DELETE FROM auth_codes WHERE user_id = $1", [id]);
    await this.db.query("DELETE FROM auth_requests WHERE user_id = $1", [id]);
    await this.db.query("DELETE FROM users WHERE id = $1", [id]);
  }

  // ---------- provider credentials ----------
  async saveCred(userId: string, provider: Provider, authType: AuthType, secret: string, scopes: string[]): Promise<void> {
    const enc = encrypt(secret, this.key);
    const scopeStr = [...new Set(scopes)].sort().join(" ");
    const r = await this.db.query(
      "UPDATE provider_tokens SET auth_type = $3, secret_enc = $4, scopes = $5, updated_at = now() WHERE user_id = $1 AND provider = $2",
      [userId, provider, authType, enc, scopeStr],
    );
    if (!r.rowCount) {
      await this.db.query(
        "INSERT INTO provider_tokens (user_id, provider, auth_type, secret_enc, scopes) VALUES ($1, $2, $3, $4, $5)",
        [userId, provider, authType, enc, scopeStr],
      );
    }
  }

  async getCred(userId: string, provider: Provider): Promise<ProviderCred | null> {
    const r = await this.db.query<{ auth_type: AuthType; secret_enc: string; scopes: string }>(
      "SELECT auth_type, secret_enc, scopes FROM provider_tokens WHERE user_id = $1 AND provider = $2",
      [userId, provider],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      provider,
      authType: row.auth_type,
      secret: decrypt(row.secret_enc, this.key),
      scopes: row.scopes ? row.scopes.split(" ").filter(Boolean) : [],
    };
  }

  async deleteCred(userId: string, provider: Provider): Promise<void> {
    await this.db.query("DELETE FROM provider_tokens WHERE user_id = $1 AND provider = $2", [userId, provider]);
  }

  async credSummary(userId: string): Promise<{ provider: string; auth_type: string; scopes: string; updated_at: string }[]> {
    const r = await this.db.query(
      "SELECT provider, auth_type, scopes, updated_at FROM provider_tokens WHERE user_id = $1 ORDER BY provider",
      [userId],
    );
    return r.rows;
  }

  // ---------- OAuth clients (DCR) ----------
  async createClient(c: { name: string | null; redirectUris: string[]; authMethod: string }): Promise<{ clientId: string; clientSecret: string | null }> {
    const clientId = crypto.randomUUID();
    const clientSecret = c.authMethod === "none" ? null : randomToken("gcs_");
    await this.db.query(
      "INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method) VALUES ($1, $2, $3, $4, $5)",
      [clientId, clientSecret ? hashToken(clientSecret) : null, c.name, JSON.stringify(c.redirectUris), c.authMethod],
    );
    return { clientId, clientSecret };
  }

  async getClient(clientId: string): Promise<{ client_id: string; client_secret_hash: string | null; client_name: string | null; redirect_uris: string[]; token_endpoint_auth_method: string } | null> {
    const r = await this.db.query("SELECT * FROM oauth_clients WHERE client_id = $1", [clientId]);
    const row = r.rows[0];
    if (!row) return null;
    return { ...row, redirect_uris: JSON.parse(row.redirect_uris) };
  }

  // ---------- pending browser flows ----------
  async createAuthRequest(req: Partial<AuthRequest> & { kind: AuthRequest["kind"] }, ttlSec = 900): Promise<string> {
    const state = randomToken();
    await this.db.query(
      "INSERT INTO auth_requests (state_hash, kind, user_id, client_id, redirect_uri, code_challenge, client_state, scope, expires_at, resource, trial_terms_accepted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [
        hashToken(state),
        req.kind,
        req.user_id ?? null,
        req.client_id ?? null,
        req.redirect_uri ?? null,
        req.code_challenge ?? null,
        req.client_state ?? null,
        req.scope ?? null,
        new Date(Date.now() + ttlSec * 1000),
        req.resource ?? null,
        req.trial_terms_accepted_at ?? null,
      ],
    );
    return state;
  }

  /** Read without consuming (for showing a form). */
  async peekAuthRequest(state: string, kind: AuthRequest["kind"]): Promise<AuthRequest | null> {
    const r = await this.db.query(
      "SELECT * FROM auth_requests WHERE state_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > now()",
      [hashToken(state), kind],
    );
    return r.rows[0] ?? null;
  }

  /** Atomic single-use claim. */
  async consumeAuthRequest(state: string, kind: AuthRequest["kind"]): Promise<AuthRequest | null> {
    const r = await this.db.query(
      "UPDATE auth_requests SET used_at = now() WHERE state_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > now() RETURNING *",
      [hashToken(state), kind],
    );
    return r.rows[0] ?? null;
  }

  // ---------- authorization codes ----------
  async createAuthCode(
    c: { clientId: string; userId: string; redirectUri: string; codeChallenge: string; scope: string | null; resource?: string | null },
    ttlSec: number,
  ): Promise<string> {
    const code = randomToken("gac_");
    await this.db.query(
      "INSERT INTO auth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at, resource) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [hashToken(code), c.clientId, c.userId, c.redirectUri, c.codeChallenge, c.scope, new Date(Date.now() + ttlSec * 1000), c.resource ?? null],
    );
    return code;
  }

  async consumeAuthCode(
    code: string,
  ): Promise<{ client_id: string; user_id: string; redirect_uri: string; code_challenge: string; scope: string | null; resource: string | null } | null> {
    const r = await this.db.query(
      "UPDATE auth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING *",
      [hashToken(code)],
    );
    return r.rows[0] ?? null;
  }

  // ---------- issued tokens ----------
  async issueTokens(
    userId: string,
    clientId: string,
    accessTtl: number,
    refreshTtl: number,
    resource: string | null = null,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = randomToken("gat_");
    const refreshToken = randomToken("grt_");
    await this.db.query(
      "INSERT INTO access_tokens (token_hash, kind, user_id, client_id, expires_at, resource) VALUES ($1,'access',$2,$3,$4,$5)",
      [hashToken(accessToken), userId, clientId, new Date(Date.now() + accessTtl * 1000), resource],
    );
    await this.db.query(
      "INSERT INTO access_tokens (token_hash, kind, user_id, client_id, expires_at, resource) VALUES ($1,'refresh',$2,$3,$4,$5)",
      [hashToken(refreshToken), userId, clientId, new Date(Date.now() + refreshTtl * 1000), resource],
    );
    return { accessToken, refreshToken };
  }

  /** Validates and returns the user (and the resource the grant was issued for) for an access token. */
  async userForAccessToken(token: string): Promise<{ user_id: string; client_id: string; resource: string | null } | null> {
    const r = await this.db.query(
      "SELECT user_id, client_id, resource FROM access_tokens WHERE token_hash = $1 AND kind = 'access' AND revoked_at IS NULL AND expires_at > now()",
      [hashToken(token)],
    );
    return r.rows[0] ?? null;
  }

  /** Rotates a refresh token: the old one is revoked atomically. */
  async consumeRefreshToken(token: string, clientId: string): Promise<{ user_id: string; resource: string | null } | null> {
    const r = await this.db.query(
      "UPDATE access_tokens SET revoked_at = now() WHERE token_hash = $1 AND kind = 'refresh' AND client_id = $2 AND revoked_at IS NULL AND expires_at > now() RETURNING user_id, resource",
      [hashToken(token), clientId],
    );
    return r.rows[0] ?? null;
  }

  async revokeAllTokens(userId: string): Promise<void> {
    await this.db.query("DELETE FROM access_tokens WHERE user_id = $1", [userId]);
  }

  /**
   * Housekeeping: deletes auth requests and codes that are expired or already used, and issued tokens that expired
   * or were revoked more than `graceSec` ago. None of these rows can authorize anything any more.
   */
  async prune(graceSec = 86400): Promise<{ auth_requests: number; auth_codes: number; access_tokens: number }> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - graceSec * 1000);
    const a = await this.db.query("DELETE FROM auth_requests WHERE used_at IS NOT NULL OR expires_at < $1", [now]);
    const c = await this.db.query("DELETE FROM auth_codes WHERE used_at IS NOT NULL OR expires_at < $1", [now]);
    const t = await this.db.query("DELETE FROM access_tokens WHERE expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $1)", [cutoff]);
    return { auth_requests: a.rowCount ?? 0, auth_codes: c.rowCount ?? 0, access_tokens: t.rowCount ?? 0 };
  }

  async countRows(table: string, userId: string): Promise<number> {
    if (!/^[a-z_]+$/.test(table)) throw new Error("bad table");
    const r = await this.db.query<{ n: string | number }>(`SELECT count(*) AS n FROM ${table} WHERE user_id = $1`, [userId]);
    return Number(r.rows[0]?.n ?? 0);
  }
}
