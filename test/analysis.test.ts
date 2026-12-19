import { describe, expect, it } from "vitest";
import { brandMatcher, brandSplit, cannibalization, comparePeriods, contentDecay, ctrCurve, ctrOutliers, genericCtr, newAndLost, strikingDistance, type Row } from "../src/analysis/math.js";
import { priorRange, resolveRange, totals } from "../src/tools/common.js";

const r = (o: Partial<Row> & { clicks: number; impressions: number; position: number }): Row => ({ ctr: o.impressions ? o.clicks / o.impressions : 0, ...o }) as Row;

describe("strikingDistance", () => {
  const rows = [
    r({ query: "a", page: "/a", clicks: 20, impressions: 1000, position: 7.2 }),
    r({ query: "b", page: "/b", clicks: 2, impressions: 500, position: 12 }),
    r({ query: "top", page: "/t", clicks: 300, impressions: 1000, position: 2.5 }),
    r({ query: "thin", page: "/d", clicks: 0, impressions: 30, position: 8 }),
    r({ query: "deep", page: "/e", clicks: 0, impressions: 900, position: 25 }),
  ];
  it("keeps positions 4 to 20 with enough impressions, ranked by upside at position 3", () => {
    const out = strikingDistance(rows, { curve: genericCtr });
    expect(out.map((x) => x.query)).toEqual(["a", "b"]);
    expect(out[0]!.potential_extra_clicks).toBe(80); // 1000 * 0.10 - 20
    expect(out[1]!.potential_extra_clicks).toBe(48); // 500 * 0.10 - 2
  });
  it("respects custom bounds", () => {
    expect(strikingDistance(rows, { minPosition: 11, curve: genericCtr }).map((x) => x.query)).toEqual(["b"]);
  });
});

describe("ctrCurve and ctrOutliers", () => {
  it("uses the site's own CTR where it has enough data and the generic curve elsewhere", () => {
    const curve = ctrCurve([r({ clicks: 30, impressions: 300, position: 1.2 }), r({ clicks: 30, impressions: 300, position: 0.9 }), r({ clicks: 10, impressions: 100, position: 2 })]);
    expect(curve(1)).toBeCloseTo(0.1, 6);
    expect(curve(2)).toBe(0.15);
  });
  it("flags under- and over-performers against expected CTR", () => {
    const rows = [
      r({ query: "q1", clicks: 50, impressions: 1000, position: 1 }),
      r({ query: "q2", clicks: 100, impressions: 500, position: 3 }),
      r({ query: "q3", clicks: 10, impressions: 200, position: 5 }),
      r({ query: "q4", clicks: 0, impressions: 50, position: 2 }),
    ];
    const out = ctrOutliers(rows, { curve: genericCtr });
    expect(out.underperforming.map((x) => x.query)).toEqual(["q1"]);
    expect(out.underperforming[0]!.missed_clicks).toBe(230);
    expect(out.overperforming.map((x) => x.query)).toEqual(["q2"]);
  });
});

describe("contentDecay", () => {
  it("finds pages that lost clicks and names a likely cause", () => {
    const prior = [
      r({ page: "/a", clicks: 100, impressions: 2000, position: 3 }),
      r({ page: "/b", clicks: 50, impressions: 1000, position: 4 }),
      r({ page: "/c", clicks: 10, impressions: 300, position: 5 }),
      r({ page: "/d", clicks: 40, impressions: 800, position: 5 }),
    ];
    const current = [r({ page: "/a", clicks: 40, impressions: 1900, position: 6 }), r({ page: "/b", clicks: 45, impressions: 1000, position: 4 }), r({ page: "/c", clicks: 0, impressions: 10, position: 9 })];
    const out = contentDecay(current, prior);
    expect(out.map((x) => x.page)).toEqual(["/a", "/d"]);
    expect(out[0]!.clicks_lost).toBe(60);
    expect(out[0]!.likely_cause).toBe("rankings dropped");
    expect(out[1]!.likely_cause).toBe("no longer receiving impressions");
  });
});

