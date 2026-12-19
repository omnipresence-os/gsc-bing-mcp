import { describe, expect, it } from "vitest";
import { captureLogs, GSC_SCOPES, listen, makeApp, mockGoogleOAuth, MockUpstream } from "./helpers.js";
import { Alarm, isExpectedReauth, runHealthCheck, type HealthResult } from "../src/health.js";
import { UpstreamAuthError } from "../src/auth/google.js";
import type { Db } from "../src/db/index.js";

const HOOK = "https://hooks.example.com/alarm";
type Up = MockUpstream;

/** Overrides the Google refresh response (checked before the default OAuth mock). */
const refreshReturns = (up: Up, r: { status?: number; json?: unknown; text?: string; hang?: boolean; networkError?: boolean }) =>
  up.handlers.unshift((u) => (u.hostname === "oauth2.googleapis.com" && u.pathname === "/token" ? r : undefined));
const analyticsReturns = (up: Up, r: { status?: number; json?: unknown; hang?: boolean }) =>
  up.handlers.unshift((u) => (u.pathname.endsWith("/searchAnalytics/query") ? r : undefined));

async function setup(opts: { rows?: number; canary?: boolean; timeoutMs?: number } = {}) {
  captureLogs();
  const t = await makeApp({
    alarmWebhookUrl: HOOK,
    healthTimeoutMs: opts.timeoutMs ?? 2000,
    canary: opts.canary === false ? { userEmail: "", siteUrl: "" } : { userEmail: "canary@example.com", siteUrl: "sc-domain:example.com" },
  });
  mockGoogleOAuth(t.up, { scope: GSC_SCOPES.read });
  t.up.on((u) =>
    u.pathname.endsWith("/searchAnalytics/query")
      ? { json: { rows: Array.from({ length: opts.rows ?? 3 }, (_, i) => ({ keys: [`2026-12-0${i + 1}`], clicks: 1, impressions: 2, ctr: 0.5, position: 3 })) } }
      : undefined,
  );
  t.up.on((u) => (u.toString() === HOOK ? { json: { ok: true } } : undefined));
  const userId = await t.store.upsertUser("canary-sub", "canary@example.com");
  await t.store.saveCred(userId, "google", "oauth", "1//canary-refresh", [GSC_SCOPES.read]);
  const alarm = new Alarm(HOOK, t.up.fetch as unknown as typeof fetch, "test");
  return { ...t, userId, alarm };
}

const deadDb: Db = {
  query: async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
  },
};

describe("health: OK", () => {
  it("is OK only after a real refresh and a non-empty Search Analytics call, and records canary_last_refresh_ok_at", async () => {
    const t = await setup();
    const r = await runHealthCheck(t.healthDeps);
    expect(r.status).toBe("OK");
    expect(r.ok).toBe(true);
    expect(r.checks.canary_search_analytics.rows).toBe(3);
    expect(r.canary_last_refresh_ok_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Every check refreshes again (no cached access), so an expired grant shows at once.
    await runHealthCheck(t.healthDeps);
    expect(t.up.callsTo("oauth2.googleapis.com/token")).toHaveLength(2);
    expect((await t.alarm.report(r)).sent).toBe(false);
  });
});

describe("health: EXPECTED_REAUTH", () => {
  it("is EXPECTED_REAUTH when refresh returns 400 invalid_grant and the DB passed; does not page; keeps the last OK time", async () => {
    const t = await setup();
    const ok = await runHealthCheck(t.healthDeps);
    refreshReturns(t.up, { status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } });
    const r = await runHealthCheck(t.healthDeps);
    expect(r.status).toBe("EXPECTED_REAUTH");
    expect(r.ok).toBe(false);
    expect(r.checks.db.ok).toBe(true);
    expect(r.checks.canary_refresh.detail).toContain("invalid_grant");
    expect(r.canary_last_refresh_ok_at).toBe(ok.canary_last_refresh_ok_at); // a stuck reauth stays visible
    expect(await t.alarm.report(r)).toEqual({ sent: false, delivered: false });
    expect(t.up.callsTo(HOOK)).toHaveLength(0);
  });

  it("canary_last_refresh_ok_at survives a restart (stored in the database)", async () => {
    const t = await setup();
    const ok = await runHealthCheck(t.healthDeps);
    refreshReturns(t.up, { status: 400, json: { error: "invalid_grant" } });
    const { createApp } = await import("../src/server.js");
    const restarted = createApp({ cfg: t.cfg, db: t.db, fetchFn: t.up.fetch as unknown as typeof fetch });
    const r = await runHealthCheck(restarted.healthDeps);
    expect(r.status).toBe("EXPECTED_REAUTH");
    expect(r.canary_last_refresh_ok_at).toBe(ok.canary_last_refresh_ok_at);
  });

  it("is null when the canary never had a successful refresh", async () => {
    const t = await setup();
    refreshReturns(t.up, { status: 400, json: { error: "invalid_grant" } });
    expect((await runHealthCheck(t.healthDeps)).canary_last_refresh_ok_at).toBeNull();
  });
});

