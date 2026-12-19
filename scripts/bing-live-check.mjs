// One real, read-only Bing Webmaster API call chain against a real account:
//   GetUserSites, then GetQueryStats on the first site.
// Credentials come from the environment only (set them in the shell that runs this, never on the command line):
//   BING_API_KEY        a Bing Webmaster API key, sent as the apikey query parameter, or
//   BING_ACCESS_TOKEN   a Bing OAuth access token, sent as a Bearer header.
// Optional: BING_API_BASE (default https://www.bing.com/webmaster/api.svc/json).
// Prints only HTTP status and row counts. Never prints the key, the token, site URLs or response bodies.
const base = (process.env.BING_API_BASE || "https://www.bing.com/webmaster/api.svc/json").replace(/\/+$/, "");
const apiKey = process.env.BING_API_KEY || "";
const bearer = process.env.BING_ACCESS_TOKEN || "";

if (!apiKey && !bearer) {
  console.error("Set BING_API_KEY or BING_ACCESS_TOKEN in the environment first.");
  process.exit(2);
}

async function call(method, params = {}) {
  const url = new URL(`${base}/${method}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const headers = { accept: "application/json" };
  if (apiKey) url.searchParams.set("apikey", apiKey);
  else headers.authorization = `Bearer ${bearer}`;
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    return { status: 0, rows: null, error: e?.name === "TimeoutError" ? "timeout" : "network error" };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const d = body && typeof body === "object" && "d" in body ? body.d : null;
  return { status: res.status, ok: res.ok, d, rows: Array.isArray(d) ? d.length : null };
}

const auth = apiKey ? "api key" : "oauth bearer";
const sites = await call("GetUserSites");
console.log(`GetUserSites: HTTP ${sites.status}, sites: ${sites.rows ?? "n/a"} (auth: ${auth})`);
if (!sites.ok || !sites.rows) {
  console.error("FAIL: GetUserSites did not return any sites.");
  process.exit(1);
}

const first = sites.d[0]?.Url;
if (!first) {
  console.error("FAIL: first site has no Url field.");
  process.exit(1);
}
const stats = await call("GetQueryStats", { siteUrl: first });
console.log(`GetQueryStats (first site): HTTP ${stats.status}, rows: ${stats.rows ?? "n/a"}`);
if (!stats.ok || stats.rows === null) {
  console.error("FAIL: GetQueryStats did not return a list.");
  process.exit(1);
}
console.log(stats.rows > 0 ? "PASS: live Bing read succeeded with rows." : "PASS (call works) but the first site has 0 query rows; try a site with traffic.");
