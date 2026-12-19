// One tool per Bing Webmaster API method (IWebmasterApi). Tool name = "bing_" + snake_case(method).
// Inputs are snake_case; they map to the camelCase wire names Bing expects.
import { z, type ZodTypeAny } from "zod";
import type { Access, ToolDef } from "../types.js";
import { toWcfDate } from "../../apis/bing.js";
import { ApiError } from "../../apis/gsc.js";

const site = z.string().url().describe('Bing site URL exactly as registered, e.g. "https://www.example.com/".');
const url = z.string().url();
const pageNum = z.number().int().min(0).optional().describe("Zero-based result page. Default 0.");
const anyObj = z.record(z.string(), z.any());

interface Spec {
  m: string;
  access: Access;
  title: string;
  desc: string;
  params: Record<string, ZodTypeAny>; // wire name -> schema
  http?: "GET" | "POST";
  /** Optional transform from validated wire params to the request params. */
  build?: (p: Record<string, any>) => Record<string, unknown>;
  /** When set, an HTTP 404 from Bing is returned as an empty result with this note instead of an error. */
  emptyOn404?: string;
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

const ENTITY_TYPE = { page: 0, directory: 1 } as const;
const REQUEST_TYPE = { cache_only: 0, full_removal: 1 } as const;

const blockedUrl = z
  .object({
    url: z.string().url(),
    entity_type: z.enum(["page", "directory"]).describe("page or directory"),
    request_type: z.enum(["cache_only", "full_removal"]).describe("cache_only removes the cached copy; full_removal hides the URL from Bing results"),
  })
  .describe("The page or directory to block or unblock.");

const toBlockedUrl = (b: z.infer<typeof blockedUrl>) => ({
  Url: b.url,
  EntityType: ENTITY_TYPE[b.entity_type],
  RequestType: REQUEST_TYPE[b.request_type],
  Date: toWcfDate(new Date()),
});

const countrySettings = z
  .object({
    url: z.string().url(),
    two_letter_iso_country_code: z.string().length(2),
    type: z.union([z.number().int(), z.string()]).describe("Scope of the setting as Bing defines it (Page, Directory, Domain or Subdomain), as a name or its numeric value."),
  })
  .describe("Country or region targeting setting.");

const toCountry = (s: z.infer<typeof countrySettings>) => ({
  Url: s.url,
  TwoLetterIsoCountryCode: s.two_letter_iso_country_code.toUpperCase(),
  Type: s.type,
  Date: toWcfDate(new Date()),
});

const SPECS: Spec[] = [
  // ---------- sites ----------
  { m: "GetUserSites", access: "read", title: "List Bing sites", desc: "Lists every site in your Bing Webmaster Tools account with verification status.", params: {} },
  { m: "AddSite", access: "write", title: "Add a Bing site", desc: "Adds a site to your Bing Webmaster Tools account (verify it afterwards with bing_verify_site).", params: { siteUrl: site } },
  { m: "VerifySite", access: "write", title: "Verify a Bing site", desc: "Asks Bing to check the site's verification (meta tag, XML file or DNS) now.", params: { siteUrl: site } },
  { m: "RemoveSite", access: "destructive", title: "Remove a Bing site", desc: "Removes a site from your Bing Webmaster Tools account. Destructive.", params: { siteUrl: site } },
  { m: "GetSiteRoles", access: "read", title: "List site users and roles", desc: "Lists users delegated access to a site and their roles.", params: { siteUrl: site, includeAllSubdomains: z.boolean().optional().describe("Include roles on all subdomains. Default false.") }, build: (p) => ({ ...p, includeAllSubdomains: p.includeAllSubdomains ?? false }) },
  {
    m: "AddSiteRoles",
    access: "destructive",
    title: "Delegate site access",
    desc: "Grants another user access to a site (administrator, read-write or read-only). An access change, so it is gated with the destructive tools.",
    params: {
      siteUrl: site,
      delegatedUrl: z.string().url().describe("Site URL to delegate (usually the same as site_url)."),
      userEmail: z.string().email(),
      authenticationCode: z.string().describe("Site authentication code from Bing Webmaster Tools."),
      isAdministrator: z.boolean(),
      isReadOnly: z.boolean(),
    },
  },
  { m: "RemoveSiteRole", access: "destructive", title: "Remove a site user", desc: "Removes a user's delegated access. Pass the role object exactly as returned by bing_get_site_roles. Destructive.", params: { siteUrl: site, siteRole: anyObj.describe("A SiteRoles object from bing_get_site_roles.") } },
  {
    m: "GetSiteMoves",
    access: "read",
    title: "List site moves",
    desc: "Lists site moves (domain or URL migrations) submitted for a site.",
    params: { siteUrl: site },
    // Live 2026-12-17: Bing answered HTTP 404 for a site with no moves, although the call matches Microsoft's
    // documented WebGet signature. A 404 here is reported as an empty list, not an error (DECISIONS 56).
    emptyOn404: "No site moves found for this site. Bing answers HTTP 404 when there are none.",
  },
  {
    m: "SubmitSiteMove",
    access: "destructive",
    title: "Submit a site move",
    desc: "Tells Bing a site moved to a new location. A wrong move can drop the old site from Bing, so this is treated as destructive.",
    params: { siteUrl: site, settings: anyObj.describe("SiteMoveSettings: { MoveScope, MoveType, SourceUrl, TargetUrl } as Bing defines them.") },
    build: (p) => ({ siteUrl: p.siteUrl, settings: { Date: toWcfDate(new Date()), ...p.settings } }),
  },

  // ---------- traffic and keywords ----------
  { m: "GetRankAndTrafficStats", access: "read", title: "Bing traffic stats", desc: "Daily clicks and impressions for the whole site (about the last 6 months).", params: { siteUrl: site } },
  { m: "GetQueryStats", access: "read", title: "Bing top queries", desc: "Top search queries for the site with clicks, impressions and average click and impression position.", params: { siteUrl: site } },
  { m: "GetPageStats", access: "read", title: "Bing top pages", desc: "Top pages for the site with clicks, impressions and positions.", params: { siteUrl: site } },
  { m: "GetPageQueryStats", access: "read", title: "Bing queries for a page", desc: "Queries that drove traffic to one page.", params: { siteUrl: site, page: url.describe("The page URL.") } },
  { m: "GetQueryPageStats", access: "read", title: "Bing pages for a query", desc: "Pages that received traffic for one query.", params: { siteUrl: site, query: z.string() } },
  { m: "GetQueryPageDetailStats", access: "read", title: "Bing query and page detail", desc: "Daily stats for one query on one page.", params: { siteUrl: site, query: z.string(), page: url } },
  { m: "GetQueryTrafficStats", access: "read", title: "Bing query traffic over time", desc: "Daily clicks and impressions for one query.", params: { siteUrl: site, query: z.string() } },
  {
    m: "GetKeyword",
    access: "read",
    title: "Bing keyword impressions",
    desc: "Keyword research: Bing search impressions for a keyword over a period.",
    params: { q: z.string().describe("Keyword."), country: z.string().describe('Country code, e.g. "us".'), language: z.string().describe('Language-culture, e.g. "en-US".'), startDate: z.string().describe("YYYY-MM-DD"), endDate: z.string().describe("YYYY-MM-DD") },
  },
  { m: "GetKeywordStats", access: "read", title: "Bing keyword history", desc: "Keyword research: historical weekly impressions for a keyword.", params: { q: z.string(), country: z.string(), language: z.string() } },
  {
    m: "GetRelatedKeywords",
    access: "read",
    title: "Bing related keywords",
    desc: "Keyword research: related keywords with impressions for a period.",
    params: { q: z.string(), country: z.string(), language: z.string(), startDate: z.string().describe("YYYY-MM-DD"), endDate: z.string().describe("YYYY-MM-DD") },
  },

  // ---------- URL index info ----------
  { m: "GetUrlInfo", access: "read", title: "Bing URL index details", desc: "Index details for one URL: HTTP status, crawl date, discovery date, size, anchor count.", params: { siteUrl: site, url } },
  { m: "GetUrlTrafficInfo", access: "read", title: "Bing URL traffic", desc: "Clicks and impressions for one URL.", params: { siteUrl: site, url } },
  {
    m: "GetChildrenUrlInfo",
    access: "read",
    title: "Bing directory index details",
    desc: "Index details for URLs under a directory, with optional filters.",
    http: "POST",
    params: { siteUrl: site, url: url.describe("Directory URL."), page: pageNum, filterProperties: anyObj.optional().describe("FilterProperties: { CrawlDateFilter, DiscoveredDateFilter, DocFlagsFilters, HttpCodeFilters } (Bing enum values). Default: no filters.") },
    build: (p) => ({ siteUrl: p.siteUrl, url: p.url, page: p.page ?? 0, filterProperties: p.filterProperties ?? { CrawlDateFilter: 0, DiscoveredDateFilter: 0, DocFlagsFilters: 0, HttpCodeFilters: 0 } }),
  },
  { m: "GetChildrenUrlTrafficInfo", access: "read", title: "Bing directory traffic", desc: "Traffic for URLs under a directory.", params: { siteUrl: site, url: url.describe("Directory URL."), page: pageNum }, build: (p) => ({ ...p, page: p.page ?? 0 }) },

  // ---------- links ----------
  { m: "GetLinkCounts", access: "read", title: "Bing inbound link counts", desc: "Site pages that have inbound links, with link counts.", params: { siteUrl: site, page: pageNum }, build: (p) => ({ ...p, page: p.page ?? 0 }) },
  { m: "GetUrlLinks", access: "read", title: "Bing inbound links for a URL", desc: "Inbound links (source URL and anchor text) for one page.", params: { siteUrl: site, link: url.describe("The page on your site."), page: pageNum }, build: (p) => ({ ...p, page: p.page ?? 0 }) },
  { m: "GetConnectedPages", access: "read", title: "List connected pages", desc: "Lists pages (for example social profiles) connected to the site.", params: { siteUrl: site } },
  { m: "AddConnectedPage", access: "write", title: "Add a connected page", desc: "Adds a page that links to your site (for example a social profile) as a connected page.", params: { siteUrl: site, masterUrl: url.describe("The external page that links to your site.") } },

  // ---------- crawl ----------
  { m: "GetCrawlStats", access: "read", title: "Bing crawl stats", desc: "Daily crawl statistics: pages crawled, crawl errors, in index, blocked by robots, HTTP code counts.", params: { siteUrl: site } },
  { m: "GetCrawlIssues", access: "read", title: "Bing crawl issues", desc: "URLs with crawl issues and the issue type.", params: { siteUrl: site } },
  { m: "GetCrawlSettings", access: "read", title: "Get crawl settings", desc: "Crawl rate settings (24 hourly values) and crawl boost state.", params: { siteUrl: site } },
  {
    m: "SaveCrawlSettings",
    access: "write",
    title: "Save crawl settings",
    desc: "Overwrites crawl settings. Fetch the current ones with bing_get_crawl_settings, change them, and pass them back.",
    idempotent: true,
    params: { siteUrl: site, crawlSettings: anyObj.describe("CrawlSettings: { CrawlBoostEnabled, CrawlRate: [24 numbers] }.") },
  } as Spec,
  { m: "FetchUrl", access: "write", title: "Fetch as Bingbot", desc: "Asks Bingbot to fetch a URL now (see the result with bing_get_fetched_url_details).", params: { siteUrl: site, url } },
  { m: "GetFetchedUrls", access: "read", title: "List fetched URLs", desc: "URLs fetched with bing_fetch_url.", params: { siteUrl: site } },
  { m: "GetFetchedUrlDetails", access: "read", title: "Fetched URL details", desc: "The HTTP response Bingbot got for a URL fetched with bing_fetch_url.", params: { siteUrl: site, url } },

  // ---------- URL and content submission ----------
  { m: "SubmitUrl", access: "write", title: "Submit a URL to Bing", desc: "Submits one URL for crawling. Counts against the daily URL submission quota.", params: { siteUrl: site, url } },
  { m: "SubmitUrlBatch", access: "write", title: "Submit URLs to Bing in batch", desc: "Submits up to 500 URLs for crawling in one call (within the daily quota).", params: { siteUrl: site, urlList: z.array(z.string().url()).min(1).max(500) } },
  { m: "GetUrlSubmissionQuota", access: "read", title: "URL submission quota", desc: "Remaining daily and monthly URL submission quota.", params: { siteUrl: site } },
  {
    m: "SubmitContent",
    access: "write",
    title: "Submit page content",
    desc: "Content Submission API: pushes a page's full HTTP response to Bing so it can index without crawling.",
    params: {
      siteUrl: site,
      url,
      httpMessage: z.string().describe("Base64 of the HTTP status line, headers, a blank line and the body."),
      structuredData: z.string().optional().describe("Base64 structured data, or empty."),
      dynamicServing: z.number().int().min(0).max(5).optional().describe("0 none, 1 PC-laptop, 2 mobile, 3 AMP, 4 tablet, 5 non-visual browser. Default 0."),
    },
    build: (p) => ({ ...p, structuredData: p.structuredData ?? "", dynamicServing: p.dynamicServing ?? 0 }),
  },
  { m: "GetContentSubmissionQuota", access: "read", title: "Content submission quota", desc: "Remaining content submission quota.", params: { siteUrl: site } },

  // ---------- feeds and sitemaps ----------
  { m: "GetFeeds", access: "read", title: "List Bing sitemaps and feeds", desc: "Top-level sitemaps and feeds submitted for the site, with status and URL counts.", params: { siteUrl: site } },
  { m: "GetFeedDetails", access: "read", title: "Sitemap index details", desc: "Child sitemaps of a sitemap index.", params: { siteUrl: site, feedUrl: url } },
  { m: "SubmitFeed", access: "write", title: "Submit a sitemap to Bing", desc: "Submits a sitemap or feed.", params: { siteUrl: site, feedUrl: url } },
  { m: "RemoveFeed", access: "destructive", title: "Remove a sitemap from Bing", desc: "Removes a submitted sitemap or feed. Destructive.", params: { siteUrl: site, feedUrl: url } },

  // ---------- blocking and removal ----------
  { m: "GetBlockedUrls", access: "read", title: "List blocked URLs", desc: "Pages and directories blocked from Bing results.", params: { siteUrl: site } },
  { m: "AddBlockedUrl", access: "destructive", title: "Block a URL from Bing", desc: "Blocks a page or directory from Bing results (removal request). Destructive.", params: { siteUrl: site, blockedUrl }, build: (p) => ({ siteUrl: p.siteUrl, blockedUrl: toBlockedUrl(p.blockedUrl) }) },
  { m: "RemoveBlockedUrl", access: "destructive", title: "Unblock a URL", desc: "Removes a block so the page or directory can appear again.", params: { siteUrl: site, blockedUrl }, build: (p) => ({ siteUrl: p.siteUrl, blockedUrl: toBlockedUrl(p.blockedUrl) }) },
  { m: "GetActivePagePreviewBlocks", access: "read", title: "List page preview blocks", desc: "Pages whose rich previews (snippets) are blocked.", params: { siteUrl: site } },
  {
    m: "AddPagePreviewBlock",
    access: "destructive",
    title: "Block a page preview",
    desc: "Blocks the rich preview for a page. Destructive (reduces how the page shows in Bing).",
    params: { siteUrl: site, url, reason: z.union([z.number().int(), z.string()]).describe("BlockReason as Bing defines it (name or numeric value).") },
  },
  { m: "RemovePagePreviewBlock", access: "destructive", title: "Remove a page preview block", desc: "Removes a page preview block.", params: { siteUrl: site, url } },

  // ---------- deep links ----------
  { m: "GetDeepLinkBlocks", access: "read", title: "List deep link blocks", desc: "Sitelinks (deep links) blocked for the site.", params: { siteUrl: site } },
  {
    m: "AddDeepLinkBlock",
    access: "destructive",
    title: "Block a deep link",
    desc: "Stops a page appearing as a sitelink under a search result. Destructive.",
    params: { siteUrl: site, market: z.string().describe('Market, e.g. "en-US".'), searchUrl: url.describe("The result URL the deep link shows under."), deepLinkUrl: url.describe("The deep link to block.") },
  },
  {
    m: "RemoveDeepLinkBlock",
    access: "destructive",
    title: "Remove a deep link block",
    desc: "Removes a deep link block.",
    params: { siteUrl: site, market: z.string(), searchUrl: url, deepLinkUrl: url },
  },

  // ---------- URL normalization ----------
  { m: "GetQueryParameters", access: "read", title: "List URL parameters", desc: "URL normalization (ignored query parameter) settings.", params: { siteUrl: site } },
  { m: "AddQueryParameter", access: "write", title: "Add a URL parameter", desc: "Tells Bing to ignore a query parameter when normalizing URLs.", params: { siteUrl: site, queryParameter: z.string() } },
  { m: "EnableDisableQueryParameter", access: "write", title: "Enable or disable a URL parameter", desc: "Turns an existing URL normalization parameter on or off.", params: { siteUrl: site, queryParameter: z.string(), isEnabled: z.boolean() } },
  { m: "RemoveQueryParameter", access: "destructive", title: "Remove a URL parameter", desc: "Deletes a URL normalization parameter. Destructive.", params: { siteUrl: site, queryParameter: z.string() } },

  // ---------- geo targeting ----------
  { m: "GetCountryRegionSettings", access: "read", title: "List country targeting", desc: "Country or region targeting settings.", params: { siteUrl: site } },
  { m: "AddCountryRegionSettings", access: "write", title: "Add country targeting", desc: "Targets a page, directory or domain at a country or region.", params: { siteUrl: site, settings: countrySettings }, build: (p) => ({ siteUrl: p.siteUrl, settings: toCountry(p.settings) }) },
  { m: "RemoveCountryRegionSettings", access: "destructive", title: "Remove country targeting", desc: "Removes a country or region targeting setting. Destructive.", params: { siteUrl: site, settings: countrySettings }, build: (p) => ({ siteUrl: p.siteUrl, settings: toCountry(p.settings) }) },
];

export const bingSpecs = SPECS;

export const bingTools: ToolDef[] = SPECS.map((s) => {
  const input: Record<string, ZodTypeAny> = {};
  const wireFor: Record<string, string> = {};
  for (const [wire, schema] of Object.entries(s.params)) {
    const key = snake(wire);
    input[key] = schema;
    wireFor[key] = wire;
  }
  return {
    name: "bing_" + snake(s.m),
    title: s.title,
    description: s.desc + (s.access === "destructive" ? " Only available when ENABLE_DESTRUCTIVE_TOOLS=true." : ""),
    group: "bing",
    access: s.access,
    idempotent: (s as any).idempotent,
    apiMethods: ["bing." + s.m],
    input,
    run: async (ctx, args) => {
      const wire: Record<string, any> = {};
      for (const [k, v] of Object.entries(args ?? {})) if (v !== undefined) wire[wireFor[k] ?? k] = v;
      const params = s.build ? s.build(wire) : wire;
      const emptyOn404 = s.emptyOn404;
      let result: unknown;
      try {
        result = await ctx.bing(s.access === "read" ? "read" : "manage").call(s.m, params, s.http);
      } catch (e) {
        if (emptyOn404 && e instanceof ApiError && e.status === 404) return { items: [], note: emptyOn404 };
        throw e;
      }
      return s.access === "read" ? result : { ok: true, method: s.m, result: result ?? null };
    },
  } satisfies ToolDef;
});
