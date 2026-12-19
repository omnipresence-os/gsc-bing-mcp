// Pure SEO analysis functions over Search Analytics rows. No I/O, so they are tested directly on fixtures.
import { round, totals } from "../tools/common.js";

export interface Row {
  query?: string;
  page?: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  [k: string]: string | number | undefined;
}

/** Generic organic CTR by rounded position, used when a site lacks data for a position. */
export const GENERIC_CTR: Record<number, number> = {
  1: 0.28, 2: 0.15, 3: 0.1, 4: 0.07, 5: 0.05, 6: 0.04, 7: 0.03, 8: 0.025, 9: 0.02, 10: 0.018,
};

export function genericCtr(position: number): number {
  const p = Math.max(1, Math.round(position));
  if (p <= 10) return GENERIC_CTR[p]!;
  if (p <= 20) return 0.01;
  return 0.005;
}

/**
 * The site's own CTR curve: clicks / impressions per rounded position, for positions with enough impressions.
 * Falls back to the generic curve elsewhere.
 */
export function ctrCurve(rows: Row[], minImpressions = 500): (position: number) => number {
  const agg = new Map<number, { c: number; i: number }>();
  for (const r of rows) {
    const p = Math.max(1, Math.round(r.position));
    const a = agg.get(p) ?? { c: 0, i: 0 };
    a.c += r.clicks;
    a.i += r.impressions;
    agg.set(p, a);
  }
  const curve = new Map<number, number>();
  for (const [p, a] of agg) if (a.i >= minImpressions && a.c > 0) curve.set(p, a.c / a.i);
  return (position: number) => curve.get(Math.max(1, Math.round(position))) ?? genericCtr(position);
}

// ---------------------------------------------------------------------------------------------
export function strikingDistance(
  rows: Row[],
  opts: { minPosition?: number; maxPosition?: number; minImpressions?: number; targetPosition?: number; curve?: (p: number) => number } = {},
) {
  const minP = opts.minPosition ?? 4;
  const maxP = opts.maxPosition ?? 20;
  const minI = opts.minImpressions ?? 50;
  const target = opts.targetPosition ?? 3;
  const curve = opts.curve ?? genericCtr;
  return rows
    .filter((r) => r.position >= minP && r.position <= maxP && r.impressions >= minI)
    .map((r) => ({
      ...r,
      ctr: round(r.ctr, 4),
      position: round(r.position, 1),
      potential_extra_clicks: Math.max(0, Math.round(r.impressions * curve(target) - r.clicks)),
    }))
    .sort((a, b) => b.potential_extra_clicks - a.potential_extra_clicks || b.impressions - a.impressions);
}

// ---------------------------------------------------------------------------------------------
export function ctrOutliers(rows: Row[], opts: { minImpressions?: number; threshold?: number; curve?: (p: number) => number } = {}) {
  const minI = opts.minImpressions ?? 100;
  const t = opts.threshold ?? 0.5;
  const curve = opts.curve ?? ctrCurve(rows);
  const scored = rows
    .filter((r) => r.impressions >= minI)
    .map((r) => {
      const expected = curve(r.position);
      const ratio = expected > 0 ? r.ctr / expected : 0;
      return {
        ...r,
        ctr: round(r.ctr, 4),
        position: round(r.position, 1),
        expected_ctr: round(expected, 4),
        ctr_ratio: round(ratio, 2),
        missed_clicks: Math.round(r.impressions * expected - r.clicks),
      };
    });
  return {
    underperforming: scored.filter((r) => r.ctr_ratio < 1 - t).sort((a, b) => b.missed_clicks - a.missed_clicks),
    overperforming: scored.filter((r) => r.ctr_ratio > 1 + t).sort((a, b) => a.missed_clicks - b.missed_clicks),
  };
}

// ---------------------------------------------------------------------------------------------
function index(rows: Row[], key: string): Map<string, Row> {
  const m = new Map<string, Row>();
  for (const r of rows) m.set(String(r[key] ?? ""), r);
  return m;
}

export function comparePeriods(current: Row[], prior: Row[], dimension: string) {
  const cur = index(current, dimension);
  const pri = index(prior, dimension);
  const keys = new Set([...cur.keys(), ...pri.keys()]);
  const diffs = [...keys].map((k) => {
    const c = cur.get(k);
    const p = pri.get(k);
    return {
      [dimension]: k,
      clicks: c?.clicks ?? 0,
      clicks_prior: p?.clicks ?? 0,
      clicks_change: (c?.clicks ?? 0) - (p?.clicks ?? 0),
      impressions: c?.impressions ?? 0,
      impressions_prior: p?.impressions ?? 0,
      impressions_change: (c?.impressions ?? 0) - (p?.impressions ?? 0),
      position: c ? round(c.position, 1) : null,
      position_prior: p ? round(p.position, 1) : null,
      position_change: c && p ? round(c.position - p.position, 1) : null,
    };
  });
  const t1 = totals(current);
  const t0 = totals(prior);
  return {
    totals: { current: t1, prior: t0, clicks_change: t1.clicks - t0.clicks, clicks_change_pct: t0.clicks ? round((t1.clicks - t0.clicks) / t0.clicks, 4) : null, impressions_change: t1.impressions - t0.impressions },
    gainers: diffs.filter((d) => d.clicks_change > 0).sort((a, b) => b.clicks_change - a.clicks_change),
    losers: diffs.filter((d) => d.clicks_change < 0).sort((a, b) => a.clicks_change - b.clicks_change),
    new_count: [...cur.keys()].filter((k) => !pri.has(k)).length,
    lost_count: [...pri.keys()].filter((k) => !cur.has(k)).length,
  };
}

