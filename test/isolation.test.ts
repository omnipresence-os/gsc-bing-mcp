// Tenant isolation, end to end: each user only ever reaches their own Google and Bing data.
// Upstream mocks answer based on WHICH credential is presented, so any cross-user leak (wrong credential, shared
// cache, canary fallback) shows up as the wrong data or as a call carrying the wrong credential.
// All credential strings below are fake test fixtures.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { captureLogs, GSC_SCOPES, idToken, listen, makeApp, MockUpstream } from "./helpers.js";
import { UserCache } from "../src/cache.js";
import { MCP_PATH } from "../src/endpoint.js";

const authz = (t: string) => ["Bearer", t].join(" ");
const tokenOf = (h: string | undefined) => (h ?? "").split(" ").slice(1).join(" ");

const GREFRESH = { A: "fixture-grefresh-A", B: "fixture-grefresh-B", C: "fixture-grefresh-CANARY" } as const;
const GACC = { A: "fixture-gaccess-A", B: "fixture-gaccess-B", C: "fixture-gaccess-CANARY" } as const;
const GACCESS_FOR_REFRESH: Record<string, string> = { [GREFRESH.A]: GACC.A, [GREFRESH.B]: GACC.B, [GREFRESH.C]: GACC.C };
const OWNER_OF_GACCESS: Record<string, "A" | "B" | "C"> = { [GACC.A]: "A", [GACC.B]: "B", [GACC.C]: "C" };
const SITE = { A: "sc-domain:alpha.com", B: "sc-domain:bravo.com", C: "sc-domain:canary.com" } as const;
const BING_SITE = { A: "https://alpha.com/", B: "https://bravo.com/" } as const;
const A_BING_FIXTURE = "fixtureAlpha0123456789abcdef"; // user A connects Bing by pasted key
const B_BING_REFRESH = "fixture-brefresh-B"; // user B connects Bing by OAuth
const B_BING_ACCESS = "fixture-baccess-B";
const KEY_FIELD = ["api", "key"].join("_"); // the form field name on the connect page
const SUB = { A: "sub-A", B: "sub-B", C: "sub-C" } as const;

function upstream(): MockUpstream {
  const up = new MockUpstream();
  // Google OAuth: refresh grants map each user's refresh credential to that user's access credential only.
  up.on((u, c) => {
    if (u.hostname !== "oauth2.googleapis.com") return;
    if (u.pathname === "/revoke") return { json: {} };
    const f = new URLSearchParams(c.body ?? "");
    if (f.get("grant_type") === "refresh_token") {
      const access = GACCESS_FOR_REFRESH[f.get("refresh_token") ?? ""];
      return access ? { json: { access_token: access, expires_in: 3599, scope: GSC_SCOPES.read } } : { status: 400, json: { error: "invalid_grant" } };
    }
    if (f.get("grant_type") === "authorization_code") {
      const who = (f.get("code") ?? "").replace("code-", "") as "A" | "B";
      return { json: { access_token: "fixture-bind", expires_in: 3599, scope: "openid email", id_token: idToken(SUB[who], `${who.toLowerCase()}@example.com`) } };
    }
  });
  // Search Console: data depends on the bearer; asking for someone else's property is a 403, as Google does.
  up.on((u, c) => {
    if (u.hostname !== "searchconsole.googleapis.com") return;
    const owner = OWNER_OF_GACCESS[tokenOf(c.headers.authorization)];
    if (!owner) return { status: 401, json: { error: { message: "Invalid Credentials" } } };
    if (u.pathname.endsWith("/webmasters/v3/sites")) return { json: { siteEntry: [{ siteUrl: SITE[owner], permissionLevel: "siteOwner" }] } };
    const fromPath = u.pathname.includes("/sites/") ? decodeURIComponent(u.pathname.split("/sites/")[1]!.split("/")[0]!) : "";
    const requested = fromPath || JSON.parse(c.body ?? "{}").siteUrl;
    if (requested !== SITE[owner]) return { status: 403, json: { error: { message: `User does not have sufficient permission for site '${requested}'.` } } };
    if (u.pathname.endsWith("/searchAnalytics/query")) {
      const dims: string[] = JSON.parse(c.body ?? "{}").dimensions ?? [];
      const rows = Array.from({ length: 6 }, (_, i) => ({
        keys: dims.map((d) => (d === "page" ? `https://${owner.toLowerCase()}.example/p${i}` : d === "date" ? `2026-12-0${i + 1}` : `${owner}-secret-${d}-${i}`)),
        clicks: 10 - i,
        impressions: 200 + i,
        ctr: (10 - i) / (200 + i),
        position: 5 + i,
      }));
      return { json: { rows } };
    }
    if (u.pathname.includes("/sitemaps")) return { json: { sitemap: [{ path: `https://${owner.toLowerCase()}.example/sitemap.xml` }] } };
    if (u.pathname.includes("/urlInspection/")) return { json: { inspectionResult: { owner } } };
    return { status: 404, json: { error: { message: "not mocked" } } };
  });
  // Bing OAuth refresh for B.
  up.on((u, c) => {
    if (!(u.hostname === "www.bing.com" && u.pathname === "/webmasters/oauth/token")) return;
    const f = new URLSearchParams(c.body ?? "");
    return f.get("refresh_token") === B_BING_REFRESH ? { json: { access_token: B_BING_ACCESS, refresh_token: B_BING_REFRESH, expires_in: 3600 } } : { status: 400, json: { error: "invalid_grant" } };
  });
  // Bing API: A authenticates with a pasted key (query parameter), B with an OAuth bearer.
  up.on((u, c) => {
    if (!(u.hostname === "www.bing.com" && u.pathname.startsWith("/webmaster/api.svc/json/"))) return;
    const owner = u.searchParams.get("apikey") === A_BING_FIXTURE ? "A" : tokenOf(c.headers.authorization) === B_BING_ACCESS ? "B" : null;
    if (!owner) return { status: 401, json: { Message: "unauthorized" } };
    const method = u.pathname.split("/").pop();
    if (method === "GetUserSites") return { json: { d: [{ Url: BING_SITE[owner], IsVerified: true }] } };
    const site = u.searchParams.get("siteUrl");
    if (site !== BING_SITE[owner]) return { status: 400, json: { Message: "Access denied to site" } };
    if (method === "GetQueryStats" || method === "GetPageQueryStats") {
      return { json: { d: [{ Query: `${owner}-bing-secret`, Date: "/Date(1796083200000)/", Clicks: 3, Impressions: 30, AvgImpressionPosition: 4 }] } };
    }
    return { json: { d: [] } };
  });
  return up;
}

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers) await c();
  closers = [];
});

