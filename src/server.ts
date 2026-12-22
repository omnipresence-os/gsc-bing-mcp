import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { LEGACY_MCP_PATH, MCP_PATH, logLegacyPathHit, mcpUrl } from "./endpoint.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { omniTrialEnabled, type Config } from "./config.js";
import { createPool, type Db } from "./db/index.js";
import { Store } from "./store.js";
import { Providers } from "./auth/providers.js";
import { UserCache } from "./cache.js";
import { GscClient } from "./apis/gsc.js";
import { BingClient } from "./apis/bing.js";
import { cors, esc, oauthRouter, page, requireBearer } from "./auth/oauth-server.js";
import { activeTools, buildMcpServer } from "./tools/registry.js";
import type { ToolCtx } from "./tools/types.js";
import { Alarm, canaryConfigured, runHealthCheck, type HealthDeps } from "./health.js";
import { googleRedirectUri, type FetchFn } from "./auth/google.js";
import { bingRedirectUri } from "./auth/bing.js";
import { safeEqualHex, hashToken } from "./auth/crypto.js";
import { errInfo, log } from "./log.js";

export const VERSION = "1.0.2";

/** Fields of the `server_started` boot line. Flags only, never values of secrets. */
export function bootFields(cfg: Config) {
  return {
    version: VERSION,
    commit: cfg.commit,
    port: cfg.port,
    base_url: cfg.baseUrl,
    // Not secret. Logged so a redirect_uri_mismatch can be diagnosed against what the consoles have registered.
    google_redirect_uri: googleRedirectUri(cfg.baseUrl),
    bing_redirect_uri: bingRedirectUri(cfg.baseUrl),
    tools: activeTools(cfg.enableDestructiveTools, cfg.enableIndexingApi).length,
    destructive_tools: cfg.enableDestructiveTools,
    indexing_api: cfg.enableIndexingApi,
    omni_trial_offered: omniTrialEnabled(cfg),
    google_configured: !!cfg.google.clientId,
    bing_oauth_configured: !!cfg.bing.clientId,
    alarm_configured: !!cfg.alarmWebhookUrl,
    canary_configured: canaryConfigured(cfg),
  };
}

export interface AppDeps {
  cfg: Config;
  db: Db;
  fetchFn?: FetchFn;
}

export interface App {
  app: Express;
  store: Store;
  providers: Providers;
  cache: UserCache;
  alarm: Alarm;
  healthDeps: HealthDeps;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readDoc(name: string): string {
  try {
    return fs.readFileSync(path.join(ROOT, name), "utf8");
  } catch {
    return `${name} not found.`;
  }
}

export function createApp({ cfg, db, fetchFn = fetch }: AppDeps): App {
  const store = new Store(db, cfg.encryptionKey);
  const providers = new Providers(cfg, store, fetchFn);
  const cache = new UserCache(cfg.cacheTtlMs);
  const alarm = new Alarm(cfg.alarmWebhookUrl, fetchFn, cfg.brandName);
  const healthDeps: HealthDeps = { db, cfg, store, providers, fetchFn };

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  app.use(oauthRouter(cfg, store, fetchFn));

  // ---------- MCP endpoint (stateless Streamable HTTP) ----------
  // Served on MCP_PATH, and on LEGACY_MCP_PATH as an alias with a written expiry (DECISIONS.md). Alias hits are logged.
  const legacyHit = (req: Request, _res: Response, next: NextFunction) => {
    logLegacyPathHit(req.method);
    next();
  };
  const handleMcp = async (req: Request, res: Response) => {
    const { userId } = (req as any).auth as { userId: string };
    const ctx: ToolCtx = {
      userId,
      cfg,
      store,
      providers,
      cache,
      fetchFn,
      gsc: (level) => new GscClient(fetchFn, () => providers.google(userId, level)),
      bing: (level) => new BingClient(fetchFn, () => providers.bing(userId, level)),
    };
    const server = buildMcpServer(ctx, VERSION);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      log("error", "mcp_request_failed", errInfo(e));
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  };
  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. This server is stateless: use POST." }, id: null });
  };
  for (const p of [MCP_PATH, LEGACY_MCP_PATH]) {
    const pre = p === LEGACY_MCP_PATH ? [legacyHit] : [];
    const c = cors("GET, POST, DELETE, OPTIONS");
    app.options(p, c);
    app.post(p, ...pre, c, requireBearer(cfg, store, p), express.json({ limit: "1mb" }), handleMcp);
    app.get(p, ...pre, c, notAllowed);
    app.delete(p, ...pre, c, notAllowed);
  }

  // ---------- health ----------
  app.get("/livez", async (_req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true, version: VERSION, commit: cfg.commit });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // 200 for OK and EXPECTED_REAUTH (visible in the body, not a page), 503 for FAIL.
  app.get("/health", async (_req, res) => {
    const r = await runHealthCheck(healthDeps);
    res.status(r.status === "FAIL" ? 503 : 200).json({ ...r, version: VERSION, commit: cfg.commit, tools: activeTools(cfg.enableDestructiveTools, cfg.enableIndexingApi).length });
  });

  // Alarm drill: runs the real health check against a database that is really unreachable (a connection to
  // 127.0.0.1 port 1 is refused), so the FAIL comes from a genuine failure, not a flag, and goes through the
  // real alarm path to the real sink.
  app.post("/admin/fire-alarm", async (req, res) => {
    const m = req.headers.authorization?.match(/^Bearer\s+(.+)$/i);
    if (!cfg.adminToken || !m || !safeEqualHex(hashToken(m[1]!), hashToken(cfg.adminToken))) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const deadDb = createPool("postgres://drill@127.0.0.1:1/drill", { max: 1, connectTimeoutMs: 3000 });
    try {
      const r = await runHealthCheck({ ...healthDeps, db: deadDb }, { drill: "database unreachable" });
      const sent = await alarm.report(r, { force: true });
      log("warn", "alarm_drill", { status: r.status, delivered: sent.delivered });
      res.json({ fired: true, status: r.status, db_check: r.checks.db, ...sent });
    } finally {
      alarm.reset(); // a drill must not leave the alarm believing the service is failing
      await deadDb.end?.().catch(() => {});
    }
  });

  // ---------- public pages ----------
  app.get("/", (_req, res) => {
    res.type("html").send(
      page(
        cfg.brandName,
        `<p>A remote MCP server for Google Search Console and Bing Webmaster Tools. Add <code>${esc(mcpUrl(cfg.baseUrl))}</code> as a custom connector in Claude, ChatGPT, Cursor or any MCP client, then sign in with Google.</p>
<p><a href="https://github.com/omnipresence-os/gsc-bing-mcp">Documentation and source code</a></p>`,
        cfg.brandName,
      ),
    );
  });
  for (const [route, file, title] of [
    ["/privacy", "PRIVACY.md", "Privacy policy"],
    ["/terms", "TERMS.md", "Terms of service"],
  ] as const) {
    app.get(route, (_req, res) => {
      res.type("html").send(page(title, `<pre style="white-space:pre-wrap;font-family:inherit">${esc(readDoc(file))}</pre>`, cfg.brandName));
    });
  }

  return { app, store, providers, cache, alarm, healthDeps };
}
