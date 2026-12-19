// /health: proves the service works end to end, not just that it responds.
// 1. The database answers.  2. A real Google credential refresh on the canary account.
// 3. A real Search Analytics call on the canary property that must return rows.
//
// Three states. Anything not provably OK or EXPECTED_REAUTH is FAIL.
//   OK               every check passed
//   EXPECTED_REAUTH  the DB check passed AND the canary refresh returned HTTP 400 with OAuth error exactly
//                    "invalid_grant" (Google expires refresh tokens after 7 days while the app is in Testing).
//                    Visible in /health, does not page.
//   FAIL             everything else: timeout, 5xx, empty rows, bad query, dead DB, missing canary, unknown error shape.
// The alarm pages on FAIL only.
import type { Db } from "./db/index.js";
import type { Config } from "./config.js";
import type { Store } from "./store.js";
import type { Providers } from "./auth/providers.js";
import { GscClient } from "./apis/gsc.js";
import { refreshGoogle, UpstreamAuthError, type FetchFn } from "./auth/google.js";
import { addDays, fmt } from "./tools/common.js";
import { errInfo, log } from "./log.js";

export type HealthStatus = "OK" | "EXPECTED_REAUTH" | "FAIL";

export interface Check {
  ok: boolean;
  ms?: number;
  detail?: string;
  rows?: number;
}

export interface HealthResult {
  status: HealthStatus;
  ok: boolean; // status === "OK"
  at: string;
  canary_last_refresh_ok_at: string | null;
  checks: { db: Check; canary_refresh: Check; canary_search_analytics: Check };
  drill?: string;
}

export interface HealthDeps {
  db: Db;
  cfg: Config;
  store: Store;
  providers: Providers;
  fetchFn: FetchFn;
}