describe("health: FAIL (and it pages)", () => {
  const cases: [string, (t: Awaited<ReturnType<typeof setup>>) => void, string][] = [
    ["refresh 400 with a different OAuth error (invalid_client)", (t) => refreshReturns(t.up, { status: 400, json: { error: "invalid_client" } }), "invalid_client"],
    ["refresh 400 with a non-JSON body", (t) => refreshReturns(t.up, { status: 400, text: "<html>Bad Request</html>" }), "unrecognized error body"],
    ["refresh 400 with error not a string", (t) => refreshReturns(t.up, { status: 400, json: { error: { code: "invalid_grant" } } }), "unrecognized error body"],
    ["refresh 401 invalid_grant (wrong status)", (t) => refreshReturns(t.up, { status: 401, json: { error: "invalid_grant" } }), "401"],
    ["refresh 500", (t) => refreshReturns(t.up, { status: 500, json: { error: "internal_failure" } }), "500"],
    ["refresh 200 without access_token", (t) => refreshReturns(t.up, { status: 200, json: { expires_in: 3600 } }), "no access_token"],
    ["refresh network error", (t) => refreshReturns(t.up, { networkError: true }), "fetch failed"],
    ["Search Analytics 500", (t) => analyticsReturns(t.up, { status: 500, json: { error: { message: "Backend Error" } } }), "Backend Error"],
    ["Search Analytics 400 (bad query)", (t) => analyticsReturns(t.up, { status: 400, json: { error: { message: "Invalid dimension" } } }), "Invalid dimension"],
    ["Search Analytics returns zero rows", (t) => analyticsReturns(t.up, { json: { rows: [] } }), "zero rows"],
    ["Search Analytics returns no rows field", (t) => analyticsReturns(t.up, { json: {} }), "zero rows"],
  ];
  for (const [name, arrange, detail] of cases) {
    it(name, async () => {
      const t = await setup();
      arrange(t);
      const r = await runHealthCheck(t.healthDeps);
      expect(r.status).toBe("FAIL");
      expect(JSON.stringify(r.checks)).toContain(detail);
      expect(await t.alarm.report(r)).toMatchObject({ sent: true, delivered: true, kind: "failure" });
    });
  }

  it("refresh timeout", async () => {
    const t = await setup({ timeoutMs: 100 });
    refreshReturns(t.up, { hang: true });
    const r = await runHealthCheck(t.healthDeps);
    expect(r.status).toBe("FAIL");
    expect(r.checks.canary_refresh.detail).toContain("timed out");
  });

  it("Search Analytics timeout", async () => {
    const t = await setup({ timeoutMs: 100 });
    analyticsReturns(t.up, { hang: true });
    const r = await runHealthCheck(t.healthDeps);
    expect(r.status).toBe("FAIL");
    expect(r.checks.canary_search_analytics.detail).toContain("timed out");
  });

  it("dead database: FAIL even if Google would say invalid_grant", async () => {
    const t = await setup();
    refreshReturns(t.up, { status: 400, json: { error: "invalid_grant" } });
    const r = await runHealthCheck({ ...t.healthDeps, db: deadDb });
    expect(r.status).toBe("FAIL");
    expect(r.checks.db.ok).toBe(false);
    expect(r.checks.canary_refresh.detail).toContain("database check failed");
    expect(t.up.callsTo("oauth2.googleapis.com")).toHaveLength(0);
  });

  it("canary not configured, canary never signed in, and canary without a Google credential", async () => {
    expect((await runHealthCheck((await setup({ canary: false })).healthDeps)).status).toBe("FAIL");
    const t = await setup();
    await t.store.deleteCred(t.userId, "google");
    expect((await runHealthCheck(t.healthDeps)).checks.canary_refresh.detail).toContain("no stored Google credential");
    await t.store.deleteUser(t.userId);
    expect((await runHealthCheck(t.healthDeps)).checks.canary_refresh.detail).toContain("has not signed in");
  });

  it("an unexpected error shape anywhere is FAIL", async () => {
    const t = await setup();
    const broken = { ...t.healthDeps, store: { ...t.store, findUserByEmail: async () => { throw "weird non-Error throw"; } } as any };
    const r = await runHealthCheck(broken);
    expect(r.status).toBe("FAIL");
  });

  it("isExpectedReauth is strict", () => {
    expect(isExpectedReauth(new UpstreamAuthError("google", "x", 400, "invalid_grant"))).toBe(true);
    expect(isExpectedReauth(new UpstreamAuthError("bing", "x", 400, "invalid_grant"))).toBe(false);
    expect(isExpectedReauth(new UpstreamAuthError("google", "x", 400, "invalid_request"))).toBe(false);
    expect(isExpectedReauth(new UpstreamAuthError("google", "invalid_grant", 400))).toBe(false);
    expect(isExpectedReauth(new Error("invalid_grant"))).toBe(false);
  });
});

