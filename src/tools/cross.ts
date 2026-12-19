import { z } from "zod";
import type { ToolDef } from "./types.js";
import { dateRange, resolveRange, round, siteUrl, toObjects, totals } from "./common.js";

/** Host of a GSC property or URL, without "www.". */
export function hostOf(site: string): string {
  const s = site.startsWith("sc-domain:") ? "https://" + site.slice("sc-domain:".length) : site;
  try {
    return new URL(s).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return site.toLowerCase();
  }
}

interface BingStat {
  Query?: string;
  Date?: string;
  Clicks?: number;
  Impressions?: number;
  AvgClickPosition?: number;
  AvgImpressionPosition?: number;
}

/** Bing QueryStats rows carry the other dimension in their Query field (a query for page stats, a page URL for query stats). */
export function summarizeBing(stats: BingStat[], start: string, end: string, label: "query" | "page") {
  const inRange = stats.filter((s) => {
    if (!s.Date) return true;
    const d = s.Date.slice(0, 10);
    return d >= start && d <= end;
  });
  let clicks = 0;
  let impressions = 0;
  let posW = 0;
  const byKey = new Map<string, { clicks: number; impressions: number }>();
  for (const s of inRange) {
    const c = s.Clicks ?? 0;
    const i = s.Impressions ?? 0;
    clicks += c;
    impressions += i;
    if (typeof s.AvgImpressionPosition === "number" && s.AvgImpressionPosition > 0) posW += s.AvgImpressionPosition * i;
    const k = String(s.Query ?? "");
    const e = byKey.get(k) ?? { clicks: 0, impressions: 0 };
    e.clicks += c;
    e.impressions += i;
    byKey.set(k, e);
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? round(clicks / impressions, 4) : 0,
    avg_impression_position_as_reported: impressions ? round(posW / impressions, 2) : null,
    top: [...byKey.entries()].sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions).slice(0, 10).map(([k, v]) => ({ [label]: k, ...v })),
    rows_in_range: inRange.length,
  };
}

export const crossTools: ToolDef[] = [
  {
    name: "search_compare_engines",
    title: "Google vs Bing for a page or query",
    description:
      "Puts Google (Search Console) and Bing (Webmaster Tools) side by side for one page or one query over the same dates: clicks, impressions, CTR, position and the top queries (for a page) or pages (for a query) on each engine.",
    group: "cross",
    access: "read",
    input: {
      site_url: siteUrl,
      bing_site_url: z.string().url().optional().describe("Bing site URL. Default: the Bing site whose host matches site_url."),
      page: z.string().url().optional().describe("Compare one page (give page or query, not both)."),
      query: z.string().optional().describe("Compare one query."),
      ...dateRange,
    },
    run: async (ctx, a) => {
      if (!!a.page === !!a.query) throw new Error("Give exactly one of page or query.");
      const range = resolveRange(a);
      const gsc = ctx.gsc("read");
      const bing = ctx.bing("read");

      let bingSite: string | undefined = a.bing_site_url;
      if (!bingSite) {
        const sites = ((await bing.call("GetUserSites")) as { Url?: string }[]) ?? [];
        const host = hostOf(a.site_url);
        bingSite = sites.find((s) => s.Url && hostOf(s.Url) === host)?.Url;
        if (!bingSite) throw new Error(`No Bing site matches ${host}. Pass bing_site_url (see bing_get_user_sites).`);
      }

      const dim = a.page ? "query" : "page";
      const filter = a.page ? { dimension: "page", operator: "equals", expression: a.page } : { dimension: "query", operator: "equals", expression: a.query };
      const g = await gsc.searchAnalyticsAll(a.site_url, { startDate: range.start, endDate: range.end, dimensions: [dim], dimensionFilterGroups: [{ groupType: "and", filters: [filter] }] }, ctx.cfg.maxRowsPerPull);
      const gRows = toObjects(g.rows, [dim]);
      const gTotals = totals(gRows);

      const bStats = (a.page
        ? await bing.call("GetPageQueryStats", { siteUrl: bingSite, page: a.page })
        : await bing.call("GetQueryPageStats", { siteUrl: bingSite, query: a.query })) as BingStat[] | null;
      const b = summarizeBing(bStats ?? [], range.start, range.end, a.page ? "query" : "page");

      return {
        subject: a.page ? { page: a.page } : { query: a.query },
        start_date: range.start,
        end_date: range.end,
        google: { ...gTotals, top: gRows.sort((x, y) => y.clicks - x.clicks).slice(0, 10).map((r) => ({ [dim]: r[dim], clicks: r.clicks, impressions: r.impressions, position: round(r.position, 1) })) },
        bing: { site: bingSite, ...b },
        click_share_google: gTotals.clicks + b.clicks ? round(gTotals.clicks / (gTotals.clicks + b.clicks), 3) : null,
        note: "Google position is impression-weighted. Bing position is shown as Bing reports it. Bing data is query level, so a page's Bing totals cover its reported queries only.",
      };
    },
  },
];