export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms} ms`);
    this.name = "TimeoutError";
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let h: NodeJS.Timeout;
  const t = new Promise<never>((_, reject) => {
    h = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(h));
}

async function timed<T>(label: string, ms: number, fn: () => Promise<T>): Promise<{ value?: T; ms: number; error?: unknown }> {
  const t = Date.now();
  try {
    return { value: await withTimeout(fn(), ms, label), ms: Date.now() - t };
  } catch (e) {
    return { ms: Date.now() - t, error: e };
  }
}

/** The one shape that counts as an expected re-auth. Strict on purpose: anything else is FAIL. */
export function isExpectedReauth(e: unknown): boolean {
  return e instanceof UpstreamAuthError && e.provider === "google" && e.status === 400 && e.code === "invalid_grant";
}

const LAST_OK_KEY = "canary_last_refresh_ok_at";

async function readLastOk(db: Db): Promise<string | null> {
  try {
    const r = await db.query<{ value: string }>("SELECT value FROM health_state WHERE key = $1", [LAST_OK_KEY]);
    return r.rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

async function writeLastOk(db: Db, at: string): Promise<void> {
  try {
    const u = await db.query("UPDATE health_state SET value = $2, updated_at = now() WHERE key = $1", [LAST_OK_KEY, at]);
    if (!u.rowCount) await db.query("INSERT INTO health_state (key, value) VALUES ($1, $2)", [LAST_OK_KEY, at]);
  } catch (e) {
    log("warn", "health_state_write_failed", errInfo(e));
  }
}

/** Whether the canary is configured (a flag only; the canary itself stays reachable only from runHealthCheck). */
export function canaryConfigured(cfg: Config): boolean {
  return !!(cfg.canary.userEmail && cfg.canary.siteUrl);
}

export async function runHealthCheck(d: HealthDeps, opts: { now?: Date; drill?: string } = {}): Promise<HealthResult> {
  const timeoutMs = d.cfg.healthTimeoutMs;
  const notRun: Check = { ok: false, detail: "not run" };
  const checks: HealthResult["checks"] = { db: { ok: false }, canary_refresh: { ...notRun }, canary_search_analytics: { ...notRun } };
  let status: HealthStatus = "FAIL";

  try {
    // 1. Database.
    const db = await timed("db", timeoutMs, () => d.db.query("SELECT 1 AS ok"));
    checks.db = { ok: !db.error, ms: db.ms, detail: db.error ? errInfo(db.error).message : undefined };
    if (!checks.db.ok) {
      checks.canary_refresh.detail = "not run: database check failed";
      checks.canary_search_analytics.detail = "not run: database check failed";
    } else {
      status = await canary(d, checks, timeoutMs, opts.now ?? new Date());
    }
  } catch (e) {
    // Any unexpected error shape is a FAIL, never a pass.
    status = "FAIL";
    log("error", "health_check_crashed", errInfo(e));
  }

  return {
    status,
    ok: status === "OK",
    at: new Date().toISOString(),
    canary_last_refresh_ok_at: checks.db.ok ? await readLastOk(d.db) : null,
    checks,
    ...(opts.drill ? { drill: opts.drill } : {}),
  };
}

async function canary(d: HealthDeps, checks: HealthResult["checks"], timeoutMs: number, now: Date): Promise<HealthStatus> {
  const { userEmail, siteUrl } = d.cfg.canary;
  if (!userEmail || !siteUrl) {
    checks.canary_refresh.detail = "canary not configured (CANARY_USER_EMAIL, CANARY_SITE_URL)";
    return "FAIL";
  }
  const user = await d.store.findUserByEmail(userEmail);
  if (!user) {
    checks.canary_refresh.detail = "canary user has not signed in to this server";
    return "FAIL";
  }
  const cred = await d.store.getCred(user.id, "google");
  if (!cred) {
    checks.canary_refresh.detail = "canary user has no stored Google credential";
    return "FAIL";
  }

  // 2. A real refresh, every time (no cached access token), so a revoked or expired grant shows immediately.
  const refresh = await timed("google refresh", timeoutMs, () =>
    refreshGoogle(d.fetchFn, { clientId: d.cfg.google.clientId, clientSecret: d.cfg.google.clientSecret, refresh: cred.secret }),
  );
  if (refresh.error || !refresh.value?.access_token) {
    const e = refresh.error;
    const expected = isExpectedReauth(e);
    checks.canary_refresh = {
      ok: false,
      ms: refresh.ms,
      detail: expected ? "invalid_grant: canary must sign in again (Testing-mode 7-day expiry)" : e ? errInfo(e).message : "no access_token in refresh response",
    };
    checks.canary_search_analytics.detail = "not run: refresh failed";
    return expected ? "EXPECTED_REAUTH" : "FAIL";
  }
  checks.canary_refresh = { ok: true, ms: refresh.ms };
  await writeLastOk(d.db, new Date().toISOString());

  // 3. A real Search Analytics call that must return rows.
  const access = refresh.value.access_token;
  const end = addDays(fmt(now), -3);
  const sa = await timed("search analytics", timeoutMs, () =>
    new GscClient(d.fetchFn, async () => access).searchAnalyticsQuery(siteUrl, { startDate: addDays(end, -6), endDate: end, dimensions: ["date"], rowLimit: 10 }),
  );
  const rows = Array.isArray(sa.value?.rows) ? sa.value!.rows!.length : 0;
  if (sa.error) {
    checks.canary_search_analytics = { ok: false, ms: sa.ms, rows: 0, detail: errInfo(sa.error).message };
    return "FAIL";
  }
  if (rows === 0) {
    checks.canary_search_analytics = { ok: false, ms: sa.ms, rows: 0, detail: "zero rows returned" };
    return "FAIL";
  }
  checks.canary_search_analytics = { ok: true, ms: sa.ms, rows };
  return "OK";
}

export class Alarm {
  private failing = false;
  private lastSentAt = 0;

  constructor(private webhookUrl: string, private fetchFn: FetchFn, private service: string, private repeatMs = 6 * 60 * 60 * 1000) {}

  private summary(r: HealthResult): string {
    const bad = Object.entries(r.checks)
      .filter(([, c]) => !c.ok)
      .map(([k, c]) => `${k}: ${c.detail ?? "failed"}`);
    if (r.drill) bad.unshift(`ALARM DRILL (${r.drill})`);
    return bad.join("; ");
  }

  private async send(text: string): Promise<boolean> {
    if (!this.webhookUrl) {
      log("error", "alarm_not_configured", { message: "ALARM_WEBHOOK_URL is empty; this alert went to logs only", alert: text });
      return false;
    }
    try {
      const res = await this.fetchFn(this.webhookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      log(res.ok ? "info" : "error", "alarm_sent", { delivered: res.ok, status: res.status });
      return res.ok;
    } catch (e) {
      log("error", "alarm_send_failed", errInfo(e));
      return false;
    }
  }

  reset(): void {
    this.failing = false;
    this.lastSentAt = 0;
  }

  /** Pages on FAIL only: first failure, then every repeatMs while still failing, and once when FAIL clears. */
  async report(r: HealthResult, opts: { force?: boolean } = {}): Promise<{ sent: boolean; delivered: boolean; kind?: "failure" | "recovery" }> {
    const now = Date.now();
    if (r.status === "FAIL") {
      const due = opts.force || !this.failing || now - this.lastSentAt >= this.repeatMs;
      this.failing = true;
      if (!due) return { sent: false, delivered: false };
      this.lastSentAt = now;
      const delivered = await this.send(`:rotating_light: ${this.service} health check FAILED: ${this.summary(r)}`);
      return { sent: true, delivered, kind: "failure" };
    }
    if (this.failing) {
      this.failing = false;
      this.lastSentAt = 0;
      const delivered = await this.send(`:white_check_mark: ${this.service} health check no longer failing (now ${r.status}).`);
      return { sent: true, delivered, kind: "recovery" };
    }
    if (r.status === "EXPECTED_REAUTH") log("warn", "health_expected_reauth", { last_refresh_ok_at: r.canary_last_refresh_ok_at });
    return { sent: false, delivered: false };
  }
}

/** Runs the health check on an interval and feeds the alarm. Returns a stop function. */
export function startMonitor(d: HealthDeps, alarm: Alarm, intervalMin: number): () => void {
  if (intervalMin <= 0) return () => {};
  const tick = async () => {
    try {
      const r = await runHealthCheck(d);
      log(r.status === "OK" ? "info" : "warn", "health_check", { status: r.status, db: r.checks.db.ok, refresh: r.checks.canary_refresh.ok, rows: r.checks.canary_search_analytics.rows ?? 0 });
      await alarm.report(r);
    } catch (e) {
      log("error", "health_monitor_error", errInfo(e));
    }
  };
  const h = setInterval(tick, intervalMin * 60 * 1000);
  h.unref();
  setTimeout(tick, 30_000).unref();
  return () => clearInterval(h);
}
