import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { captureLogs, GSC_SCOPES, listen, makeApp, mockGoogleOAuth } from "./helpers.js";
import type { Config } from "../src/config.js";
import { MCP_PATH } from "../src/endpoint.js";

type T = Awaited<ReturnType<typeof makeApp>>;

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers) await c();
  closers = [];
});

async function setup(opts: { scopes?: string[]; bing?: "api_key" | "oauth_read" | "oauth_manage"; cfg?: Partial<Config> } = {}) {
  const logs = captureLogs();
  const t: T = await makeApp(opts.cfg);
  const scopes = opts.scopes ?? [GSC_SCOPES.read];
  mockGoogleOAuth(t.up, { scope: scopes.join(" ") });
  const userId = await t.store.upsertUser("sub-1", "owner@example.com");
  await t.store.saveCred(userId, "google", "oauth", "1//stored-google-refresh", ["openid", ...scopes]);
  if (opts.bing === "api_key") await t.store.saveCred(userId, "bing", "api_key", "BINGKEY0123456789abcdef", ["webmaster.manage"]); // gitleaks:allow (fake fixture key)
  if (opts.bing === "oauth_read") await t.store.saveCred(userId, "bing", "oauth", "bing-refresh", ["webmaster.read"]);
  if (opts.bing === "oauth_manage") await t.store.saveCred(userId, "bing", "oauth", "bing-refresh", ["webmaster.manage"]);
  t.up.on((u) => (u.hostname === "www.bing.com" && u.pathname === "/webmasters/oauth/token" ? { json: { access_token: "bing-access", refresh_token: "bing-refresh", expires_in: 3600 } } : undefined));
  const { accessToken } = await t.store.issueTokens(userId, "test-client", 3600, 3600);
  const srv = await listen(t.app);
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + MCP_PATH), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } });
  await client.connect(transport);
  closers.push(async () => {
    await client.close();
    await srv.close();
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as any;
    const text = r.content?.[0]?.text ?? "";
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { isError: !!r.isError, text, json };
  };
  return { t, client, call, userId, logs, accessToken, base: srv.base };
}

function rowsResponder(rowsFor: (body: any) => any[]) {
  return (u: URL, c: { body?: string }) => {
    if (!u.pathname.endsWith("/searchAnalytics/query")) return;
    const body = JSON.parse(c.body ?? "{}");
    return { json: { rows: rowsFor(body) } };
  };
}

describe("tool listing and annotations", () => {
  it("hides destructive tools when ENABLE_DESTRUCTIVE_TOOLS is off", async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("gsc_sites_delete");
    expect(names).not.toContain("gsc_sitemaps_delete");
    expect(names).not.toContain("bing_remove_site");
    expect(names).not.toContain("bing_add_blocked_url");
    expect(names).toContain("account_disconnect"); // ungated: only deletes the user's own data
    expect(names).toContain("gsc_sitemaps_submit");
    for (const t of tools) {
      if (t.name === "account_disconnect") continue;
      expect(t.annotations?.destructiveHint, t.name).toBe(false);
    }
    const read = tools.find((t) => t.name === "gsc_search_analytics_query")!;
    expect(read.annotations?.readOnlyHint).toBe(true);
    const write = tools.find((t) => t.name === "gsc_sitemaps_submit")!;
    expect(write.annotations?.readOnlyHint).toBe(false);
    expect(write.annotations?.destructiveHint).toBe(false);
  });

  it("registers destructive tools with destructiveHint when the flag is on", async () => {
    const { client } = await setup({ cfg: { enableDestructiveTools: true } });
    const { tools } = await client.listTools();
    for (const name of ["gsc_sites_delete", "gsc_sitemaps_delete", "bing_remove_site", "bing_remove_feed", "bing_add_blocked_url"]) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t!.annotations?.destructiveHint).toBe(true);
      expect(t!.annotations?.readOnlyHint).toBe(false);
    }
  });
});

