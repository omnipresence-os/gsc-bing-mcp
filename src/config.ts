// All runtime configuration comes from environment variables. Values are never logged.

export interface Config {
  commit: string; // RAILWAY_GIT_COMMIT_SHA, or "unknown" when absent
  port: number;
  baseUrl: string; // public origin, e.g. https://mcp.getomnipresence.com (no trailing slash)
  databaseUrl: string;
  encryptionKey: Buffer; // 32 bytes for AES-256-GCM
  google: { clientId: string; clientSecret: string };
  bing: { clientId: string; clientSecret: string };
  enableDestructiveTools: boolean;
  /** Google Indexing API tools and scope. Off by default: Google limits the API to JobPosting and BroadcastEvent pages. */
  enableIndexingApi: boolean;
  /** Optional Omnipresence trial opt-in on the consent page. Offered only when both are set. */
  omniTrial: { url: string; secret: string };
  /** Header the edge proxy sets to the client address (Railway: x-real-ip). Empty: use the socket. Rate limits only. */
  clientIpHeader: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  authCodeTtlSec: number;
  cacheTtlMs: number;
  maxRowsPerPull: number;
  adminToken: string;
  alarmWebhookUrl: string;
  canary: { userEmail: string; siteUrl: string };
  healthIntervalMin: number;
  healthTimeoutMs: number;
  brandName: string;
}

export function flag(v: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}

export function parseKey(raw: string | undefined): Buffer {
  if (!raw) throw new Error("TOKEN_ENCRYPTION_KEY is required (32 bytes, base64 or 64 hex chars)");
  const hex = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : null;
  const key = hex ?? Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes");
  return key;
}

/** True when the consent page may offer the Omnipresence trial box (both variables set). */
export function omniTrialEnabled(cfg: Pick<Config, "omniTrial">): boolean {
  return !!cfg.omniTrial.url && !!cfg.omniTrial.secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Fatal, like DATABASE_URL: without it every OAuth redirect and discovery document would point at localhost.
  if (!env.PUBLIC_BASE_URL?.trim()) throw new Error("PUBLIC_BASE_URL is required (public origin, e.g. https://mcp.getomnipresence.com)");
  const baseUrl = env.PUBLIC_BASE_URL.trim().replace(/\/+$/, "");
  return {
    commit: env.RAILWAY_GIT_COMMIT_SHA?.trim() || "unknown",
    port: Number(env.PORT || 3000),
    baseUrl,
    databaseUrl: env.DATABASE_URL || "",
    encryptionKey: parseKey(env.TOKEN_ENCRYPTION_KEY),
    google: { clientId: env.GOOGLE_CLIENT_ID || "", clientSecret: env.GOOGLE_CLIENT_SECRET || "" },
    bing: { clientId: env.BING_CLIENT_ID || "", clientSecret: env.BING_CLIENT_SECRET || "" },
    enableDestructiveTools: flag(env.ENABLE_DESTRUCTIVE_TOOLS),
    enableIndexingApi: flag(env.ENABLE_INDEXING_API),
    clientIpHeader: (env.CLIENT_IP_HEADER ?? "x-real-ip").trim().toLowerCase(),
    omniTrial: { url: env.OMNI_TRIAL_URL?.trim() || "", secret: env.OMNI_TRIAL_SECRET?.trim() || "" },
    accessTokenTtlSec: Number(env.ACCESS_TOKEN_TTL_SEC || 3600),
    refreshTokenTtlSec: Number(env.REFRESH_TOKEN_TTL_SEC || 60 * 60 * 24 * 90),
    authCodeTtlSec: 600,
    cacheTtlMs: Number(env.CACHE_TTL_MS || 60 * 60 * 1000),
    maxRowsPerPull: Number(env.MAX_ROWS_PER_PULL || 100000),
    adminToken: env.ADMIN_TOKEN || "",
    alarmWebhookUrl: env.ALARM_WEBHOOK_URL || "",
    canary: { userEmail: env.CANARY_USER_EMAIL || "", siteUrl: env.CANARY_SITE_URL || "" },
    healthIntervalMin: Number(env.HEALTH_INTERVAL_MIN || 15),
    healthTimeoutMs: Number(env.HEALTH_TIMEOUT_MS || 15000),
    brandName: env.BRAND_NAME || "GSC Bing MCP by Omnipresence",
  };
}
