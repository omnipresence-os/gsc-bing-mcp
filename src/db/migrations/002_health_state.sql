-- 002_health_state: small key/value table for health bookkeeping (additive).
-- Holds canary_last_refresh_ok_at so a stuck EXPECTED_REAUTH stays visible across restarts.
CREATE TABLE IF NOT EXISTS health_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
