import { z } from "zod";
import type { ToolCtx, ToolDef } from "../types.js";
import { clampLimit, dateRange, priorRange, resolveRange, searchType, siteUrl, toObjects, totals } from "../common.js";
import { brandMatcher, brandSplit, cannibalization, comparePeriods, contentDecay, ctrCurve, ctrOutliers, newAndLost, strikingDistance, type Row } from "../../analysis/math.js";

async function pull(ctx: ToolCtx, site: string, range: { start: string; end: string }, dims: string[], extra: { type?: string; filters?: unknown[] } = {}): Promise<Row[]> {
  const r = await ctx.gsc("read").searchAnalyticsAll(
    site,
    { startDate: range.start, endDate: range.end, dimensions: dims, type: extra.type, dimensionFilterGroups: extra.filters },
    ctx.cfg.maxRowsPerPull,
  );
  return toObjects(r.rows, dims) as Row[];
}

const limit = z.number().int().optional().describe("Max rows returned (1 to 1000). Default 50.");
const compare = z.enum(["previous", "year"]).optional().describe("Compare with the previous period of equal length (default) or the same dates a year earlier.");

export const analysisTools: ToolDef[] = [
  {
    name: "gsc_striking_distance",
    title: "Striking-distance keywords",
    description:
      "Query and page pairs ranking just off the top spots (default positions 4 to 20) with real impressions, ranked by the extra clicks they would earn at the target position. The fastest wins in SEO.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      min_position: z.number().optional().describe("Default 4."),
      max_position: z.number().optional().describe("Default 20."),
      min_impressions: z.number().int().optional().describe("Default 50."),
      target_position: z.number().optional().describe("Position used to estimate the upside. Default 3."),
      limit,
    },
    run: async (ctx, a) => {
      const range = resolveRange(a);
      const rows = await pull(ctx, a.site_url, range, ["query", "page"]);
      const curve = ctrCurve(rows);
      const out = strikingDistance(rows, { minPosition: a.min_position, maxPosition: a.max_position, minImpressions: a.min_impressions, targetPosition: a.target_position, curve });
      return { site_url: a.site_url, start_date: range.start, end_date: range.end, rows_scanned: rows.length, matches: out.length, results: out.slice(0, clampLimit(a.limit, 50)) };
    },
  },
  {
    name: "gsc_ctr_outliers",
    title: "CTR outliers",
    description:
      "Queries whose click-through rate is far below (or above) what the site normally gets at that position. Underperformers usually need a better title or snippet. Uses the site's own CTR curve, falling back to an industry curve.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      min_impressions: z.number().int().optional().describe("Default 100."),
      threshold: z.number().min(0).max(1).optional().describe("Flag when CTR is this fraction below or above expected. Default 0.5."),
      limit,
    },
    run: async (ctx, a) => {
      const range = resolveRange(a);
      const rows = await pull(ctx, a.site_url, range, ["query"]);
      const r = ctrOutliers(rows, { minImpressions: a.min_impressions, threshold: a.threshold });
      const n = clampLimit(a.limit, 50);
      return { site_url: a.site_url, start_date: range.start, end_date: range.end, rows_scanned: rows.length, underperforming: r.underperforming.slice(0, n), overperforming: r.overperforming.slice(0, n) };
    },
  },
  {
    name: "gsc_content_decay",
    title: "Content decay",
    description: "Pages that lost clicks against the previous period (or last year), with clicks lost, position and impression change and a likely cause. Use it to pick refresh candidates.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      compare,
      min_prior_clicks: z.number().int().optional().describe("Ignore pages with fewer clicks in the prior period. Default 20."),
      min_drop_pct: z.number().min(0).max(1).optional().describe("Minimum fractional drop. Default 0.25."),
      limit,
    },
    run: async (ctx, a) => {
      const cur = resolveRange(a);
      const pri = priorRange(cur, a.compare ?? "previous");
      const [c, p] = await Promise.all([pull(ctx, a.site_url, cur, ["page"]), pull(ctx, a.site_url, pri, ["page"])]);
      const out = contentDecay(c, p, { minPriorClicks: a.min_prior_clicks, minDropPct: a.min_drop_pct });
      return { site_url: a.site_url, current: cur, prior: pri, decaying_pages: out.length, results: out.slice(0, clampLimit(a.limit, 50)) };
    },
  },
  {
    name: "gsc_compare_periods",
    title: "Compare two periods",
    description: "Compares totals and per-dimension clicks, impressions and position between two periods, returning the top gainers and losers. Default: last 28 days against the 28 days before.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      dimension: z.enum(["query", "page", "country", "device", "searchAppearance"]).optional().describe("Default page."),
      compare,
      prior_start_date: z.string().optional().describe("Custom prior period start (YYYY-MM-DD). Overrides compare."),
      prior_end_date: z.string().optional().describe("Custom prior period end (YYYY-MM-DD)."),
      search_type: searchType,
      limit,
    },
    run: async (ctx, a) => {
      const dim = a.dimension ?? "page";
      const cur = resolveRange(a);
      const pri = a.prior_start_date && a.prior_end_date ? resolveRange({ start_date: a.prior_start_date, end_date: a.prior_end_date }) : priorRange(cur, a.compare ?? "previous");
      const [c, p] = await Promise.all([pull(ctx, a.site_url, cur, [dim], { type: a.search_type }), pull(ctx, a.site_url, pri, [dim], { type: a.search_type })]);
      const r = comparePeriods(c, p, dim);
      const n = clampLimit(a.limit, 50);
      return { site_url: a.site_url, dimension: dim, current: cur, prior: pri, ...r, gainers: r.gainers.slice(0, n), losers: r.losers.slice(0, n) };
    },
  },
  {
    name: "gsc_cannibalization",
    title: "Keyword cannibalization",
    description: "Queries where two or more of your pages each take a meaningful share of impressions, so they compete with each other. Returns each query with its competing pages.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      min_impressions: z.number().int().optional().describe("Minimum query impressions. Default 50."),
      min_share: z.number().min(0).max(1).optional().describe("Minimum impression share for a page to count as competing. Default 0.1."),
      limit,
    },
    run: async (ctx, a) => {
      const range = resolveRange(a);
      const rows = await pull(ctx, a.site_url, range, ["query", "page"]);
      const out = cannibalization(rows, { minImpressions: a.min_impressions, minShare: a.min_share });
      return { site_url: a.site_url, start_date: range.start, end_date: range.end, cannibalized_queries: out.length, results: out.slice(0, clampLimit(a.limit, 50)) };
    },
  },
  {
    name: "gsc_brand_split",
    title: "Brand vs non-brand",
    description: "Splits clicks and impressions into brand and non-brand queries, and reports the anonymized share Google hides. Pass brand terms (any spelling variants) or a regex.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      brand_terms: z.array(z.string()).optional().describe('Brand terms, e.g. ["acme", "acme widgets"]. Matched case-insensitively, also with spaces removed.'),
      brand_regex: z.string().optional().describe("Alternative to brand_terms: a case-insensitive regex."),
    },
    run: async (ctx, a) => {
      if (!a.brand_terms?.length && !a.brand_regex) throw new Error("Pass brand_terms or brand_regex.");
      const range = resolveRange(a);
      const [rows, byDate] = await Promise.all([pull(ctx, a.site_url, range, ["query"]), pull(ctx, a.site_url, range, ["date"])]);
      const prop = totals(byDate);
      return { site_url: a.site_url, start_date: range.start, end_date: range.end, property_totals: prop, ...brandSplit(rows, brandMatcher(a.brand_terms ?? [], a.brand_regex), prop) };
    },
  },
  {
    name: "gsc_new_and_lost_queries",
    title: "New and lost queries",
    description: "Queries (or pages) that started getting impressions this period, and ones that stopped, compared with the previous period or last year.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      dimension: z.enum(["query", "page"]).optional().describe("Default query."),
      compare,
      min_impressions: z.number().int().optional().describe("Default 10."),
      limit,
    },
    run: async (ctx, a) => {
      const dim = a.dimension ?? "query";
      const cur = resolveRange(a);
      const pri = priorRange(cur, a.compare ?? "previous");
      const [c, p] = await Promise.all([pull(ctx, a.site_url, cur, [dim]), pull(ctx, a.site_url, pri, [dim])]);
      const r = newAndLost(c, p, dim, { minImpressions: a.min_impressions });
      const n = clampLimit(a.limit, 50);
      return { site_url: a.site_url, dimension: dim, current: cur, prior: pri, new_count: r.new.length, lost_count: r.lost.length, new: r.new.slice(0, n), lost: r.lost.slice(0, n) };
    },
  },
  {
    name: "gsc_search_appearance",
    title: "Search appearance breakdown",
    description: "Clicks and impressions by search appearance (rich results, AMP, video, FAQ and so on), optionally for one page or query.",
    group: "analysis",
    access: "read",
    input: {
      site_url: siteUrl,
      ...dateRange,
      page: z.string().url().optional().describe("Limit to one page."),
      query: z.string().optional().describe("Limit to one exact query."),
      search_type: searchType,
    },
    run: async (ctx, a) => {
      const range = resolveRange(a);
      const filters: any[] = [];
      if (a.page) filters.push({ dimension: "page", operator: "equals", expression: a.page });
      if (a.query) filters.push({ dimension: "query", operator: "equals", expression: a.query });
      const rows = await pull(ctx, a.site_url, range, ["searchAppearance"], { type: a.search_type, filters: filters.length ? [{ groupType: "and", filters }] : undefined });
      rows.sort((x, y) => y.clicks - x.clicks);
      return { site_url: a.site_url, start_date: range.start, end_date: range.end, rows };
    },
  },
];
