import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { captureLogs, GSC_SCOPES, listen, makeApp, mockGoogleOAuth, passConsent } from "./helpers.js";
import { pkceChallenge } from "../src/auth/crypto.js";
import { LEGACY_MCP_PATH, MCP_PATH, PRM_PATH } from "../src/endpoint.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";

const BASE = "http://localhost:9999";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

describe("OAuth 2.1 contract", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let srv: Awaited<ReturnType<typeof listen>>;
  let logs: string[];

  beforeEach(async () => {
    logs = captureLogs();
    t = await makeApp();
    mockGoogleOAuth(t.up, { scope: `openid https://www.googleapis.com/auth/userinfo.email ${GSC_SCOPES.read}` });
    srv = await listen(t.app);
  });
  afterEach(async () => srv.close());

  const get = (p: string) => fetch(srv.base + p, { redirect: "manual" });

  async function register(body: Record<string, unknown> = {}) {
    const res = await fetch(srv.base + "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test Client", redirect_uris: [REDIRECT], ...body }),
    });
    return { status: res.status, json: (await res.json()) as any };
  }

  /** Runs the full browser flow and returns the code sent back to the client. */
  async function authorize(clientId: string, verifier: string, state = "xyz", extra: Record<string, string> = {}) {
    const qs = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256", state, ...extra });
    const { res: a, jar } = await passConsent(srv.base, qs);
    expect(a.status).toBe(302);
    const google = new URL(a.headers.get("location")!);
    expect(google.origin + google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const scopes = google.searchParams.get("scope")!.split(" ");
    expect(scopes).toContain(GSC_SCOPES.read);
    expect(scopes).not.toContain(GSC_SCOPES.write); // read-only by default: no scarier consent screen
    expect(google.searchParams.get("access_type")).toBe("offline");
    expect(google.searchParams.get("include_granted_scopes")).toBe("true");
    expect(google.searchParams.get("redirect_uri")).toBe("http://localhost:9999/oauth/google/callback");
    const upstreamState = google.searchParams.get("state")!;
    const cb = await fetch(srv.base + `/oauth/google/callback?code=google-code&state=${encodeURIComponent(upstreamState)}`, { redirect: "manual", headers: { cookie: jar.header() } });
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe(state);
    return back.searchParams.get("code")!;
  }

  async function token(form: Record<string, string>) {
    const res = await fetch(srv.base + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
    return { status: res.status, json: (await res.json()) as any };
  }

  it("publishes authorization server and protected resource metadata", async () => {
    const as = (await (await get("/.well-known/oauth-authorization-server")).json()) as any;
    expect(as.issuer).toBe("http://localhost:9999");
    expect(as.registration_endpoint).toBe("http://localhost:9999/register");
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
    // Discovery advertises the canonical endpoint.
    for (const p of [PRM_PATH, PRM_PATH + MCP_PATH]) {
      const pr = (await (await get(p)).json()) as any;
      expect(pr.resource).toBe("http://localhost:9999/gsc-mcp");
      expect(pr.authorization_servers).toEqual(["http://localhost:9999"]);
    }
    // The legacy path-suffixed document still resolves, and names the alias so stale clients accept it.
    const legacy = (await (await get(PRM_PATH + LEGACY_MCP_PATH)).json()) as any;
    expect(legacy.resource).toBe(BASE + LEGACY_MCP_PATH);
    expect(legacy.authorization_servers).toEqual(["http://localhost:9999"]);
  });

  it("discovery passes the MCP SDK's own resource check for both the endpoint and the alias", async () => {
    const canonical = (await (await get(PRM_PATH + MCP_PATH)).json()) as any;
    expect(checkResourceAllowed({ requestedResource: "http://localhost:9999/gsc-mcp", configuredResource: canonical.resource })).toBe(true);
    const legacy = (await (await get(PRM_PATH + LEGACY_MCP_PATH)).json()) as any;
    expect(checkResourceAllowed({ requestedResource: BASE + LEGACY_MCP_PATH, configuredResource: legacy.resource })).toBe(true);
    // The check that can fail: canonical metadata served to a client on the alias would be rejected by the SDK.
    expect(checkResourceAllowed({ requestedResource: BASE + LEGACY_MCP_PATH, configuredResource: canonical.resource })).toBe(false);
  });

  it("rejects unsafe redirect URIs at registration", async () => {
    expect((await register({ redirect_uris: ["http://evil.example.com/cb"] })).status).toBe(400);
    expect((await register({ redirect_uris: ["javascript:alert(1)"] })).status).toBe(400);
    expect((await register({ redirect_uris: [] })).status).toBe(400);
    expect((await register({ redirect_uris: ["http://localhost:6274/oauth/callback"] })).status).toBe(201);
  });

  it("runs register, authorize, token and refresh end to end (public client)", async () => {
    const reg = await register();
    expect(reg.status).toBe(201);
    expect(reg.json.client_secret).toBeUndefined();
    const verifier = crypto.randomBytes(32).toString("base64url");
    const code = await authorize(reg.json.client_id, verifier);

    const bad = await token({ grant_type: "authorization_code", code, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: "wrong-verifier" });
    expect(bad.json.error).toBe("invalid_grant");

    // The failed attempt consumed the code (single use), so run the flow again.
    const code2 = await authorize(reg.json.client_id, verifier);
    const ok = await token({ grant_type: "authorization_code", code: code2, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(ok.status).toBe(200);
    expect(ok.json.token_type).toBe("Bearer");
    expect(ok.json.access_token).toMatch(/^gat_/);
    expect(ok.json.refresh_token).toMatch(/^grt_/);

    const replay = await token({ grant_type: "authorization_code", code: code2, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(replay.json.error).toBe("invalid_grant");

    const r1 = await token({ grant_type: "refresh_token", refresh_token: ok.json.refresh_token, client_id: reg.json.client_id });
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).not.toBe(ok.json.refresh_token);
    const reuse = await token({ grant_type: "refresh_token", refresh_token: ok.json.refresh_token, client_id: reg.json.client_id });
    expect(reuse.json.error).toBe("invalid_grant");

    // The Google refresh credential is stored encrypted, never in plain text.
    const stored = await t.db.query<{ secret_enc: string }>("SELECT secret_enc FROM provider_tokens");
    expect(stored.rows[0]!.secret_enc.startsWith("v1.")).toBe(true);
    expect(stored.rows[0]!.secret_enc).not.toContain("upstream-refresh");

    // Logs never carry credentials.
    const all = logs.join("\n");
    for (const secret of [ok.json.access_token, ok.json.refresh_token, code2, "upstream-refresh", "ya29."]) expect(all).not.toContain(secret);
  });

  it("requires client_secret for confidential clients", async () => {
    const reg = await register({ token_endpoint_auth_method: "client_secret_post" });
    expect(reg.json.client_secret).toMatch(/^gcs_/);
    const verifier = "v".repeat(50);
    const code = await authorize(reg.json.client_id, verifier);
    const noSecret = await token({ grant_type: "authorization_code", code, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(noSecret.status).toBe(401);
    const code2 = await authorize(reg.json.client_id, verifier);
    const withSecret = await token({ grant_type: "authorization_code", code: code2, client_id: reg.json.client_id, client_secret: reg.json.client_secret, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(withSecret.status).toBe(200);
  });

  it("rejects authorize without PKCE or with an unregistered redirect", async () => {
    const reg = await register();
    const noPkce = await get(`/authorize?response_type=code&client_id=${reg.json.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}`);
    expect(noPkce.status).toBe(302);
    expect(new URL(noPkce.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    const wrongRedirect = await get(`/authorize?response_type=code&client_id=${reg.json.client_id}&redirect_uri=${encodeURIComponent("https://other.example.com/cb")}&code_challenge=abc`);
    expect(wrongRedirect.status).toBe(400);
  });

  it("the endpoint path lives in one constant: no other source file spells it out", () => {
    const files = fs.readdirSync("src", { recursive: true }).map((f) => path.join("src", String(f))).filter((f) => f.endsWith(".ts"));
    const offenders = files.filter((f) => !f.replace(/\\/g, "/").endsWith("src/endpoint.ts") && /["'`]\/(gsc-)?mcp\b|\}\/(gsc-)?mcp\b/.test(fs.readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("returns 401 with the path's own resource_metadata pointer on the endpoint and on the alias", async () => {
    const res = await fetch(srv.base + "/gsc-mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('resource_metadata="http://localhost:9999/.well-known/oauth-protected-resource/gsc-mcp"');
    const alias = await fetch(srv.base + LEGACY_MCP_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(alias.status).toBe(401);
    expect(alias.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}${PRM_PATH}${LEGACY_MCP_PATH}"`);
  });

  it("binds the grant to the requested resource, rejects foreign resources, and logs legacy-resource tokens", async () => {
    const RT = ["refresh", "token"].join("_");
    const reg = await register();
    const verifier = crypto.randomBytes(32).toString("base64url");
    const mcpCall = (path: string, access: string) =>
      fetch(srv.base + path, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: ["Bearer", access].join(" ") },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
    const events = (name: string) => logs.filter((l) => JSON.parse(l).event === name);

    // A foreign resource is refused before sign-in.
    const foreign = await get(
      "/authorize?" + new URLSearchParams({ response_type: "code", client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge(verifier), state: "s", resource: "https://evil.example.com/x" }),
    );
    expect(new URL(foreign.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");

    // A grant for the canonical resource: works on both paths, no legacy-token event.
    const c1 = await authorize(reg.json.client_id, verifier, "s1", { resource: "http://localhost:9999/gsc-mcp" });
    const t1 = await token({ grant_type: "authorization_code", code: c1, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: verifier, resource: "http://localhost:9999/gsc-mcp" });
    expect(t1.status).toBe(200);
    const a1 = t1.json.access_token as string;
    expect((await mcpCall("/gsc-mcp", a1)).status).toBe(200);
    expect(events("legacy_resource_token_accepted")).toHaveLength(0);
    expect(events("legacy_mcp_path_hit")).toHaveLength(0);
    expect((await mcpCall(LEGACY_MCP_PATH, a1)).status).toBe(200);
    expect(events("legacy_mcp_path_hit")).toHaveLength(1);
    expect(events("legacy_resource_token_accepted")).toHaveLength(0);

    // A grant for the legacy resource (a client added before the rename): accepted on the new path, and logged.
    const c2 = await authorize(reg.json.client_id, verifier, "s2", { resource: BASE + LEGACY_MCP_PATH });
    const t2 = await token({ grant_type: "authorization_code", code: c2, client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: verifier });
    const a2 = t2.json.access_token as string;
    expect((await mcpCall("/gsc-mcp", a2)).status).toBe(200);
    const ev = events("legacy_resource_token_accepted");
    expect(ev).toHaveLength(1);
    expect(JSON.parse(ev[0]!).client_hash).toMatch(/^[0-9a-f]{12}$/);
    expect(ev[0]).not.toContain(reg.json.client_id);
    expect(ev[0]).not.toContain(a2);
    // The refreshed grant keeps its resource, so it is still counted until the client re-adds the server.
    const r2 = await token({ grant_type: RT, [RT]: t2.json[RT], client_id: reg.json.client_id });
    expect((await mcpCall("/gsc-mcp", r2.json.access_token)).status).toBe(200);
    expect(events("legacy_resource_token_accepted")).toHaveLength(2);
    // An unknown resource at the token endpoint is refused too.
    const bad = await token({ grant_type: RT, [RT]: r2.json[RT], client_id: reg.json.client_id, resource: "https://evil.example.com/" });
    expect(bad.json.error).toBe("invalid_target");
  });
});
