import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_TOOLS, activeTools } from "../src/tools/registry.js";
import { injectTables } from "../src/tools/docs.js";

const methods = JSON.parse(fs.readFileSync("api-methods.json", "utf8")) as {
  searchconsole: string[];
  indexing: string[];
  bing: string[];
  retired: Record<string, string>;
};
const all = [...methods.searchconsole, ...methods.indexing, ...methods.bing];

describe("API coverage", () => {
  it("maps every API method to exactly one tool, unless it is retired", () => {
    const covered = new Map<string, string[]>();
    for (const t of ALL_TOOLS) for (const m of t.apiMethods ?? []) covered.set(m, [...(covered.get(m) ?? []), t.name]);
    const missing = all.filter((m) => !covered.has(m) && !methods.retired[m]);
    expect(missing).toEqual([]);
    const dupes = [...covered.entries()].filter(([, tools]) => tools.length > 1);
    expect(dupes).toEqual([]);
    const retiredButBuilt = Object.keys(methods.retired).filter((m) => covered.has(m));
    expect(retiredButBuilt).toEqual([]);
  });

  it("only references methods that exist in api-methods.json", () => {
    const known = new Set(all);
    const unknown = ALL_TOOLS.flatMap((t) => (t.apiMethods ?? []).filter((m) => !known.has(m)).map((m) => `${t.name} -> ${m}`));
    expect(unknown).toEqual([]);
  });

  it("covers all 62 Bing methods (59 tools plus 3 obsolete)", () => {
    expect(methods.bing).toHaveLength(62);
    expect(ALL_TOOLS.filter((t) => t.group === "bing" && t.apiMethods?.length)).toHaveLength(59);
  });

  it("uses unique, consistent tool names", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^(gsc|bing|search|account|omnipresence)_[a-z0-9_]+$/);
  });

  it("gates destructive tools behind the flag", () => {
    const off = activeTools(false).map((t) => t.name);
    const on = activeTools(true, true).map((t) => t.name);
    const destructive = ALL_TOOLS.filter((t) => t.access === "destructive" && !t.ungated).map((t) => t.name);
    expect(destructive.length).toBeGreaterThan(10);
    for (const d of destructive) {
      expect(off).not.toContain(d);
      expect(on).toContain(d);
    }
    expect(on.length).toBe(ALL_TOOLS.length);
  });

  it("keeps the Indexing API tools off unless ENABLE_INDEXING_API is on", () => {
    const indexing = ALL_TOOLS.filter((t) => t.group === "indexing").map((t) => t.name);
    expect(indexing.sort()).toEqual(["gsc_indexing_get_metadata", "gsc_indexing_publish"]);
    for (const flags of [[false, false], [true, false]] as const) {
      const names = activeTools(...flags).map((t) => t.name);
      for (const n of indexing) expect(names).not.toContain(n);
    }
    for (const n of indexing) expect(activeTools(false, true).map((t) => t.name)).toContain(n);
  });
});

describe("README", () => {
  it("has tool tables generated from the registry (run npm run readme if this fails)", () => {
    const readme = fs.readFileSync("README.md", "utf8");
    expect(injectTables(readme)).toBe(readme);
    for (const t of ALL_TOOLS) expect(readme).toContain("`" + t.name + "`");
  });

  it("contains no em dashes in any doc or source file", () => {
    const EM = String.fromCharCode(0x2014);
    const files = ["README.md", "PRIVACY.md", "SECURITY.md", "DEPLOY.md", "DECISIONS.md", "TERMS.md", "SETUP-GOOGLE-BING.md", ...fs.readdirSync("src", { recursive: true }).map((f) => "src/" + String(f).replace(/\\/g, "/")).filter((f) => /\.(ts|sql)$/.test(f))];
    for (const f of files) expect(fs.readFileSync(f, "utf8").includes(EM), f).toBe(false);
  });
});
