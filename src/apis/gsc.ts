// Thin client for the Search Console API (webmasters v3 + v1 URL Inspection) and the Indexing API v3.
import type { FetchFn } from "../auth/google.js";

export const GSC_BASE = "https://searchconsole.googleapis.com/webmasters/v3";
export const GSC_V1 = "https://searchconsole.googleapis.com/v1";
export const INDEXING_BASE = "https://indexing.googleapis.com/v3";

export class ApiError extends Error {
  constructor(public api: string, public status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export interface SearchAnalyticsRow {
  keys?: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface SearchAnalyticsRequest {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  type?: string;
  dimensionFilterGroups?: unknown[];
  aggregationType?: string;
  rowLimit?: number;
  startRow?: number;
  dataState?: string;
}

const enc = encodeURIComponent;

export class GscClient {
  constructor(private fetchFn: FetchFn, private getAccess: () => Promise<string>) {}

  private async call(method: string, url: string, body?: unknown): Promise<any> {
    const access = await this.getAccess();
    const res = await this.fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${access}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const msg = json?.error?.message ?? `HTTP ${res.status}`;
      throw new ApiError("google", res.status, msg);
    }
    return json ?? {};
  }

  // ---- sites ----
  sitesList() {
    return this.call("GET", `${GSC_BASE}/sites`);
  }
  sitesGet(siteUrl: string) {
    return this.call("GET", `${GSC_BASE}/sites/${enc(siteUrl)}`);
  }
  sitesAdd(siteUrl: string) {
    return this.call("PUT", `${GSC_BASE}/sites/${enc(siteUrl)}`);
  }
  sitesDelete(siteUrl: string) {
    return this.call("DELETE", `${GSC_BASE}/sites/${enc(siteUrl)}`);
  }

  // ---- sitemaps ----
  sitemapsList(siteUrl: string, sitemapIndex?: string) {
    const q = sitemapIndex ? `?sitemapIndex=${enc(sitemapIndex)}` : "";
    return this.call("GET", `${GSC_BASE}/sites/${enc(siteUrl)}/sitemaps${q}`);
  }
  sitemapsGet(siteUrl: string, feedpath: string) {
    return this.call("GET", `${GSC_BASE}/sites/${enc(siteUrl)}/sitemaps/${enc(feedpath)}`);
  }
  sitemapsSubmit(siteUrl: string, feedpath: string) {
    return this.call("PUT", `${GSC_BASE}/sites/${enc(siteUrl)}/sitemaps/${enc(feedpath)}`);
  }
  sitemapsDelete(siteUrl: string, feedpath: string) {
    return this.call("DELETE", `${GSC_BASE}/sites/${enc(siteUrl)}/sitemaps/${enc(feedpath)}`);
  }

  // ---- search analytics ----
  searchAnalyticsQuery(siteUrl: string, req: SearchAnalyticsRequest): Promise<{ rows?: SearchAnalyticsRow[]; responseAggregationType?: string }> {
    return this.call("POST", `${GSC_BASE}/sites/${enc(siteUrl)}/searchAnalytics/query`, req);
  }

  /** Pages through Search Analytics (25,000 rows per call) until exhausted or maxRows is reached. */
  async searchAnalyticsAll(siteUrl: string, req: SearchAnalyticsRequest, maxRows: number): Promise<{ rows: SearchAnalyticsRow[]; truncated: boolean; calls: number }> {
    const pageSize = 25000;
    const rows: SearchAnalyticsRow[] = [];
    let startRow = 0;
    let calls = 0;
    for (;;) {
      const limit = Math.min(pageSize, maxRows - rows.length);
      if (limit <= 0) return { rows, truncated: true, calls };
      const r = await this.searchAnalyticsQuery(siteUrl, { ...req, rowLimit: limit, startRow });
      calls++;
      const got = r.rows ?? [];
      rows.push(...got);
      if (got.length < limit) return { rows, truncated: false, calls };
      startRow += got.length;
    }
  }

  // ---- URL inspection ----
  urlInspect(body: { inspectionUrl: string; siteUrl: string; languageCode?: string }) {
    return this.call("POST", `${GSC_V1}/urlInspection/index:inspect`, body);
  }

  // ---- Indexing API ----
  indexingPublish(url: string, type: "URL_UPDATED" | "URL_DELETED") {
    return this.call("POST", `${INDEXING_BASE}/urlNotifications:publish`, { url, type });
  }
  indexingGetMetadata(url: string) {
    return this.call("GET", `${INDEXING_BASE}/urlNotifications/metadata?url=${enc(url)}`);
  }
}