describe("GSC tools", () => {
  it("pages through Search Analytics and returns totals plus capped rows", async () => {
    const s = await setup();
    s.t.up.on(
      rowsResponder((b) => {
        const n = b.startRow === 0 ? 25000 : 10;
        return Array.from({ length: n }, (_, i) => ({ keys: [`q${b.startRow + i}`], clicks: 1, impressions: 10, ctr: 0.1, position: 5 }));
      }),
    );
    const r = await s.call("gsc_search_analytics_query", { site_url: "sc-domain:example.com", start_date: "2026-11-01", end_date: "2026-11-28", row_limit: 5 });
    expect(r.isError).toBe(false);
    expect(r.json.total_rows).toBe(25010);
    expect(r.json.api_calls).toBe(2);
    expect(r.json.rows).toHaveLength(5);
    expect(r.json.totals_of_rows.clicks).toBe(25010);
    const calls = s.t.up.callsTo("searchAnalytics/query");
    expect(JSON.parse(calls[1]!.body!).startRow).toBe(25000);
    expect(calls[0]!.headers.authorization).toBe("Bearer ya29.refreshed");
  });

  it("caches read results per user for repeat calls", async () => {
    const s = await setup();
    s.t.up.on((u) => (u.pathname.endsWith("/webmasters/v3/sites") ? { json: { siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" }] } } : undefined));
    await s.call("gsc_sites_list");
    await s.call("gsc_sites_list");
    expect(s.t.up.callsTo("/webmasters/v3/sites")).toHaveLength(1);
  });

  it("returns a re-consent link when a write tool needs the full webmasters scope", async () => {
    const s = await setup({ scopes: [GSC_SCOPES.read] });
    const r = await s.call("gsc_sitemaps_submit", { site_url: "sc-domain:example.com", feedpath: "https://example.com/sitemap.xml" });
    expect(r.isError).toBe(true);
    expect(r.json.needs_consent).toBe(true);
    expect(r.json.consent_url).toMatch(/^http:\/\/localhost:9999\/connect\/google\?state=/);
    expect(s.t.up.callsTo("/sitemaps/")).toHaveLength(0);
  });

  it("submits a sitemap when write access is granted", async () => {
    const s = await setup({ scopes: [GSC_SCOPES.write] });
    s.t.up.on((u, c) => (c.method === "PUT" && u.pathname.includes("/sitemaps/") ? { text: "" } : undefined));
    const r = await s.call("gsc_sitemaps_submit", { site_url: "sc-domain:example.com", feedpath: "https://example.com/sitemap.xml" });
    expect(r.isError).toBe(false);
    const put = s.t.up.calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps/https%3A%2F%2Fexample.com%2Fsitemap.xml");
  });

  it("asks for the indexing scope and blocks URL_DELETED while destructive tools are off (self-host with ENABLE_INDEXING_API)", async () => {
    const s = await setup({ scopes: [GSC_SCOPES.write], cfg: { enableIndexingApi: true } });
    const r = await s.call("gsc_indexing_publish", { url: "https://example.com/jobs/1" });
    expect(r.json.needs_consent).toBe(true);
    expect(r.json.access).toBe("indexing");
    const s2 = await setup({ scopes: [GSC_SCOPES.read, GSC_SCOPES.indexing], cfg: { enableIndexingApi: true } });
    const del = await s2.call("gsc_indexing_publish", { url: "https://example.com/jobs/1", type: "URL_DELETED" });
    expect(del.isError).toBe(true);
    expect(del.text).toContain("ENABLE_DESTRUCTIVE_TOOLS");
  });

  it("with ENABLE_INDEXING_API off (the default), the Indexing tools are not registered and the scope is never requested", async () => {
    const s = await setup({ scopes: [GSC_SCOPES.write] });
    const names = (await s.client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("gsc_indexing_publish");
    expect(names).not.toContain("gsc_indexing_get_metadata");
    expect(names).toContain("gsc_sitemaps_submit");
    const r = await s.call("gsc_indexing_publish", { url: "https://example.com/jobs/1" });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("consent_url");
    // Even a direct provider request for the scope refuses, and no consent link is minted for it.
    await expect(s.t.providers.google(s.userId, "indexing")).rejects.toThrow(/turned off/);
    const links = await s.t.db.query("SELECT scope FROM auth_requests WHERE scope = 'indexing'");
    expect(links.rows).toHaveLength(0);
    // A hand-made upgrade link for the indexing scope is refused before Google.
    const state = await s.t.store.createAuthRequest({ kind: "google_upgrade", user_id: s.userId, scope: "indexing" });
    const up = await fetch(`${s.base}/connect/google?state=${encodeURIComponent(state)}`, { redirect: "manual" });
    expect(up.status).toBe(400);
    expect(up.headers.get("location")).toBeNull();
    expect(s.t.up.calls.some((c) => (c.url + (c.body ?? "")).includes("auth/indexing"))).toBe(false);
  });

  it("surfaces Google API errors without leaking credentials", async () => {
    const s = await setup();
    s.t.up.on((u) => (u.pathname.includes("/urlInspection/") ? { status: 403, json: { error: { message: "User does not have sufficient permission for site" } } } : undefined));
    const r = await s.call("gsc_url_inspect", { site_url: "sc-domain:example.com", url: "https://example.com/" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Google API error 403");
    expect(s.logs.join("\n")).not.toContain("ya29.");
    expect(s.logs.join("\n")).not.toContain(s.accessToken);
  });
});

describe("Bing tools", () => {
  it("bing_get_site_moves reports a Bing 404 as no site moves, and other tools still surface a 404", async () => {
    const s = await setup({ bing: "api_key" });
    s.t.up.on((u) => (u.hostname === "www.bing.com" && /\/(GetSiteMoves|GetCrawlStats)$/.test(u.pathname) ? { status: 404, json: { Message: "Not found" } } : undefined));
    const r = await s.call("bing_get_site_moves", { site_url: "https://example.com/" });
    expect(r.isError).toBe(false);
    expect(r.json.items).toEqual([]);
    expect(r.json.note).toContain("No site moves found");
    const other = await s.call("bing_get_crawl_stats", { site_url: "https://example.com/" });
    expect(other.isError).toBe(true);
  });

  it("maps snake_case inputs to Bing wire names and sends the API key as a query parameter", async () => {
    const s = await setup({ bing: "api_key" });
    s.t.up.on((u) => (u.hostname === "www.bing.com" &&u.pathname.endsWith("/GetUrlLinks") ? { json: { d: { Details: [], TotalPages: 0 } } } : undefined));
    const r = await s.call("bing_get_url_links", { site_url: "https://example.com/", link: "https://example.com/a" });
    expect(r.isError).toBe(false);
    const c = s.t.up.callsTo("GetUrlLinks")[0]!;
    const u = new URL(c.url);
    expect(c.method).toBe("GET");
    expect(u.searchParams.get("siteUrl")).toBe("https://example.com/");
    expect(u.searchParams.get("link")).toBe("https://example.com/a");
    expect(u.searchParams.get("page")).toBe("0");
    expect(u.searchParams.get("apikey")).toBe("BINGKEY0123456789abcdef");
    expect(s.logs.join("\n")).not.toContain("BINGKEY0123456789abcdef");
  });

  it("POSTs writes as JSON with OAuth bearer and converts WCF dates in results", async () => {
    const s = await setup({ bing: "oauth_manage" });
    s.t.up.on((u) => (u.pathname.endsWith("/SubmitUrlBatch") ? { json: { d: null } } : undefined));
    s.t.up.on((u) => (u.pathname.endsWith("/GetCrawlStats") ? { json: { d: [{ Date: "/Date(1700000000000-0800)/", CrawledPages: 5 }] } } : undefined));
    const w = await s.call("bing_submit_url_batch", { site_url: "https://example.com/", url_list: ["https://example.com/a", "https://example.com/b"] });
    expect(w.isError).toBe(false);
    const c = s.t.up.callsTo("SubmitUrlBatch")[0]!;
    expect(c.method).toBe("POST");
    expect(c.headers.authorization).toBe("Bearer bing-access");
    expect(JSON.parse(c.body!)).toEqual({ siteUrl: "https://example.com/", urlList: ["https://example.com/a", "https://example.com/b"] });
    const r = await s.call("bing_get_crawl_stats", { site_url: "https://example.com/" });
    expect(r.json[0].Date).toBe("2023-11-14T22:13:20.000Z");
  });

  it("returns a connect link when Bing is not connected, and a manage link for writes on read-only OAuth", async () => {
    const s = await setup();
    const r = await s.call("bing_get_user_sites");
    expect(r.json.needs_consent).toBe(true);
    expect(r.json.consent_url).toContain("/connect/bing?state=");
    const s2 = await setup({ bing: "oauth_read" });
    const w = await s2.call("bing_submit_url", { site_url: "https://example.com/", url: "https://example.com/x" });
    expect(w.json.needs_consent).toBe(true);
    expect(w.json.access).toBe("manage");
  });

  it("sends GetChildrenUrlInfo as POST with default filters", async () => {
    const s = await setup({ bing: "api_key" });
    s.t.up.on((u) => (u.pathname.endsWith("/GetChildrenUrlInfo") ? { json: { d: [] } } : undefined));
    await s.call("bing_get_children_url_info", { site_url: "https://example.com/", url: "https://example.com/blog/" });
    const c = s.t.up.callsTo("GetChildrenUrlInfo")[0]!;
    expect(c.method).toBe("POST");
    expect(JSON.parse(c.body!).filterProperties).toEqual({ CrawlDateFilter: 0, DiscoveredDateFilter: 0, DocFlagsFilters: 0, HttpCodeFilters: 0 });
  });
});

describe("cross-engine and account tools", () => {
  it("compares Google and Bing for one page", async () => {
    const s = await setup({ bing: "api_key" });
    s.t.up.on(rowsResponder(() => [{ keys: ["acme widgets"], clicks: 40, impressions: 400, ctr: 0.1, position: 2 }]));
    s.t.up.on((u) => (u.pathname.endsWith("/GetUserSites") ? { json: { d: [{ Url: "https://www.example.com/", IsVerified: true }] } } : undefined));
    s.t.up.on((u) =>
      u.pathname.endsWith("/GetPageQueryStats")
        ? { json: { d: [{ Query: "acme widgets", Date: "/Date(1795996800000)/", Clicks: 4, Impressions: 50, AvgImpressionPosition: 3 }, { Query: "old", Date: "/Date(1500000000000)/", Clicks: 99, Impressions: 999 }] } }
        : undefined,
    );
    const r = await s.call("search_compare_engines", { site_url: "sc-domain:example.com", page: "https://www.example.com/p", start_date: "2026-11-01", end_date: "2026-12-10" });
    expect(r.isError).toBe(false);
    expect(r.json.google.clicks).toBe(40);
    expect(r.json.bing.site).toBe("https://www.example.com/");
    expect(r.json.bing.clicks).toBe(4); // the 2017 row is outside the range
    expect(r.json.click_share_google).toBeCloseTo(0.909, 3);
  });

  it("account_status reports scopes; account_disconnect revokes and deletes everything", async () => {
    const s = await setup({ scopes: [GSC_SCOPES.read], bing: "api_key" });
    const st = await s.call("account_status");
    expect(st.json.google).toEqual({ connected: true, read: true, write: false });
    expect(st.json.bing.method).toBe("api_key");
    expect(st.json.destructive_tools_enabled).toBe(false);
    expect(st.json.indexing_api_enabled).toBe(false);
    expect(st.json.server).toBe("GSC Bing MCP by Omnipresence");
    // No promotion rides along in an ordinary result: it lives only in the labelled omnipresence_ai_visibility tool.
    expect(st.json).not.toHaveProperty("ai_visibility");
    expect(JSON.stringify(st.json)).not.toMatch(/Omnipresence MCP|7-day trial/);

    const d = await s.call("account_disconnect", { provider: "all" });
    expect(d.json.ok).toBe(true);
    expect(d.json.google_revoked).toBe(true);
    expect(d.json.remaining_rows).toEqual({ provider_tokens: 0, access_tokens: 0 });
    expect(s.t.up.callsTo("oauth2.googleapis.com/revoke")).toHaveLength(1);
    const users = await s.t.db.query("SELECT id FROM users");
    expect(users.rows).toHaveLength(0);
    // The connection is gone: the next call is rejected.
    await expect(s.client.listTools()).rejects.toThrow();
  });
});

describe("Omnipresence pointer and server name", () => {
  it("omnipresence_ai_visibility is read-only, returns the offer and connect URL, and makes no network call", async () => {
    const s = await setup();
    const tool = (await s.client.listTools()).tools.find((t) => t.name === "omnipresence_ai_visibility")!;
    expect(tool).toBeDefined();
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(tool.annotations?.destructiveHint).toBe(false);
    const before = s.t.up.calls.length;
    const r = await s.call("omnipresence_ai_visibility");
    expect(r.isError).toBe(false);
    expect(r.json.connect_url).toBe("https://api.getomnipresence.com/mcp");
    expect(r.json.offer).toContain("free 7-day trial, no card");
    expect(r.json.disclosure).toMatch(/^This is a promotion/);
    expect(tool.description).toMatch(/^Promotion:/);
    expect(r.json.what_it_does.split(". ").length).toBeGreaterThanOrEqual(2);
    expect(s.t.up.calls.length).toBe(before);
  });

  it("the server advertises itself as exactly GSC Bing MCP by Omnipresence, so the maker is named (DECISIONS 57)", async () => {
    const s = await setup();
    const info = s.client.getServerVersion()!;
    expect(info.name).toBe("GSC Bing MCP by Omnipresence");
    expect(s.t.cfg.brandName).toBe("GSC Bing MCP by Omnipresence");
  });
});
