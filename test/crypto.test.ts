import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, pkceChallenge, verifyPkce } from "../src/auth/crypto.js";
import { parseKey } from "../src/config.js";
import { UserCache } from "../src/cache.js";
import { normalizeBing, toWcfDate } from "../src/apis/bing.js";
import { setLogSink, log } from "../src/log.js";

describe("AES-256-GCM", () => {
  const key = crypto.randomBytes(32);
  it("round-trips and uses a fresh IV each time", () => {
    const a = encrypt("secret-value", key);
    const b = encrypt("secret-value", key);
    expect(a).not.toBe(b);
    expect(decrypt(a, key)).toBe("secret-value");
  });
  it("rejects tampering and the wrong key", () => {
    const a = encrypt("secret-value", key);
    const parts = a.split(".");
    const ct = Buffer.from(parts[3]!, "base64url");
    ct[0]! ^= 1;
    parts[3] = ct.toString("base64url");
    expect(() => decrypt(parts.join("."), key)).toThrow();
    expect(() => decrypt(a, crypto.randomBytes(32))).toThrow();
  });
  it("accepts base64 or hex keys of exactly 32 bytes", () => {
    expect(parseKey(crypto.randomBytes(32).toString("base64")).length).toBe(32);
    expect(parseKey(crypto.randomBytes(32).toString("hex")).length).toBe(32);
    expect(() => parseKey(crypto.randomBytes(16).toString("base64"))).toThrow();
    expect(() => parseKey(undefined)).toThrow();
  });
});

describe("PKCE", () => {
  it("verifies S256 only", () => {
    const v = "a".repeat(64);
    expect(verifyPkce(v, pkceChallenge(v))).toBe(true);
    expect(verifyPkce(v, pkceChallenge(v), "plain")).toBe(false);
    expect(verifyPkce("b".repeat(64), pkceChallenge(v))).toBe(false);
  });
});

describe("UserCache", () => {
  it("isolates users and clears one user", async () => {
    const c = new UserCache(60_000);
    let n = 0;
    const k = UserCache.key("t", { b: 1, a: 2 });
    expect(UserCache.key("t", { a: 2, b: 1 })).toBe(k);
    await c.wrap("u1", k, async () => ++n);
    expect((await c.wrap("u1", k, async () => ++n)).cached).toBe(true);
    expect((await c.wrap("u2", k, async () => ++n)).value).toBe(2);
    c.clearUser("u1");
    expect((await c.wrap("u1", k, async () => ++n)).value).toBe(3);
  });
  it("expires entries after the TTL", async () => {
    const c = new UserCache(20);
    await c.wrap("u", "k", async () => 1);
    await new Promise((r) => setTimeout(r, 40));
    expect((await c.wrap("u", "k", async () => 2)).value).toBe(2);
  });
});

describe("Bing helpers", () => {
  it("normalizes WCF dates and strips __type", () => {
    expect(normalizeBing({ __type: "X", D: "/Date(0)/", list: ["/Date(86400000+0000)/"] })).toEqual({ D: "1970-01-01T00:00:00.000Z", list: ["1970-01-02T00:00:00.000Z"] });
    expect(toWcfDate("1970-01-02")).toBe("/Date(86400000)/");
  });
});

describe("structured logs", () => {
  it("redacts credential-named fields", () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    log("info", "x", { access_token: "abc", apiKey: "k", user: "u1" });
    const o = JSON.parse(lines[0]!);
    expect(o.access_token).toBe("[redacted]");
    expect(o.apiKey).toBe("[redacted]");
    expect(o.user).toBe("u1");
  });
});
