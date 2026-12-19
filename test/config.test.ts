import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { bootFields } from "../src/server.js";
import { captureLogs, listen, makeApp, passConsent, TEST_KEY, testConfig } from "./helpers.js";

const ENV = { TOKEN_ENCRYPTION_KEY: TEST_KEY, PUBLIC_BASE_URL: "https://mcp.example.com/" };

describe("startup configuration", () => {
  it("PUBLIC_BASE_URL is fatal when unset or blank, and the error names it", () => {
    expect(() => loadConfig({ TOKEN_ENCRYPTION_KEY: TEST_KEY } as NodeJS.ProcessEnv)).toThrow(/PUBLIC_BASE_URL is required/);
    expect(() => loadConfig({ TOKEN_ENCRYPTION_KEY: TEST_KEY, PUBLIC_BASE_URL: "  " } as NodeJS.ProcessEnv)).toThrow(/PUBLIC_BASE_URL is required/);
    expect(loadConfig(ENV as NodeJS.ProcessEnv).baseUrl).toBe("https://mcp.example.com");
  });

  it("TOKEN_ENCRYPTION_KEY is fatal when unset, and the error names it", () => {
    expect(() => loadConfig({ PUBLIC_BASE_URL: "https://mcp.example.com" } as NodeJS.ProcessEnv)).toThrow(/TOKEN_ENCRYPTION_KEY is required/);
  });

  it("commit comes from RAILWAY_GIT_COMMIT_SHA, and is 'unknown' when absent", () => {
    expect(loadConfig({ ...ENV, RAILWAY_GIT_COMMIT_SHA: "a9cb99bdeadbeef" } as NodeJS.ProcessEnv).commit).toBe("a9cb99bdeadbeef");
    expect(loadConfig(ENV as NodeJS.ProcessEnv).commit).toBe("unknown");
    expect(bootFields(testConfig({}, { RAILWAY_GIT_COMMIT_SHA: "a9cb99bdeadbeef" })).commit).toBe("a9cb99bdeadbeef");
  });
});

describe("boot line carries the computed redirect URIs", () => {
  it("prints exactly PUBLIC_BASE_URL plus each callback path, and they match what the OAuth flow sends", async () => {
    const cfg = loadConfig({ ...ENV, PUBLIC_BASE_URL: "https://gsc-mcp-production-3c191a3a.up.railway.app/" } as NodeJS.ProcessEnv);
    const f = bootFields(cfg);
    expect(f.google_redirect_uri).toBe("https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/google/callback");
    expect(f.bing_redirect_uri).toBe("https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/bing/callback");

    // The logged value is the one actually sent to Google, so the log is a faithful diagnostic.
    captureLogs();
    const t = await makeApp();
    const srv = await listen(t.app);
    try {
      const reg = (await (await fetch(srv.base + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "t", redirect_uris: ["http://localhost:6274/cb"] }) })).json()) as any;
      const qs = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://localhost:6274/cb", code_challenge: "x".repeat(43), state: "s" });
      const { res: go } = await passConsent(srv.base, qs);
      expect(new URL(go.headers.get("location")!).searchParams.get("redirect_uri")).toBe(bootFields(t.cfg).google_redirect_uri);
    } finally {
      await srv.close();
    }
  });
});

describe("commit is reported by /livez and /health", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("both endpoints carry the running commit", async () => {
    captureLogs();
    const t = await makeApp({ commit: "a9cb99bdeadbeef" });
    const srv = await listen(t.app);
    close = srv.close;
    const live = (await (await fetch(srv.base + "/livez")).json()) as any;
    expect(live.commit).toBe("a9cb99bdeadbeef");
    const health = (await (await fetch(srv.base + "/health")).json()) as any;
    expect(health.commit).toBe("a9cb99bdeadbeef");
  });
});