describe("comparePeriods", () => {
  it("computes totals and sorted gainers and losers", () => {
    const cur = [r({ page: "/a", clicks: 30, impressions: 300, position: 3 }), r({ page: "/b", clicks: 5, impressions: 100, position: 8 }), r({ page: "/n", clicks: 7, impressions: 70, position: 4 })];
    const pri = [r({ page: "/a", clicks: 20, impressions: 250, position: 4 }), r({ page: "/b", clicks: 15, impressions: 200, position: 6 }), r({ page: "/l", clicks: 3, impressions: 40, position: 9 })];
    const out = comparePeriods(cur, pri, "page");
    expect(out.totals.current.clicks).toBe(42);
    expect(out.totals.prior.clicks).toBe(38);
    expect(out.totals.clicks_change_pct).toBeCloseTo(0.1053, 4);
    expect(out.gainers.map((g) => g.page)).toEqual(["/a", "/n"]);
    expect(out.losers.map((g) => g.page)).toEqual(["/b", "/l"]);
    expect(out.new_count).toBe(1);
    expect(out.lost_count).toBe(1);
  });
});

describe("cannibalization", () => {
  it("returns queries where two or more pages each hold a real share", () => {
    const rows = [
      r({ query: "x", page: "/p1", clicks: 5, impressions: 60, position: 4 }),
      r({ query: "x", page: "/p2", clicks: 2, impressions: 40, position: 7 }),
      r({ query: "x", page: "/p3", clicks: 0, impressions: 5, position: 30 }),
      r({ query: "y", page: "/p1", clicks: 9, impressions: 500, position: 2 }),
      r({ query: "z", page: "/p1", clicks: 1, impressions: 15, position: 5 }),
      r({ query: "z", page: "/p2", clicks: 1, impressions: 15, position: 6 }),
    ];
    const out = cannibalization(rows);
    expect(out).toHaveLength(1);
    expect(out[0]!.query).toBe("x");
    expect(out[0]!.pages.map((p) => p.page)).toEqual(["/p1", "/p2"]);
    expect(out[0]!.pages[0]!.impression_share).toBeCloseTo(0.571, 3);
  });
});

describe("brandSplit", () => {
  it("splits brand and non-brand, including spacing variants, and reports the anonymized remainder", () => {
    const rows = [r({ query: "acme login", clicks: 50, impressions: 100, position: 1 }), r({ query: "ac me", clicks: 5, impressions: 20, position: 1 }), r({ query: "digital signage", clicks: 20, impressions: 2000, position: 9 })];
    const out = brandSplit(rows, brandMatcher(["acme"]), { clicks: 100, impressions: 3000 });
    expect(out.brand.clicks).toBe(55);
    expect(out.non_brand.clicks).toBe(20);
    expect(out.brand.click_share).toBeCloseTo(0.7333, 4);
    expect(out.anonymized.clicks).toBe(25);
    expect(out.anonymized.impressions).toBe(880);
  });
  it("accepts a regex", () => {
    expect(brandMatcher([], "^acme\\b")("acme pricing")).toBe(true);
    expect(brandMatcher([], "^acme\\b")("best acme")).toBe(false);
  });
});

describe("newAndLost", () => {
  it("finds queries that appeared or disappeared above the impression floor", () => {
    const cur = [r({ query: "a", clicks: 1, impressions: 20, position: 5 }), r({ query: "b", clicks: 0, impressions: 5, position: 9 }), r({ query: "c", clicks: 2, impressions: 15, position: 4 })];
    const pri = [r({ query: "c", clicks: 1, impressions: 10, position: 6 }), r({ query: "d", clicks: 3, impressions: 30, position: 3 }), r({ query: "e", clicks: 0, impressions: 3, position: 9 })];
    const out = newAndLost(cur, pri, "query");
    expect(out.new.map((x) => x.query)).toEqual(["a"]);
    expect(out.lost.map((x) => x.query)).toEqual(["d"]);
  });
});

describe("date helpers and totals", () => {
  it("defaults to 28 days ending 3 days ago and computes prior periods", () => {
    const range = resolveRange({}, 28, new Date("2026-12-17T10:00:00Z"));
    expect(range).toEqual({ start: "2026-11-17", end: "2026-12-14", days: 28 });
    expect(priorRange(range, "previous")).toEqual({ start: "2026-10-20", end: "2026-11-16", days: 28 });
    expect(priorRange(range, "year").start).toBe("2025-11-18");
  });
  it("weights position by impressions", () => {
    expect(totals([r({ clicks: 1, impressions: 100, position: 2 }), r({ clicks: 1, impressions: 300, position: 10 })]).position).toBe(8);
  });
});