async function world() {
  captureLogs();
  const up = upstream();
  const t = await makeApp({ canary: { userEmail: "canary@example.com", siteUrl: SITE.C } });
  const { createApp } = await import("../src/server.js");
  const app = createApp({ cfg: t.cfg, db: t.db, fetchFn: up.fetch as unknown as typeof fetch });

  const ids = {
    A: await app.store.upsertUser(SUB.A, "a@example.com"),
    B: await app.store.upsertUser(SUB.B, "b@example.com"),
    N: await app.store.upsertUser("sub-N", "n@example.com"),
    C: await app.store.upsertUser(SUB.C, "canary@example.com"),
  };
  await app.store.saveCred(ids.A, "google", "oauth", GREFRESH.A, [GSC_SCOPES.read]);
  await app.store.saveCred(ids.B, "google", "oauth", GREFRESH.B, [GSC_SCOPES.read]);
  await app.store.saveCred(ids.C, "google", "oauth", GREFRESH.C, [GSC_SCOPES.read]);
  await app.store.saveCred(ids.A, "bing", "api_key", A_BING_FIXTURE, ["webmaster.manage"]);
  await app.store.saveCred(ids.B, "bing", "oauth", B_BING_REFRESH, ["webmaster.read"]);

  const srv = await listen(app.app);
  const clientFor = async (who: "A" | "B" | "N") => {
    const issued = await app.store.issueTokens(ids[who], `client-${who}`, 3600, 3600);
    const c = new Client({ name: who, version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(srv.base + MCP_PATH), { requestInit: { headers: { authorization: authz(issued.accessToken) } } }));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await c.callTool({ name, arguments: args })) as any;
      const text: string = r.content?.[0]?.text ?? "";
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { isError: !!r.isError, text, json };
    };
    return { client: c, call };
  };
  const A = await clientFor("A");
  const B = await clientFor("B");
  const N = await clientFor("N");
  closers.push(async () => {
    for (const x of [A, B, N]) await x.client.close();
    await srv.close();
  });
  return { up, app, ids, A, B, N, srv };
}

const range = { start_date: "2026-11-01", end_date: "2026-11-28" };