// ---------------------------------------------------------------------------------------------
export function contentDecay(current: Row[], prior: Row[], opts: { minPriorClicks?: number; minDropPct?: number } = {}) {
  const minPrior = opts.minPriorClicks ?? 20;
  const minDrop = opts.minDropPct ?? 0.25;
  const cur = index(current, "page");
  return prior
    .filter((p) => p.clicks >= minPrior)
    .map((p) => {
      const c = cur.get(String(p.page));
      const clicks = c?.clicks ?? 0;
      const drop = (p.clicks - clicks) / p.clicks;
      return {
        page: p.page,
        clicks,
        clicks_prior: p.clicks,
        clicks_lost: p.clicks - clicks,
        clicks_change_pct: round(-drop, 4),
        impressions: c?.impressions ?? 0,
        impressions_prior: p.impressions,
        position: c ? round(c.position, 1) : null,
        position_prior: round(p.position, 1),
        likely_cause: !c
          ? "no longer receiving impressions"
          : c.position - p.position >= 2
            ? "rankings dropped"
            : c.impressions < p.impressions * 0.75
              ? "demand or visibility fell (impressions down at similar rank)"
              : "CTR fell at similar rank and demand (check SERP features and title)",
        _drop: drop,
      };
    })
    .filter((d) => d._drop >= minDrop)
    .sort((a, b) => b.clicks_lost - a.clicks_lost)
    .map(({ _drop, ...rest }) => rest);
}

// ---------------------------------------------------------------------------------------------
export function cannibalization(rows: Row[], opts: { minImpressions?: number; minShare?: number } = {}) {
  const minI = opts.minImpressions ?? 50;
  const minShare = opts.minShare ?? 0.1;
  const byQuery = new Map<string, Row[]>();
  for (const r of rows) {
    const q = String(r.query ?? "");
    if (!byQuery.has(q)) byQuery.set(q, []);
    byQuery.get(q)!.push(r);
  }
  const out = [];
  for (const [query, pages] of byQuery) {
    const total = pages.reduce((s, p) => s + p.impressions, 0);
    if (total < minI) continue;
    const competing = pages.filter((p) => p.impressions / total >= minShare);
    if (competing.length < 2) continue;
    const t = totals(pages);
    out.push({
      query,
      impressions: total,
      clicks: t.clicks,
      page_count: competing.length,
      pages: competing
        .sort((a, b) => b.impressions - a.impressions)
        .map((p) => ({ page: p.page, clicks: p.clicks, impressions: p.impressions, impression_share: round(p.impressions / total, 3), position: round(p.position, 1) })),
    });
  }
  return out.sort((a, b) => b.impressions - a.impressions);
}

// ---------------------------------------------------------------------------------------------
export function brandMatcher(terms: string[], regex?: string): (q: string) => boolean {
  if (regex) {
    const re = new RegExp(regex, "i");
    return (q) => re.test(q);
  }
  const lowered = terms.map((t) => t.toLowerCase().trim()).filter(Boolean);
  const squash = (s: string) => s.replace(/[\s\-_.]/g, "");
  return (q) => {
    const l = q.toLowerCase();
    return lowered.some((t) => l.includes(t) || squash(l).includes(squash(t)));
  };
}

export function brandSplit(rows: Row[], isBrand: (q: string) => boolean, propertyTotals?: { clicks: number; impressions: number }) {
  const brand = rows.filter((r) => isBrand(String(r.query ?? "")));
  const non = rows.filter((r) => !isBrand(String(r.query ?? "")));
  const b = totals(brand);
  const n = totals(non);
  const known = b.clicks + n.clicks;
  const result: any = {
    brand: { ...b, queries: brand.length, click_share: known ? round(b.clicks / known, 4) : 0 },
    non_brand: { ...n, queries: non.length, click_share: known ? round(n.clicks / known, 4) : 0 },
    top_brand_queries: brand.sort((x, y) => y.clicks - x.clicks).slice(0, 10).map((r) => ({ query: r.query, clicks: r.clicks, impressions: r.impressions })),
    top_non_brand_queries: non.sort((x, y) => y.clicks - x.clicks).slice(0, 10).map((r) => ({ query: r.query, clicks: r.clicks, impressions: r.impressions })),
  };
  if (propertyTotals) {
    result.anonymized = {
      clicks: Math.max(0, propertyTotals.clicks - known),
      impressions: Math.max(0, propertyTotals.impressions - (b.impressions + n.impressions)),
      note: "Property totals minus query rows: queries Google hides for privacy. They cannot be split into brand and non-brand.",
    };
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
export function newAndLost(current: Row[], prior: Row[], dimension: string, opts: { minImpressions?: number } = {}) {
  const minI = opts.minImpressions ?? 10;
  const cur = index(current, dimension);
  const pri = index(prior, dimension);
  const pick = (r: Row) => ({ [dimension]: r[dimension], clicks: r.clicks, impressions: r.impressions, position: round(r.position, 1) });
  return {
    new: current.filter((r) => r.impressions >= minI && !(pri.get(String(r[dimension]))?.impressions)).sort((a, b) => b.impressions - a.impressions).map(pick),
    lost: prior.filter((r) => r.impressions >= minI && !(cur.get(String(r[dimension]))?.impressions)).sort((a, b) => b.impressions - a.impressions).map(pick),
  };
}
