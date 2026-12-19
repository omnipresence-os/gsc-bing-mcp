import { loadConfig } from "./config.js";
import { createPool, migrate } from "./db/index.js";
import { bootFields, createApp } from "./server.js";
import { startMonitor } from "./health.js";
import { errInfo, log } from "./log.js";
import { startPruner } from "./prune.js";

async function main() {
  const cfg = loadConfig();
  if (!cfg.databaseUrl) throw new Error("DATABASE_URL is required");
  const db = createPool(cfg.databaseUrl);
  await migrate(db);
  const { app, alarm, healthDeps, store } = createApp({ cfg, db });
  startMonitor(healthDeps, alarm, cfg.healthIntervalMin);
  startPruner(store);
  app.listen(cfg.port, () => {
    log("info", "server_started", bootFields(cfg));
  });
}

main().catch((e) => {
  log("error", "server_start_failed", errInfo(e));
  process.exit(1);
});