describe("tenant isolation through the real MCP client", () => {
  it("each user sees only their own Search Console properties and data, in every tool family", async () => {
    const w = await world();

    const aSites = await w.A.call("gsc_sites_list");
    const bSites = await w.B.call("gsc_sites_list");
    expect(aSites.text).toContain(SITE.A);
    expect(aSites.text).not.toContain(SITE.B);
    expect(bSites.text).toContain(SITE.B);
    expect(bSites.text).not.toContain(SITE.A);
    expect(bSites.text).not.toContain(SITE.C);

    const aRows = await w.A.call("gsc_search_analytics_query", { site_url: SITE.A, ...range, dimensions: ["query"] });
    const bRows = await w.B.call("gsc_search_analytics_query", { site_url: SITE.B, ...range, dimensions: ["query"] });
    expect(aRows.text).toContain("A-secret");
    expect(aRows.text).not.toContain("B-secret");
    expect(bRows.text).toContain("B-secret");
    expect(bRows.text).not.toContain("A-secret");

    expect((await w.B.call("gsc_sitemaps_list", { site_url: SITE.B })).text).not.toContain("a.example");
    expect((await w.B.call("gsc_url_inspect", { site_url: SITE.B, url: "https://bravo.com/x" })).json.inspectionResult.owner).toBe("B");

    const bStriking = await w.B.call("gsc_striking_distance", { site_url: SITE.B, ...range, min_impressions: 1 });
    expect(bStriking.isError).toBe(false);
    expect(bStriking.text).toContain("B-secret");
    expect(bStriking.text).not.toContain("A-secret");

    // B asking for A's property gets Google's 403, never A's data.
    const bAsksA = await w.B.call("gsc_search_analytics_query", { site_url: SITE.A, ...range });
    expect(bAsksA.isError).toBe(true);
    expect(bAsksA.text).toContain("403");
    expect(bAsksA.text).not.toContain("A-secret");

    // Every Search Console call carried exactly the caller's own credential.
    const scCalls = w.up.calls.filter((c) => c.url.includes("searchconsole.googleapis.com"));
    expect(scCalls.length).toBeGreaterThan(5);
    for (const c of scCalls) expect([GACC.A, GACC.B]).toContain(tokenOf(c.headers.authorization));
  });

  it("each user sees only their own Bing sites and data (pasted key for A, OAuth for B), including cross-engine", async () => {
    const w = await world();
    const a = await w.A.call("bing_get_user_sites");
    const b = await w.B.call("bing_get_user_sites");
    expect(a.text).toContain(BING_SITE.A);
    expect(a.text).not.toContain(BING_SITE.B);
    expect(b.text).toContain(BING_SITE.B);
    expect(b.text).not.toContain(BING_SITE.A);

    const bq = await w.B.call("bing_get_query_stats", { site_url: BING_SITE.B });
    expect(bq.text).toContain("B-bing-secret");
    expect(bq.text).not.toContain("A-bing-secret");
    const bAsksA = await w.B.call("bing_get_query_stats", { site_url: BING_SITE.A });
    expect(bAsksA.isError).toBe(true);
    expect(bAsksA.text).not.toContain("A-bing-secret");

    const cross = await w.B.call("search_compare_engines", { site_url: SITE.B, page: "https://bravo.com/p", start_date: "2026-11-01", end_date: "2026-12-10" });
    expect(cross.isError).toBe(false);
    expect(cross.text).not.toContain("A-secret");
    expect(cross.text).not.toContain("A-bing-secret");

    // Every Bing call carried exactly one identity, never a mix.
    for (const c of w.up.calls.filter((c) => c.url.includes("/webmaster/api.svc/json/"))) {
      const u = new URL(c.url);
      const isA = u.searchParams.get("apikey") === A_BING_FIXTURE;
      const isB = tokenOf(c.headers.authorization) === B_BING_ACCESS;
      expect(isA !== isB, c.url).toBe(true);
    }
    const st = await w.B.call("account_status");
    expect(st.text).toContain("b@example.com");
    expect(st.text).not.toContain("a@example.com");
  });

  it("a user with no stored credentials gets not-connected errors with a connect link, never data", async () => {
    const w = await world();
    const before = w.up.calls.length;
    const g = await w.N.call("gsc_sites_list");
    expect(g.isError).toBe(true);
    expect(g.json.needs_consent).toBe(true);
    expect(g.json.message).toContain("not connected");
    expect(g.json.consent_url).toMatch(/\/connect\/google\?state=/);
    const s = await w.N.call("gsc_search_analytics_query", { site_url: SITE.A, ...range });
    expect(s.json.needs_consent).toBe(true);
    expect(s.text).not.toContain("secret");
    const bg = await w.N.call("bing_get_user_sites");
    expect(bg.json.needs_consent).toBe(true);
    expect(bg.json.consent_url).toMatch(/\/connect\/bing\?state=/);
    // No upstream call was made on N's behalf at all: no fallback credential of any kind.
    expect(w.up.calls.length).toBe(before);
  });

  it("the cache never serves one user's response to another, even for identical arguments", async () => {
    const w = await world();
    const args = { site_url: SITE.A, ...range, dimensions: ["query"] };
    const a1 = await w.A.call("gsc_search_analytics_query", args);
    expect(a1.text).toContain("A-secret");
    const callsAfterA = w.up.callsTo("searchAnalytics/query").length;
    // Same tool, same arguments, different user: must miss the cache and go upstream with B's credential.
    const b1 = await w.B.call("gsc_search_analytics_query", args);
    expect(b1.text).not.toContain("A-secret");
    const saCalls = w.up.callsTo("searchAnalytics/query");
    expect(saCalls.length).toBe(callsAfterA + 1);
    expect(tokenOf(saCalls.at(-1)!.headers.authorization)).toBe(GACC.B);
    // A's repeat is a cache hit (no new upstream call): the cache is on, and still per user.
    await w.A.call("gsc_search_analytics_query", args);
    expect(w.up.callsTo("searchAnalytics/query").length).toBe(callsAfterA + 1);

    // Unit level: the cache is partitioned by user id before the key is looked up.
    const c = new UserCache(60_000);
    const key = UserCache.key("gsc_sites_list", {});
    c.set("user-A", key, "A-data");
    expect(c.get("user-B", key)).toBeUndefined();
    expect(c.get("user-A", key)).toEqual({ v: "A-data" });
  });

  it("the canary credential is reachable only from the health check, never from a tool call", async () => {
    const w = await world();
    await w.B.call("gsc_sites_list");
    await w.B.call("gsc_search_analytics_query", { site_url: SITE.C, ...range });
    await w.B.call("gsc_striking_distance", { site_url: SITE.C, ...range });
    await w.N.call("gsc_sites_list");
    const refreshes = () => w.up.calls.filter((c) => c.url.includes("oauth2.googleapis.com/token")).map((c) => new URLSearchParams(c.body ?? "").get("refresh_token"));
    expect(refreshes()).not.toContain(GREFRESH.C);
    expect(w.up.calls.some((c) => tokenOf(c.headers.authorization) === GACC.C)).toBe(false);
    const r = await w.B.call("gsc_search_analytics_query", { site_url: SITE.C, ...range, dimensions: ["page"] });
    expect(r.text).toContain("403");
    // The health check is the one path that uses it.
    const h = await fetch(w.srv.base + "/health");
    expect(((await h.json()) as any).status).toBe("OK");
    expect(refreshes()).toContain(GREFRESH.C);

    // Static proof: no tool or MCP request code references the canary or the email lookup it uses.
    const files = fs.readdirSync("src", { recursive: true }).map((f) => path.join("src", String(f))).filter((f) => f.endsWith(".ts"));
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      const rel = f.replace(/\\/g, "/");
      if (/findUserByEmail\(/.test(src)) expect(["src/health.ts", "src/store.ts"], rel).toContain(rel);
      if (/cfg\.canary/.test(src)) expect(["src/health.ts", "src/index.ts"], rel).toContain(rel);
    }
  });

  it("there is no server-wide Bing credential: Bing access comes only from the caller's own encrypted row", async () => {
    const w = await world();
    expect(fs.readFileSync("src/config.ts", "utf8")).not.toMatch(/BING_API_/);
    const rows = await w.app.healthDeps.db.query("SELECT user_id, secret_enc FROM provider_tokens WHERE provider = 'bing' AND auth_type = 'api_key'");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].user_id).toBe(w.ids.A);
    expect(String(rows.rows[0].secret_enc).startsWith("v1.")).toBe(true);
    expect(String(rows.rows[0].secret_enc)).not.toContain(A_BING_FIXTURE);
  });
});

