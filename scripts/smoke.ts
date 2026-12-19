// Local smoke test: boots the real HTTP server on pg-mem with stubbed Google and Bing upstreams, runs the full
// OAuth browser flow over real sockets (discovery, register, authorize, callback, token), then drives the MCP endpoint (MCP_PATH) with the
// official MCP SDK client: lists tools and calls one tool from every group. No real credentials are used.
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/server.js";
import { pkceChallenge } from "../src/auth/crypto.js";
import { setLogSink } from "../src/log.js";
import { MCP_PATH, PRM_PATH, mcpUrl } from "../src/endpoint.js";
import { GSC_SCOPES, listen, memDb, MockUpstream, idToken, testConfig } from "../test/helpers.js";

const logLines: string[] = [];
setLogSink((l) => logLines.push(l));

const up = new MockUpstream();
up.on((u, c) => {
  if (u.hostname !== "oauth2.googleapis.com") return;
  const g = new URLSearchParams(c.body ?? "").get("grant_type");
  if (g === "authorization_code") return { json: { access_token: "ya29.smoke", expires_in: 3599, refresh_token: "1//smoke", scope: `openid ${GSC_SCOPES.read}`, id_token: idToken("smoke-sub", "smoke@example.com") } };
  return { json: { access_token: "ya29.smoke2", expires_in: 3599, scope: GSC_SCOPES.read } };
});
up.on((u) => (u.pathname.endsWith("/webmasters/v3/sites") ? { json: { siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" }] } } : undefined));
up.on((u, c) => {
  if (!u.pathname.endsWith("/searchAnalytics/query")) return;
  const b = JSON.parse(c.body ?? "{}");
  const dims: string[] = b.dimensions ?? [];
  const rows = Array.from({ length: 40 }, (_, i) => ({
    keys: dims.map((d) => (d === "page" ? `https://example.com/p${i % 7}` : d === "date" ? `2026-12-0${(i % 9) + 1}` : `${d}-${i}`)),
    clicks: 40 - i,
    impressions: 400 + i * 10,
    ctr: (40 - i) / (400 + i * 10),
    position: 1 + i * 0.5,
  }));
  return { json: { rows } };
});

const db = await memDb();
const cfg = testConfig();
const { app } = createApp({ cfg, db, fetchFn: up.fetch as unknown as typeof fetch });
const srv = await listen(app);
const base = srv.base;
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail]);

try {
  const meta = (await (await fetch(base + "/.well-known/oauth-authorization-server")).json()) as any;
  check("discovery: authorization server metadata", !!meta.registration_endpoint);
  const prm = await fetch(base + PRM_PATH + MCP_PATH);
  check("discovery: protected resource metadata advertises the endpoint", prm.ok && ((await prm.json()) as any).resource === mcpUrl(cfg.baseUrl));

  const redirect = "http://localhost:6274/oauth/callback";
  const reg = (await (await fetch(base + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "smoke", redirect_uris: [redirect] }) })).json()) as any;
  check("register (DCR)", !!reg.client_id);

  const verifier = crypto.randomBytes(32).toString("base64url");
  const auth = await fetch(`${base}/authorize?` + new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", state: "s1" }), { redirect: "manual" });
  const google = new URL(auth.headers.get("location")!);
  check("authorize redirects to Google with read-only scope", google.hostname === "accounts.google.com" && google.searchParams.get("scope")!.split(" ").includes(GSC_SCOPES.read));
  const cb = await fetch(`${base}/oauth/google/callback?code=c&state=${encodeURIComponent(google.searchParams.get("state")!)}`, { redirect: "manual" });
  const code = new URL(cb.headers.get("location")!).searchParams.get("code")!;
  check("Google callback returns a code to the client", !!code);
  const tok = (await (await fetch(base + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }).toString() })).json()) as any;
  check("token exchange", !!tok.access_token);

  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + MCP_PATH), { requestInit: { headers: { authorization: `Bearer ${tok.access_token}` } } }));
  const { tools } = await client.listTools();
  check("tools/list", tools.length > 60, `${tools.length} tools registered (destructive off)`);

  const site = "sc-domain:example.com";
  const range = { start_date: "2026-11-01", end_date: "2026-11-28" };
  const calls: [string, Record<string, unknown>][] = [
    ["gsc_sites_list", {}],
    ["gsc_search_analytics_query", { site_url: site, ...range, dimensions: ["query", "page"], row_limit: 3 }],
    ["gsc_striking_distance", { site_url: site, ...range, min_impressions: 1 }],
    ["gsc_ctr_outliers", { site_url: site, ...range, min_impressions: 1 }],
    ["gsc_content_decay", { site_url: site, ...range, min_prior_clicks: 1, min_drop_pct: 0 }],
    ["gsc_compare_periods", { site_url: site, ...range }],
    ["gsc_cannibalization", { site_url: site, ...range, min_impressions: 1 }],
    ["gsc_brand_split", { site_url: site, ...range, brand_terms: ["query-1"] }],
    ["gsc_new_and_lost_queries", { site_url: site, ...range }],
    ["gsc_search_appearance", { site_url: site, ...range }],
    ["account_status", {}],
  ];
  for (const [name, args] of calls) {
    const r = (await client.callTool({ name, arguments: args })) as any;
    check(`call ${name}`, !r.isError, r.isError ? String(r.content?.[0]?.text).slice(0, 120) : "");
  }
  const w = (await client.callTool({ name: "gsc_sitemaps_submit", arguments: { site_url: site, feedpath: "https://example.com/sitemap.xml" } })) as any;
  check("write tool on read-only grant returns a consent link", !!JSON.parse(w.content[0].text).consent_url);
  const b = (await client.callTool({ name: "bing_get_user_sites", arguments: {} })) as any;
  check("Bing tool without Bing returns a connect link", JSON.parse(b.content[0].text).consent_url?.includes("/connect/bing"));
  const page = await fetch(JSON.parse(b.content[0].text).consent_url.replace(cfg.baseUrl, base), { redirect: "manual" });
  check("Bing connect link asks for Google sign-in first (browser binding)", page.status === 302 && new URL(page.headers.get("location") ?? "http://x").hostname === "accounts.google.com");
  const health = await fetch(base + "/health");
  check("/health reports 503 without a canary configured", health.status === 503);
  await client.close();

  const leaked = ["ya29.", "1//smoke", tok.access_token, tok.refresh_token].filter((s) => logLines.join("\n").includes(s));
  check("no credentials in logs", leaked.length === 0, `${logLines.length} log lines checked`);
} finally {
  await srv.close();
}

for (const [n, ok, d] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  (" + d + ")" : ""}`);
const failed = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - failed}/${results.length} smoke checks passed`);
process.exit(failed ? 1 : 0);
