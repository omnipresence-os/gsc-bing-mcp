import { z } from "zod";
import type { ToolDef } from "../types.js";
import { clampLimit, dateRange, dimensionEnum, filterSchema, filtersToGroups, resolveRange, round, searchType, siteUrl, toObjects, totals } from "../common.js";

const feedpath = z.string().url().describe("Full URL of the sitemap, e.g. https://www.example.com/sitemap.xml");

export const gscTools: ToolDef[] = [
  {
    name: "gsc_sites_list",
    title: "List Search Console properties",
    description: "Lists every Search Console property the signed-in Google account can access, with its permission level.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.sites.list"],
    input: {},
    run: async (ctx) => ctx.gsc("read").sitesList(),
  },
  {
    name: "gsc_sites_get",
    title: "Get a Search Console property",
    description: "Returns one property and your permission level on it.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.sites.get"],
    input: { site_url: siteUrl },
    run: async (ctx, a) => ctx.gsc("read").sitesGet(a.site_url),
  },
  {
    name: "gsc_sites_add",
    title: "Add a Search Console property",
    description: "Adds a property to your Search Console account. It stays unverified until you verify ownership. Needs write access (you will get a re-consent link if you signed in read-only).",
    group: "gsc",
    access: "write",
    idempotent: true,
    apiMethods: ["searchconsole.sites.add"],
    input: { site_url: siteUrl },
    run: async (ctx, a) => {
      await ctx.gsc("write").sitesAdd(a.site_url);
      return { ok: true, added: a.site_url };
    },
  },
  {
    name: "gsc_sites_delete",
    title: "Remove a Search Console property",
    description: "Removes a property from your Search Console account (for you only; other owners keep it). Destructive. Only available when the server runs with ENABLE_DESTRUCTIVE_TOOLS=true.",
    group: "gsc",
    access: "destructive",
    idempotent: true,
    apiMethods: ["searchconsole.sites.delete"],
    input: { site_url: siteUrl },
    run: async (ctx, a) => {
      await ctx.gsc("write").sitesDelete(a.site_url);
      return { ok: true, removed: a.site_url };
    },
  },
  {
    name: "gsc_sitemaps_list",
    title: "List sitemaps",
    description: "Lists sitemaps submitted for a property (or inside a sitemap index), with last download, errors, warnings and indexed counts.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.sitemaps.list"],
    input: { site_url: siteUrl, sitemap_index: z.string().url().optional().describe("Optional sitemap index URL to list children of.") },
    run: async (ctx, a) => ctx.gsc("read").sitemapsList(a.site_url, a.sitemap_index),
  },
  {
    name: "gsc_sitemaps_get",
    title: "Get a sitemap",
    description: "Returns status details for one submitted sitemap.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.sitemaps.get"],
    input: { site_url: siteUrl, feedpath },
    run: async (ctx, a) => ctx.gsc("read").sitemapsGet(a.site_url, a.feedpath),
  },
  {
    name: "gsc_sitemaps_submit",
    title: "Submit a sitemap",
    description: "Submits (or resubmits) a sitemap to Google for a property. Needs write access.",
    group: "gsc",
    access: "write",
    idempotent: true,
    apiMethods: ["searchconsole.sitemaps.submit"],
    input: { site_url: siteUrl, feedpath },
    run: async (ctx, a) => {
      await ctx.gsc("write").sitemapsSubmit(a.site_url, a.feedpath);
      return { ok: true, submitted: a.feedpath };
    },
  },
  {
    name: "gsc_sitemaps_delete",
    title: "Delete a sitemap",
    description: "Deletes a sitemap from Search Console (Google may still know the URLs). Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true.",
    group: "gsc",
    access: "destructive",
    idempotent: true,
    apiMethods: ["searchconsole.sitemaps.delete"],
    input: { site_url: siteUrl, feedpath },
    run: async (ctx, a) => {
      await ctx.gsc("write").sitemapsDelete(a.site_url, a.feedpath);
      return { ok: true, deleted: a.feedpath };
    },
  },
  {
    name: "gsc_search_analytics_query",
    title: "Query search performance",
    description:
      "Search Analytics with any dimensions, filters (including regex), search type (web, image, video, news, discover, googleNews) and data state. Pages through every row server-side (25,000 per call), then returns totals plus the top rows, so you get answers without 25k-row dumps.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.searchanalytics.query"],
    input: {
      site_url: siteUrl,
      ...dateRange,
      dimensions: z.array(dimensionEnum).optional().describe('Dimensions to group by, e.g. ["query","page"]. Default ["query"].'),
      search_type: searchType,
      filters: z.array(filterSchema).optional().describe("Filters, ANDed together. Operators include includingRegex and excludingRegex (RE2 syntax)."),
      aggregation_type: z.enum(["auto", "byPage", "byProperty", "byNewsShowcasePanel"]).optional(),
      data_state: z.enum(["final", "all", "hourly_all"]).optional().describe("final (default), all (includes fresh data), hourly_all (with the hour dimension)."),
      sort_by: z.enum(["clicks", "impressions", "ctr", "position"]).optional().describe("Sort for returned rows. Default clicks."),
      row_limit: z.number().int().optional().describe("Rows returned in the response (1 to 1000). Default 100. Totals always cover every row."),
    },
    run: async (ctx, a) => {
      const range = resolveRange(a);
      const dims: string[] = a.dimensions ?? ["query"];
      const pulled = await ctx.gsc("read").searchAnalyticsAll(
        a.site_url,
        {
          startDate: range.start,
          endDate: range.end,
          dimensions: dims,
          type: a.search_type,
          dimensionFilterGroups: filtersToGroups(a.filters),
          aggregationType: a.aggregation_type,
          dataState: a.data_state,
        },
        ctx.cfg.maxRowsPerPull,
      );
      const objs = toObjects(pulled.rows, dims);
      const sortBy: "clicks" | "impressions" | "ctr" | "position" = a.sort_by ?? "clicks";
      objs.sort((x, y) => (sortBy === "position" ? x.position - y.position : (y[sortBy] as number) - (x[sortBy] as number)));
      const limit = clampLimit(a.row_limit);
      return {
        site_url: a.site_url,
        start_date: range.start,
        end_date: range.end,
        dimensions: dims,
        totals_of_rows: totals(objs),
        total_rows: objs.length,
        truncated_at_max_rows: pulled.truncated,
        api_calls: pulled.calls,
        rows: objs.slice(0, limit).map((r) => ({ ...r, ctr: round(r.ctr, 4), position: round(r.position, 2) })),
        note: "totals_of_rows sums the returned dimension rows; Google hides anonymized queries, so query-level totals can be below property totals.",
      };
    },
  },
  {
    name: "gsc_url_inspect",
    title: "Inspect a URL",
    description: "URL Inspection: index status, coverage, last crawl, canonical (Google vs user), robots, mobile usability and rich results for one URL in a property.",
    group: "gsc",
    access: "read",
    apiMethods: ["searchconsole.urlInspection.index.inspect"],
    input: {
      site_url: siteUrl,
      url: z.string().url().describe("The fully qualified URL to inspect. Must be inside site_url."),
      language_code: z.string().optional().describe("Language for translated messages, e.g. en-US."),
    },
    run: async (ctx, a) => ctx.gsc("read").urlInspect({ inspectionUrl: a.url, siteUrl: a.site_url, languageCode: a.language_code }),
  },
  {
    name: "gsc_indexing_publish",
    title: "Notify Google Indexing API",
    description:
      "Indexing API publish: tells Google a URL was updated (URL_UPDATED) or removed (URL_DELETED). Google only supports this for pages with JobPosting or BroadcastEvent (livestream) structured data. Needs the indexing scope (re-consent link if missing). URL_DELETED is only accepted when ENABLE_DESTRUCTIVE_TOOLS=true.",
    group: "indexing",
    access: "write",
    apiMethods: ["indexing.urlNotifications.publish"],
    input: {
      url: z.string().url(),
      type: z.enum(["URL_UPDATED", "URL_DELETED"]).optional().describe("Default URL_UPDATED."),
    },
    run: async (ctx, a) => {
      const type = a.type ?? "URL_UPDATED";
      if (type === "URL_DELETED" && !ctx.cfg.enableDestructiveTools) {
        throw new Error("URL_DELETED is a destructive notification and is disabled on this server (ENABLE_DESTRUCTIVE_TOOLS is off).");
      }
      return ctx.gsc("indexing").indexingPublish(a.url, type);
    },
  },
  {
    name: "gsc_indexing_get_metadata",
    title: "Indexing API notification status",
    description: "Returns the latest Indexing API notifications Google received for a URL. Only meaningful for JobPosting or livestream pages. Needs the indexing scope.",
    group: "indexing",
    access: "read",
    apiMethods: ["indexing.urlNotifications.getMetadata"],
    input: { url: z.string().url() },
    run: async (ctx, a) => ctx.gsc("indexing").indexingGetMetadata(a.url),
  },
];
