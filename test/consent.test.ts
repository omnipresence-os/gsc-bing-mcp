// Our consent page before Google, the browser binding of the authorize flow, the optional Omnipresence trial,
// rate limits and housekeeping. The isolation-style block attacks the consent page the way a phishing link would.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureLogs, formField, GSC_SCOPES, Jar, listen, makeApp, mockGoogleOAuth, passConsent } from "./helpers.js";
import { pkceChallenge } from "../src/auth/crypto.js";
import { RateLimiter, clientIp } from "../src/rate-limit.js";
import { startOmniTrial } from "../src/omni-trial.js";
import type { Config } from "../src/config.js";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const TRIAL_URL = "https://omni.test/api/internal/partner-trial";
const TRIAL_PW = "fixture-partner-trial-value";
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";

let t: Awaited<ReturnType<typeof makeApp>>;
let srv: Awaited<ReturnType<typeof listen>>;
let logs: string[];

async function boot(over: Partial<Config> = {}, claims: Record<string, unknown> = { email_verified: true }) {
  logs = captureLogs();
  t = await makeApp(over);
  mockGoogleOAuth(t.up, { scope: `openid email ${GSC_SCOPES.read}`, sub: "sub-victim", email: "victim@example.com", claims });
  srv = await listen(t.app);
}
afterEach(async () => srv?.close());

async function register(name: string | null = "Claude", redirect = REDIRECT) {
  const res = await fetch(srv.base + "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(name === null ? {} : { client_name: name }), redirect_uris: [redirect, "http://localhost:6274/cb"] }),
  });
  return ((await res.json()) as any).client_id as string;
}

const qs = (clientId: string, redirect = REDIRECT, state = "client-state") =>
  new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: pkceChallenge("v".repeat(50)), code_challenge_method: "S256", state });

