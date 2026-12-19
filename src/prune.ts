// Hourly housekeeping (and once at boot): removes OAuth rows that can no longer authorize anything.
import type { Store } from "./store.js";
import { errInfo, log } from "./log.js";

export const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

export async function pruneOnce(store: Store): Promise<void> {
  try {
    const deleted = await store.prune();
    log("info", "prune_done", deleted);
  } catch (e) {
    log("error", "prune_failed", errInfo(e));
  }
}

/** Runs a prune now, then every hour. The timer does not keep the process alive. */
export function startPruner(store: Store, intervalMs = PRUNE_INTERVAL_MS): () => void {
  void pruneOnce(store);
  const t = setInterval(() => void pruneOnce(store), intervalMs);
  t.unref();
  return () => clearInterval(t);
}
