-- 001_init: initial schema. Additive migrations only from here on.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE NOT NULL,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ
);

-- Upstream credentials (Google refresh token, Bing refresh token or Bing API key).
-- secret_enc is AES-256-GCM ciphertext; the key lives only in the TOKEN_ENCRYPTION_KEY env var.
CREATE TABLE IF NOT EXISTS provider_tokens (
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);

-- MCP clients registered through dynamic client registration (RFC 7591).
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT,
  redirect_uris TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pending browser flows: MCP authorize, Google scope upgrade, Bing connect, Bing key form.
CREATE TABLE IF NOT EXISTS auth_requests (
  state_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT,
  client_id TEXT,
  redirect_uri TEXT,
  code_challenge TEXT,
  client_state TEXT,
  scope TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

-- Tokens this server issues to MCP clients. Only SHA-256 hashes are stored.
CREATE TABLE IF NOT EXISTS access_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS access_tokens_user_idx ON access_tokens (user_id);