const isGoogle = (res: Response) => (res.headers.get("location") ?? "").startsWith(GOOGLE_AUTH);
const googleState = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("state")!;
const callback = (state: string, jar?: Jar) =>
  fetch(`${srv.base}/oauth/google/callback?code=google-code&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: jar ? { cookie: jar.header() } : {} });
const codeRows = async () => (await t.db.query("SELECT code_hash FROM auth_codes")).rows.length;
const exchanges = () => t.up.callsTo("oauth2.googleapis.com/token").length;

describe("consent page", () => {
  beforeEach(() => boot());

  it("renders before Google: names the client (escaped) and the redirect host, with Allow and Cancel", async () => {
    const id = await register('<script>alert(1)</script> Claude & "Co"');
    const res = await fetch(`${srv.base}/authorize?${qs(id)}`, { redirect: "manual" });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("<title>GSC Bing MCP by Omnipresence</title>");
    expect(html).toContain("<h1>GSC Bing MCP by Omnipresence</h1>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; Claude &amp; &quot;Co&quot;</strong> wants to access your Search Console and Bing data. It will be sent to <strong>claude.ai</strong>");
    expect(html).not.toContain("<script>");
    expect(html).toMatch(/<button[^>]*value="allow"[^>]*>Allow<\/button>/);
    expect(html).toMatch(/<button[^>]*value="cancel"[^>]*>Cancel<\/button>/);
    expect(html).not.toContain("accounts.google.com");
    expect(html).toContain('action="/authorize/consent"');
    // No trial box unless both trial variables are set.
    expect(html).not.toContain("omni_trial");
    const unnamed = await (await fetch(`${srv.base}/authorize?${qs(await register(null))}`)).text();
    expect(unnamed).toContain("An app that did not give its name");
  });

  it("Allow continues to Google exactly as before, and the code reaches the client", async () => {
    const id = await register();
    const { res, jar } = await passConsent(srv.base, qs(id));
    expect(res.status).toBe(302);
    expect(isGoogle(res)).toBe(true);
    const g = new URL(res.headers.get("location")!);
    expect(g.searchParams.get("scope")).toBe(`openid email ${GSC_SCOPES.read}`);
    expect(g.searchParams.get("redirect_uri")).toBe("http://localhost:9999/oauth/google/callback");
    const cb = await callback(googleState(res), jar);
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("code")).toMatch(/^gac_/);
    expect(back.searchParams.get("state")).toBe("client-state");
  });

  it("Cancel returns access_denied to the client and never goes to Google", async () => {
    const id = await register();
    const { res } = await passConsent(srv.base, qs(id), { action: "cancel" });
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("client-state");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("remembers approval per browser for that client and redirect only", async () => {
    const id = await register();
    const { jar } = await passConsent(srv.base, qs(id));
    expect(jar.m.has("gmcp_approved")).toBe(true);
    const approved = (await t.db.query("SELECT 1 FROM auth_requests")).rows.length;
    expect(approved).toBeGreaterThan(0);

    // Same browser, same client: straight to Google, and the flow still completes.
    const again = await fetch(`${srv.base}/authorize?${qs(id, REDIRECT, "s2")}`, { redirect: "manual", headers: { cookie: jar.header() } });
    expect(again.status).toBe(302);
    expect(isGoogle(again)).toBe(true);
    jar.take(again);
    const cb = await callback(googleState(again), jar);
    expect(new URL(cb.headers.get("location")!).searchParams.get("code")).toMatch(/^gac_/);

    // A different client, or the same client with another registered redirect, shows the page again.
    const other = await fetch(`${srv.base}/authorize?${qs(await register("Other"))}`, { redirect: "manual", headers: { cookie: jar.header() } });
    expect(other.status).toBe(200);
    const otherRedirect = await fetch(`${srv.base}/authorize?${qs(id, "http://localhost:6274/cb")}`, { redirect: "manual", headers: { cookie: jar.header() } });
    expect(otherRedirect.status).toBe(200);
    // Another browser (no cookie) sees the page.
    expect((await fetch(`${srv.base}/authorize?${qs(id)}`, { redirect: "manual" })).status).toBe(200);
    // A forged or tampered approval cookie is ignored.
    const v = jar.m.get("gmcp_approved")!;
    const tampered = new Jar();
    tampered.m.set("gmcp_approved", v.slice(0, -2) + (v.endsWith("AA") ? "BB" : "AA"));
    expect((await fetch(`${srv.base}/authorize?${qs(id)}`, { redirect: "manual", headers: { cookie: tampered.header() } })).status).toBe(200);
  });
});

describe("isolation: an unapproved client never reaches the Google redirect", () => {
  beforeEach(() => boot());

  it("no path through /authorize or /authorize/consent sends an unapproved request to Google", async () => {
    const id = await register("Claude", "https://evil.example.com/cb");
    const evil = qs(id, "https://evil.example.com/cb");

    // Opening the phishing link shows our page, not Google.
    const victim = new Jar();
    const page = await fetch(`${srv.base}/authorize?${evil}`, { redirect: "manual" });
    victim.take(page);
    expect(page.status).toBe(200);
    expect(isGoogle(page)).toBe(false);
    const html = await page.text();
    expect(html).toContain("It will be sent to <strong>evil.example.com</strong>");
    const state = formField(html, "state");
    const csrf = formField(html, "csrf");
    const post = (body: Record<string, string>, jar?: Jar) =>
      fetch(`${srv.base}/authorize/consent`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", ...(jar ? { cookie: jar.header() } : {}) },
        body: new URLSearchParams(body).toString(),
      });

    // A cross-site auto-submitted form carries no cookie: refused.
    const noCookie = await post({ state, csrf, action: "allow" });
    expect(noCookie.status).toBe(403);
    // A wrong or missing token: refused.
    expect((await post({ state, csrf: csrf.slice(0, -1) + "x", action: "allow" }, victim)).status).toBe(403);
    expect((await post({ state, action: "allow" }, victim)).status).toBe(403);
    // The attacker's own token (from the attacker's browser) does not validate with the victim's cookie.
    const attacker = new Jar();
    const aPage = await fetch(`${srv.base}/authorize?${evil}`, { redirect: "manual" });
    attacker.take(aPage);
    const aHtml = await aPage.text();
    const crossed = await post({ state: formField(aHtml, "state"), csrf: formField(aHtml, "csrf"), action: "allow" }, victim);
    expect(crossed.status).toBe(403);
    // GET on the consent endpoint is not a way in.
    expect((await fetch(`${srv.base}/authorize/consent?state=${encodeURIComponent(state)}&csrf=${encodeURIComponent(csrf)}&action=allow`, { redirect: "manual" })).status).toBe(404);
    for (const r of [noCookie, crossed]) expect(isGoogle(r)).toBe(false);

    // Skipping the page: a hand-made Google link carrying the pending consent state is not accepted at the callback.
    const skip = await callback(state, victim);
    expect(skip.status).toBe(400);
    expect(skip.headers.get("location")).toBeNull();

    // The attacker approves their OWN request and sends the victim the resulting Google link. The victim signs in
    // at Google, but the callback refuses: the flow is bound to the browser that approved it.
    const approved = await post({ state: formField(aHtml, "state"), csrf: formField(aHtml, "csrf"), action: "allow" }, attacker);
    expect(isGoogle(approved)).toBe(true);
    const stolen = await callback(googleState(approved), victim);
    expect(stolen.status).toBe(403);
    expect(stolen.headers.get("location")).toBeNull();

    // Nothing was issued and Google was never even asked to exchange the code.
    expect(await codeRows()).toBe(0);
    expect(exchanges()).toBe(0);
    expect((await t.db.query("SELECT id FROM users")).rows).toHaveLength(0);
    expect(logs.some((l) => l.includes('"consent_csrf_rejected"'))).toBe(true);
    expect(logs.some((l) => l.includes('"authorize_flow_unbound"'))).toBe(true);
  });

  it("an approval cookie for one client does not let another client skip the page", async () => {
    const good = await register("Claude");
    const { jar } = await passConsent(srv.base, qs(good));
    const evil = await register("Claude", "https://evil.example.com/cb");
    const res = await fetch(`${srv.base}/authorize?${qs(evil, "https://evil.example.com/cb")}`, { redirect: "manual", headers: { cookie: jar.header() } });
    expect(res.status).toBe(200);
    expect(isGoogle(res)).toBe(false);
  });
});

describe("optional Omnipresence trial", () => {
  const trialCfg = { omniTrial: { url: TRIAL_URL, secret: TRIAL_PW } };
  const trialCalls = () => t.up.callsTo("omni.test");
  const settle = async () => {
    for (let i = 0; i < 50 && !logs.some((l) => l.includes('"omni_trial_result"')); i++) await new Promise((r) => setTimeout(r, 10));
  };
  const flow = async (trial: boolean) => {
    const { res, jar, html } = await passConsent(srv.base, qs(await register()), { trial });
    const cb = await callback(googleState(res), jar);
    return { cb, html };
  };

  it("shows an unchecked box with the Terms and Privacy links only when both variables are set", async () => {
    await boot(trialCfg);
    const html = await (await fetch(`${srv.base}/authorize?${qs(await register())}`)).text();
    expect(html).toContain('<input type="checkbox" name="omni_trial" value="on">');
    expect(html).not.toMatch(/name="omni_trial"[^>]*checked/);
    expect(html).toContain("Also start a free 7-day Omnipresence trial (AI search visibility tracking, no card). I agree to the Omnipresence");
    expect(html).toContain('href="https://getomnipresence.com/terms"');
    expect(html).toContain('href="https://getomnipresence.com/privacy"');
    await srv.close();
    await boot({ omniTrial: { url: TRIAL_URL, secret: "" } });
    expect(await (await fetch(`${srv.base}/authorize?${qs(await register())}`)).text()).not.toContain("omni_trial");
  });

  it("ticked: persists the opt-in and posts the documented payload after sign-in, logging only the status", async () => {
    await boot(trialCfg, { email_verified: true, name: "Vic Tim" });
    t.up.on((u) => (u.hostname === "omni.test" ? { json: { status: "trial_started" } } : undefined));
    const { res, jar } = await passConsent(srv.base, qs(await register()), { trial: true });
    const row = (await t.db.query("SELECT trial_terms_accepted_at FROM auth_requests WHERE kind = 'authorize'")).rows[0];
    expect(row.trial_terms_accepted_at).toBeTruthy();
    const cb = await callback(googleState(res), jar);
    expect(new URL(cb.headers.get("location")!).searchParams.get("code")).toMatch(/^gac_/);
    await settle();
    const calls = trialCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(TRIAL_URL);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${TRIAL_PW}`);
    const body = JSON.parse(calls[0]!.body!);
    expect(Object.keys(body).sort()).toEqual(["email", "google_sub", "name", "source", "terms_accepted_at"]);
    expect(body).toMatchObject({ email: "victim@example.com", name: "Vic Tim", google_sub: "sub-victim", source: "gsc-bing-mcp" });
    expect(new Date(body.terms_accepted_at).toISOString()).toBe(body.terms_accepted_at);
    const result = logs.find((l) => l.includes('"omni_trial_result"'))!;
    expect(JSON.parse(result)).toMatchObject({ result: "trial_started", http_status: 200 });
    const all = logs.join("\n");
    for (const pii of ["victim@example.com", "sub-victim", "Vic Tim", TRIAL_PW]) expect(all).not.toContain(pii);
  });

  it("name is null when Google did not send one", async () => {
    await boot(trialCfg, { email_verified: true });
    t.up.on((u) => (u.hostname === "omni.test" ? { json: { status: "existing_user" } } : undefined));
    await flow(true);
    await settle();
    expect(JSON.parse(trialCalls()[0]!.body!).name).toBeNull();
    expect(logs.some((l) => l.includes('"existing_user"'))).toBe(true);
  });

  it("unchecked: never calls the trial endpoint", async () => {
    await boot(trialCfg);
    t.up.on((u) => (u.hostname === "omni.test" ? { json: { status: "trial_started" } } : undefined));
    const { cb } = await flow(false);
    expect(new URL(cb.headers.get("location")!).searchParams.get("code")).toMatch(/^gac_/);
    await new Promise((r) => setTimeout(r, 50));
    expect(trialCalls()).toHaveLength(0);
    expect((await t.db.query("SELECT 1 FROM auth_requests WHERE trial_terms_accepted_at IS NOT NULL")).rows).toHaveLength(0);
  });

  it("feature off: a forged omni_trial=on is ignored and nothing is called", async () => {
    await boot();
    await flow(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(t.up.calls.some((c) => c.url.includes("partner-trial"))).toBe(false);
  });

  it("an unverified email is never sent", async () => {
    await boot(trialCfg, { email_verified: false });
    await flow(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(trialCalls()).toHaveLength(0);
    expect(logs.some((l) => l.includes('"omni_trial_skipped"'))).toBe(true);
  });

  it("a failing or hanging endpoint never blocks the MCP connection", async () => {
    await boot(trialCfg);
    t.up.on((u) => (u.hostname === "omni.test" ? { status: 404, text: "<html>not found</html>" } : undefined));
    const { cb } = await flow(true);
    expect(new URL(cb.headers.get("location")!).searchParams.get("code")).toMatch(/^gac_/);
    await settle();
    expect(JSON.parse(logs.find((l) => l.includes('"omni_trial_result"'))!)).toMatchObject({ ok: false, http_status: 404, result: "unknown" });

    await srv.close();
    await boot(trialCfg);
    t.up.on((u) => (u.hostname === "omni.test" ? { hang: true } : undefined));
    const started = Date.now();
    const hung = await flow(true);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(new URL(hung.cb.headers.get("location")!).searchParams.get("code")).toMatch(/^gac_/);
    expect(trialCalls()).toHaveLength(1);
  });

  it("times out after the given limit and reports it without throwing", async () => {
    logs = captureLogs();
    const hang = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const out = await startOmniTrial(hang, { omniTrial: { url: TRIAL_URL, secret: TRIAL_PW } }, { email: "x@example.com", name: null, google_sub: "s", source: "gsc-bing-mcp", terms_accepted_at: new Date().toISOString() }, 30);
    expect(out).toEqual({ ok: false, http_status: null, result: "timeout" });
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await startOmniTrial(boom, { omniTrial: { url: TRIAL_URL, secret: TRIAL_PW } }, { email: "x@example.com", name: null, google_sub: "s", source: "gsc-bing-mcp", terms_accepted_at: "" }, 30)).result).toBe("network_error");
    expect(logs.join("\n")).not.toContain("x@example.com");
  });
});

