import { z } from "zod";
import type { SearchAnalyticsRow } from "../apis/gsc.js";

export const siteUrl = z
  .string()
  .min(1)
  .describe('Search Console property, e.g. "sc-domain:example.com" or "https://www.example.com/".');

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const dateRange = {
  start_date: isoDate.optional().describe("Start date YYYY-MM-DD. Default: 28 days before end_date."),
  end_date: isoDate.optional().describe("End date YYYY-MM-DD. Default: 3 days ago (GSC data lag)."),
};

export const searchType = z
  .enum(["web", "image", "video", "news", "discover", "googleNews"])
  .optional()
  .describe("Search type. Default web.");

export const dimensionEnum = z.enum(["query", "page", "country", "device", "searchAppearance", "date", "hour"]);

export const filterSchema = z.object({
  dimension: z.enum(["query", "page", "country", "device", "searchAppearance"]),
  operator: z.enum(["equals", "notEquals", "contains", "notContains", "includingRegex", "excludingRegex"]),
  expression: z.string(),
});

export function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return fmt(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** Resolves a date range with GSC-friendly defaults. */
export function resolveRange(args: { start_date?: string; end_date?: string }, defaultDays = 28, now = new Date()): { start: string; end: string; days: number } {
  const end = args.end_date ?? addDays(fmt(now), -3);
  const start = args.start_date ?? addDays(end, -(defaultDays - 1));
  if (start > end) throw new Error(`start_date ${start} is after end_date ${end}`);
  return { start, end, days: daysBetween(start, end) + 1 };
}

/** The period immediately before a range, or the same range one year earlier. */
export function priorRange(r: { start: string; end: string; days: number }, mode: "previous" | "year"): { start: string; end: string; days: number } {
  if (mode === "year") return { start: addDays(r.start, -364), end: addDays(r.end, -364), days: r.days };
  return { start: addDays(r.start, -r.days), end: addDays(r.start, -1), days: r.days };
}

export function filtersToGroups(filters?: z.infer<typeof filterSchema>[]) {
  if (!filters || filters.length === 0) return undefined;
  return [{ groupType: "and", filters }];
}

export type Obj = Record<string, string | number> & { clicks: number; impressions: number; ctr: number; position: number };

/** Maps GSC rows ({keys:[...]}) to objects keyed by dimension name. */
export function toObjects(rows: SearchAnalyticsRow[], dims: string[]): Obj[] {
  return rows.map((r) => {
    const o: Record<string, string | number> = {};
    dims.forEach((d, i) => (o[d] = r.keys?.[i] ?? ""));
    return { ...o, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position } as Obj;
  });
}

export function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/** Totals with impression-weighted average position. */
export function totals(rows: { clicks: number; impressions: number; position: number }[]) {
  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  for (const r of rows) {
    clicks += r.clicks;
    impressions += r.impressions;
    posWeighted += r.position * r.impressions;
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? round(clicks / impressions, 4) : 0,
    position: impressions ? round(posWeighted / impressions, 2) : 0,
  };
}

export function clampLimit(n: number | undefined, def = 100, max = 1000): number {
  return Math.max(1, Math.min(max, n ?? def));
}