describe("/health endpoint", () => {
  it("returns 200 for OK, 200 for EXPECTED_REAUTH, 503 for FAIL, with status and canary_last_refresh_ok_at", async () => {
    const t = await setup();
    const srv = await listen(t.app);
    try {
      const ok = await fetch(srv.base + "/health");
      expect(ok.status).toBe(200);
      const okBody = (await ok.json()) as any;
      expect(okBody.status).toBe("OK");
      expect(okBody.canary_last_refresh_ok_at).toBeTruthy();

      refreshReturns(t.up, { status: 400, json: { error: "invalid_grant" } });
      const re = await fetch(srv.base + "/health");
      expect(re.status).toBe(200);
      expect(((await re.json()) as any).status).toBe("EXPECTED_REAUTH");

      refreshReturns(t.up, { status: 500, json: {} });
      const fail = await fetch(srv.base + "/health");
      expect(fail.status).toBe(503);
      expect(((await fail.json()) as any).status).toBe("FAIL");

      expect((await fetch(srv.base + "/livez")).status).toBe(200);
    } finally {
      await srv.close();
    }
  });
});

describe("alarm policy", () => {
  const mk = (status: HealthResult["status"]): HealthResult => ({
    status,
    ok: status === "OK",
    at: "",
    canary_last_refresh_ok_at: null,
    checks: { db: { ok: true }, canary_refresh: { ok: status === "OK", detail: status === "OK" ? undefined : "boom" }, canary_search_analytics: { ok: status === "OK" } },
  });

  it("pages on FAIL, stays quiet while still failing, repeats after the interval, and announces when FAIL clears", async () => {
    const t = await setup();
    const alarm = new Alarm(HOOK, t.up.fetch as unknown as typeof fetch, "test", 300);
    expect(await alarm.report(mk("FAIL"))).toMatchObject({ sent: true, kind: "failure" });
    expect((await alarm.report(mk("FAIL"))).sent).toBe(false);
    await new Promise((r) => setTimeout(r, 350));
    expect((await alarm.report(mk("FAIL"))).sent).toBe(true);
    expect(await alarm.report(mk("EXPECTED_REAUTH"))).toMatchObject({ sent: true, kind: "recovery" });
    expect((await alarm.report(mk("EXPECTED_REAUTH"))).sent).toBe(false);
    expect((await alarm.report(mk("OK"))).sent).toBe(false);
    const posts = t.up.callsTo(HOOK).map((c) => JSON.parse(c.body!).text as string);
    expect(posts).toHaveLength(3);
    expect(posts[2]).toContain("now EXPECTED_REAUTH");
  });

  it("never pages for EXPECTED_REAUTH, however long it lasts", async () => {
    const t = await setup();
    const alarm = new Alarm(HOOK, t.up.fetch as unknown as typeof fetch, "test", 0);
    for (let i = 0; i < 5; i++) expect((await alarm.report(mk("EXPECTED_REAUTH"))).sent).toBe(false);
    expect(t.up.callsTo(HOOK)).toHaveLength(0);
  });
});

describe("alarm drill (/admin/fire-alarm)", () => {
  it("requires the admin token", async () => {
    const t = await setup();
    const srv = await listen(t.app);
    try {
      expect((await fetch(srv.base + "/admin/fire-alarm", { method: "POST" })).status).toBe(401);
      expect((await fetch(srv.base + "/admin/fire-alarm", { method: "POST", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    } finally {
      await srv.close();
    }
  });

  it("exercises the FAIL path with a really unreachable database and delivers to the alarm sink", async () => {
    const t = await setup();
    const srv = await listen(t.app);
    try {
      const res = await fetch(srv.base + "/admin/fire-alarm", { method: "POST", headers: { authorization: "Bearer admin-test-value" } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body).toMatchObject({ fired: true, status: "FAIL", sent: true, delivered: true, kind: "failure" });
      expect(body.db_check.ok).toBe(false);
      expect(body.db_check.detail).toMatch(/ECONNREFUSED|connect/i); // a genuine connection failure from pg, not a flag
      const posts = t.up.callsTo(HOOK);
      expect(posts).toHaveLength(1);
      const text = JSON.parse(posts[0]!.body!).text as string;
      expect(text).toContain("FAILED");
      expect(text).toContain("ALARM DRILL (database unreachable)");
      expect(text).toContain("db:");
      // The real service is unaffected: its own health is still OK afterwards.
      expect(((await (await fetch(srv.base + "/health")).json()) as any).status).toBe("OK");
    } finally {
      await srv.close();
    }
  });
});