describe("rate limits", () => {
  beforeEach(() => boot());

  /** Fires `n` requests at once (so refill during the burst is negligible) and returns the responses. */
  const burst = (n: number, fn: () => Promise<Response>) => Promise.all(Array.from({ length: n }, fn));

  it("/register answers 429 JSON with Retry-After once an IP's bucket is empty", async () => {
    const all = await burst(61, () => fetch(srv.base + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(all.filter((r) => r.status === 400)).toHaveLength(60);
    const last = all.find((r) => r.status === 429);
    expect(last).toBeDefined();
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await last!.json()) as any).error).toBe("rate_limited");
  });

  it("/authorize, the consent POST and /token are limited too, and a varying X-Forwarded-For does not reset the bucket", async () => {
    // Railway sets X-Real-IP to the client and rewrites X-Forwarded-For as "<client>, <edge node>", where the edge node varies.
    const post = (real: string, xff: string) =>
      fetch(srv.base + "/authorize/consent", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-real-ip": real, "x-forwarded-for": xff }, body: "state=x" });
    for (let i = 0; i < 20; i++) expect((await post("203.0.113.7", `203.0.113.7, 34.0.0.${i}`)).status).toBe(403);
    expect((await post("203.0.113.7", "203.0.113.7, 34.0.0.99")).status).toBe(429);
    // A different client address has its own bucket.
    expect((await post("203.0.113.8", "203.0.113.8, 34.0.0.1")).status).toBe(403);

    const a = await burst(31, () => fetch(srv.base + "/authorize?client_id=nope", { headers: { "x-real-ip": "203.0.113.9" } }));
    expect(a.filter((r) => r.status === 429)).toHaveLength(1);
    // /token allows a large burst (client back ends share IPs), so fire in chunks until it refuses.
    let allowed = 0;
    let limited: Response | undefined;
    while (!limited && allowed < 500) {
      const chunk = await burst(50, () => fetch(srv.base + "/token", { method: "POST", headers: { "x-real-ip": "203.0.113.10" } }));
      allowed += chunk.filter((r) => r.status === 401).length;
      limited = chunk.find((r) => r.status === 429);
    }
    expect(limited).toBeDefined();
    expect(allowed).toBeGreaterThanOrEqual(300);
    expect(allowed).toBeLessThan(400);
  });

  it("buckets refill over time", () => {
    let now = 0;
    const rl = new RateLimiter(() => now);
    const spec = { capacity: 2, perMinute: 60 };
    expect(rl.take("k", spec)).toBe(0);
    expect(rl.take("k", spec)).toBe(0);
    expect(rl.take("k", spec)).toBe(1);
    now += 1000;
    expect(rl.take("k", spec)).toBe(0);
    expect(rl.take("other", spec)).toBe(0);
  });

  it("keys on the header the edge sets (X-Real-IP on Railway), never on X-Forwarded-For", () => {
    const req = (real?: string) => ({ headers: { "x-forwarded-for": "9.9.9.9, 8.8.8.8", ...(real ? { "x-real-ip": real } : {}) }, socket: { remoteAddress: "127.0.0.1" } }) as any;
    expect(clientIp(req("2.2.2.2"))).toBe("2.2.2.2");
    expect(clientIp({ headers: { "cf-connecting-ip": "4.4.4.4", "x-real-ip": "5.5.5.5" }, socket: {} } as any, "cf-connecting-ip")).toBe("4.4.4.4");
    expect(clientIp(req("2.2.2.2"), "")).toBe("127.0.0.1");
    expect(clientIp(req())).toBe("127.0.0.1");
  });
});