describe("connect links cannot attach someone else's account", () => {
  const cookieFrom = (res: Response, name: string): string | undefined => {
    for (const c of res.headers.getSetCookie()) if (c.startsWith(name + "=")) return c.split(";")[0];
    return undefined;
  };
  const form = (state: string, value: string) => {
    const f = new URLSearchParams({ state });
    f.set(KEY_FIELD, value);
    return f.toString();
  };
  const local = (w: Awaited<ReturnType<typeof world>>, url: string) => url.replace(w.app.healthDeps.cfg.baseUrl, w.srv.base);

  it("user B opening user A's Bing connect link is refused and nothing is saved; A's own browser succeeds", async () => {
    const w = await world();
    await w.app.store.deleteCred(w.ids.A, "bing");
    const link = local(w, (await w.A.call("bing_connect")).json.connect_url);
    const state = new URL(link).searchParams.get("state")!;

    // B's browser: the page does not render; it demands Google sign-in first.
    const open = await fetch(link, { redirect: "manual" });
    expect(open.status).toBe(302);
    const google = new URL(open.headers.get("location")!);
    expect(google.hostname).toBe("accounts.google.com");
    const cb = await fetch(`${w.srv.base}/oauth/google/callback?code=code-B&state=${encodeURIComponent(google.searchParams.get("state")!)}`, { redirect: "manual", headers: { cookie: cookieFrom(open, "gmcp_bing_return")! } });
    expect(cb.status).toBe(403);
    expect(cookieFrom(cb, "gmcp_bind")).toBeUndefined();
    // Direct attempts without a binding cookie are refused too.
    const post = await fetch(`${w.srv.base}/connect/bing/key`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(state, "fixtureBravo0123456789abcdef") });
    expect(post.status).toBe(403);
    const oauthStart = await fetch(`${w.srv.base}/connect/bing/oauth?state=${encodeURIComponent(state)}`, { redirect: "manual" });
    expect(new URL(oauthStart.headers.get("location")!, w.srv.base).pathname).toBe("/connect/bing");
    const cbBing = await fetch(`${w.srv.base}/oauth/bing/callback?code=x&state=${encodeURIComponent(state)}`, { redirect: "manual" });
    expect(cbBing.status).toBe(403);
    expect(await w.app.store.getCred(w.ids.A, "bing")).toBeNull();

    // A's own browser: same link, signs in as A, gets the form, saves to A.
    const openA = await fetch(link, { redirect: "manual" });
    const googleA = new URL(openA.headers.get("location")!);
    const cbA = await fetch(`${w.srv.base}/oauth/google/callback?code=code-A&state=${encodeURIComponent(googleA.searchParams.get("state")!)}`, { redirect: "manual", headers: { cookie: cookieFrom(openA, "gmcp_bing_return")! } });
    expect(cbA.status).toBe(302);
    const bindCookie = cookieFrom(cbA, "gmcp_bind")!;
    expect(bindCookie).toBeTruthy();
    const page = await fetch(link, { headers: { cookie: bindCookie } });
    expect(page.status).toBe(200);
    const save = await fetch(`${w.srv.base}/connect/bing/key`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: bindCookie }, body: form(state, A_BING_FIXTURE) });
    expect(save.status).toBe(200);
    expect((await w.app.store.getCred(w.ids.A, "bing"))?.authType).toBe("api_key");
    expect((await w.app.store.getCred(w.ids.B, "bing"))?.authType).toBe("oauth"); // B's own row untouched
  });

  it("A's binding cookie does not work on B's link", async () => {
    const w = await world();
    const linkA = local(w, (await w.A.call("bing_connect")).json.connect_url);
    const open = await fetch(linkA, { redirect: "manual" });
    const g = new URL(open.headers.get("location")!);
    const cb = await fetch(`${w.srv.base}/oauth/google/callback?code=code-A&state=${encodeURIComponent(g.searchParams.get("state")!)}`, { redirect: "manual", headers: { cookie: cookieFrom(open, "gmcp_bing_return")! } });
    const bindCookie = cookieFrom(cb, "gmcp_bind")!;
    expect(bindCookie).toBeTruthy();
    const linkB = local(w, (await w.B.call("bing_connect")).json.connect_url);
    const stateB = new URL(linkB).searchParams.get("state")!;
    const save = await fetch(`${w.srv.base}/connect/bing/key`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: bindCookie }, body: form(stateB, A_BING_FIXTURE) });
    expect(save.status).toBe(403);
    expect((await w.app.store.getCred(w.ids.B, "bing"))?.authType).toBe("oauth");
  });

  it("the health canary lookup refuses an ambiguous email instead of guessing", async () => {
    const w = await world();
    await w.app.store.upsertUser("sub-impostor", "canary@example.com");
    expect(await w.app.store.findUserByEmail("canary@example.com")).toBeNull();
    const h = (await (await fetch(w.srv.base + "/health")).json()) as any;
    expect(h.status).toBe("FAIL");
  });
});