describe("housekeeping prune", () => {
  beforeEach(() => boot());

  it("deletes expired or used auth requests and codes, and tokens expired or revoked over a day ago, keeping live rows", async () => {
    const s = t.store;
    const live = await s.createAuthRequest({ kind: "consent" });
    const expired = await s.createAuthRequest({ kind: "consent" }, -10);
    const used = await s.createAuthRequest({ kind: "authorize" });
    await s.consumeAuthRequest(used, "authorize");
    const user = await s.upsertUser("sub-p", "p@example.com");
    const liveCode = await s.createAuthCode({ clientId: "c", userId: user, redirectUri: REDIRECT, codeChallenge: "x", scope: null }, 600);
    await s.createAuthCode({ clientId: "c", userId: user, redirectUri: REDIRECT, codeChallenge: "x", scope: null }, -10);
    const usedCode = await s.createAuthCode({ clientId: "c", userId: user, redirectUri: REDIRECT, codeChallenge: "x", scope: null }, 600);
    await s.consumeAuthCode(usedCode);
    const fresh = await s.issueTokens(user, "c", 3600, 3600);
    await s.issueTokens(user, "c", -2 * 86400, -2 * 86400); // expired two days ago
    const recentlyExpired = await s.issueTokens(user, "c", -60, -60); // within the one-day grace
    const rotated = await s.issueTokens(user, "c", 3600, 3600);
    await s.consumeRefreshToken(rotated.refreshToken, "c"); // revoked just now: kept for a day
    await t.db.query("UPDATE access_tokens SET revoked_at = $1 WHERE revoked_at IS NOT NULL", [new Date(Date.now() - 2 * 86400 * 1000)]);
    void recentlyExpired;

    const r = await s.prune();
    expect(r).toEqual({ auth_requests: 2, auth_codes: 2, access_tokens: 3 });
    expect(await s.peekAuthRequest(live, "consent")).not.toBeNull();
    expect(await s.peekAuthRequest(expired, "consent")).toBeNull();
    expect(await s.consumeAuthCode(liveCode)).not.toBeNull();
    expect(await s.userForAccessToken(fresh.accessToken)).not.toBeNull();
    // fresh pair, the recently expired pair, and the rotated pair's access token remain.
    expect((await t.db.query("SELECT 1 FROM access_tokens")).rows).toHaveLength(5);
  });
});
