# GSC Bing MCP: a free, open-source Google Search Console and Bing Webmaster Tools MCP server

**GSC Bing MCP** is a free MCP server that connects Google Search Console and Bing Webmaster Tools to Claude, ChatGPT, Cursor, VS Code and any other Model Context Protocol client. Ask SEO questions in plain language: striking-distance keywords, content decay, cannibalization, brand vs non-brand traffic, Google vs Bing for a page, URL inspection, sitemaps and more.

It covers **every method** of the Search Console API and the Bing Webmaster Tools API (and the Google Indexing API when you self-host), plus server-side analysis tools that return answers instead of 25,000-row dumps.

**Free and open source, two ways to run it:**

1. **Use the hosted server.** Free, run by [Omnipresence](https://getomnipresence.com). Paste `https://mcp.getomnipresence.com/gsc-mcp` into your assistant and sign in with Google. No Google Cloud project, no API keys. See [Use the hosted server](#use-the-hosted-server).
2. **Host your own.** Same code, your own Google and Bing apps, your own database and logs. See [Self-host](#self-host).

MIT licensed. See [LICENSE](LICENSE). This repository is the open-source code of the hosted server at `https://mcp.getomnipresence.com/gsc-mcp`.

## Who makes it, and what it can do in your name

- **Made by Omnipresence.** It is not made, endorsed or run by Google or Microsoft. Google Search Console and Bing Webmaster Tools are their products; this server connects to them through their public APIs, with your permission.
- **What it can do in your name.** Most tools only read your data. The tools below act on your Google or Bing account. Clients mark them as needing approval, so your assistant asks you before each call.
  - **Submit and publish:** submit sitemaps and feeds to Google and Bing, submit URLs and page content to Bing for crawling, and ask Bingbot to fetch a URL now.
  - **Change settings:** add a site or Search Console property, ask Bing to check a site's verification, and change Bing crawl settings, URL parameters, country targeting and connected pages.
  - **Delete, block and change access (self-host only):** remove sites, properties, sitemaps and feeds, block URLs or previews from Bing results, grant or remove another person's access to a Bing site, and tell Bing a site has moved. These are off on the hosted server.
  - **Delete your own data here:** `account_disconnect` revokes this server's Google access and deletes your stored credentials and your account on this server.
  - **Send your name and email to Omnipresence, only if you opt in:** the hosted consent page has an optional, unticked box to start an Omnipresence trial. Tick it and your Google email and name are sent to Omnipresence to create that account. Leave it and nothing is sent.
  - It never pays for anything, and it never sends email or messages for you.
- **Promotion.** One tool, `omnipresence_ai_visibility`, promotes Omnipresence's paid product (AI search visibility tracking, free 7-day trial, no card), and its result says it is a promotion. No other tool result carries promotion, and nothing from Search Console or Bing is shared with Omnipresence.

## Contents

- [Who makes it, and what it can do in your name](#who-makes-it-and-what-it-can-do-in-your-name)
- [What it does](#what-it-does)
- [Use the hosted server](#use-the-hosted-server)
- [Connect Bing Webmaster Tools](#connect-bing-webmaster-tools)
- [Tools](#tools)
- [Example prompts](#example-prompts)
- [How access works](#how-access-works)
- [Self-host](#self-host)
- [Privacy and security](#privacy-and-security)
- [FAQ](#faq)
- [Development](#development)
- [License](#license)

## What it does

- **Google Search Console MCP**: search analytics with every dimension, filter and regex, search types including Discover and Google News, fresh data (`dataState=all`), URL inspection, sitemaps and property management.
- **Bing Webmaster Tools MCP**: traffic, queries, pages, keyword research, crawl stats and issues, inbound links, URL and content submission (single and batch), sitemaps, blocked URLs and more. All 59 current Bing API methods.
- **SEO analysis tools** that run on the server across every row: `gsc_striking_distance`, `gsc_ctr_outliers`, `gsc_content_decay`, `gsc_compare_periods`, `gsc_cannibalization`, `gsc_brand_split`, `gsc_new_and_lost_queries`, `gsc_search_appearance`.
- **Cross-engine**: `search_compare_engines` puts Google and Bing side by side for one page or query.
- **Full pagination**: Search Analytics pulls page through 25,000 rows a call and aggregate server-side, so totals cover all your data.
- **Any MCP client**: spec-compliant OAuth 2.1 with dynamic client registration and PKCE. No API keys to paste, no fixed callback port.
- **Safe by default**: sign-in asks for read-only Search Console access. Write tools ask for more only when you first use one. Destructive tools are off on the hosted server.
- **Your data stays yours**: credentials are encrypted with AES-256-GCM, logs never contain tokens or query data, and one call (`account_disconnect`) revokes access and deletes everything.

## Use the hosted server

Free. No Google Cloud project, no API keys, no Omnipresence account needed.

Server URL: **`https://mcp.getomnipresence.com/gsc-mcp`**

Add it to your assistant, then click **Allow** on the server's consent page and sign in with the Google account that has your Search Console properties.

### Claude (claude.ai and Claude Desktop)

1. Click **Customize**, then **Connectors**.
2. Click **+ Add**, then **Add custom connector**.
3. Name it `GSC Bing MCP`, paste the server URL, and click **Add**.
4. Click **Connect**. On the consent page, click **Allow**, then sign in with Google.
5. In a chat, switch the connector on under **+**, then **Connectors**.

### Claude Code

```bash
claude mcp add --transport http --scope user gsc-bing-mcp https://mcp.getomnipresence.com/gsc-mcp
```

Then start `claude`, run `/mcp`, pick `gsc-bing-mcp`, and sign in.

### ChatGPT

1. On chatgpt.com, go to **Plugins**, click **+**, then **Add custom MCP server**.
2. Name it `GSC Bing MCP`, paste the server URL under **Connection**, and choose **OAuth**.
3. Tick **I understand and want to continue**, click **Create as a plugin**, and sign in with Google.

Custom MCP servers need a ChatGPT Business, Enterprise or Edu workspace, or Pro.

### Cursor

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "gsc-bing-mcp": { "url": "https://mcp.getomnipresence.com/gsc-mcp" }
  }
}
```

Restart, then follow the sign-in prompt under the MCP settings.

### VS Code (GitHub Copilot)

Add to `.vscode/mcp.json`, or run **MCP: Add Server**, pick **HTTP** and paste the URL:

```json
{
  "servers": {
    "gsc-bing-mcp": { "type": "http", "url": "https://mcp.getomnipresence.com/gsc-mcp" }
  }
}
```

### Any other MCP client

Use the Streamable HTTP transport with the server URL. The client discovers the authorization server from `/.well-known/oauth-protected-resource` and registers itself through `/register`.

Step-by-step guides with screenshots: [getomnipresence.com/docs/gsc-bing-mcp](https://getomnipresence.com/docs/gsc-bing-mcp).

## Connect Bing Webmaster Tools

Ask your assistant to "connect Bing". The `bing_connect` tool returns a link that stays valid for 30 minutes. It first confirms you with a quick Google sign-in (the same account), then you can either:

- **Sign in with Microsoft** (OAuth, read-only by default), or
- **Paste a Bing API key** (Bing Webmaster Tools, Settings, API access, API Key). The key goes straight to the server over HTTPS and is stored encrypted. Never paste a key into the chat.

## Tools

Every tool name, what it does and its parameters. This section is generated from the tool registry (`npm run readme`), and a test fails if it drifts from the code.

<!-- TOOLS:START (generated by npm run readme; do not edit by hand) -->

**84 tools**: 51 read-only, 15 write, 16 destructive, and 2 Indexing API tools that are off on the hosted server.

### Read-only tools

Marked `readOnlyHint: true`, so clients can run them without asking. Results are cached per user for one hour.

| Tool | What it does | Parameters (`?` = optional) |
| --- | --- | --- |
| `gsc_striking_distance` | Query and page pairs ranking just off the top spots (default positions 4 to 20) with real impressions, ranked by the extra clicks they would earn at the target position. The fastest wins in SEO. | `site_url`, `start_date?`, `end_date?`, `min_position?`, `max_position?`, `min_impressions?`, `target_position?`, `limit?` |
| `gsc_ctr_outliers` | Queries whose click-through rate is far below (or above) what the site normally gets at that position. Underperformers usually need a better title or snippet. Uses the site's own CTR curve, falling back to an industry curve. | `site_url`, `start_date?`, `end_date?`, `min_impressions?`, `threshold?`, `limit?` |
| `gsc_content_decay` | Pages that lost clicks against the previous period (or last year), with clicks lost, position and impression change and a likely cause. Use it to pick refresh candidates. | `site_url`, `start_date?`, `end_date?`, `compare?`, `min_prior_clicks?`, `min_drop_pct?`, `limit?` |
| `gsc_compare_periods` | Compares totals and per-dimension clicks, impressions and position between two periods, returning the top gainers and losers. Default: last 28 days against the 28 days before. | `site_url`, `start_date?`, `end_date?`, `dimension?`, `compare?`, `prior_start_date?`, `prior_end_date?`, `search_type?`, `limit?` |
| `gsc_cannibalization` | Queries where two or more of your pages each take a meaningful share of impressions, so they compete with each other. Returns each query with its competing pages. | `site_url`, `start_date?`, `end_date?`, `min_impressions?`, `min_share?`, `limit?` |
| `gsc_brand_split` | Splits clicks and impressions into brand and non-brand queries, and reports the anonymized share Google hides. Pass brand terms (any spelling variants) or a regex. | `site_url`, `start_date?`, `end_date?`, `brand_terms?`, `brand_regex?` |
| `gsc_new_and_lost_queries` | Queries (or pages) that started getting impressions this period, and ones that stopped, compared with the previous period or last year. | `site_url`, `start_date?`, `end_date?`, `dimension?`, `compare?`, `min_impressions?`, `limit?` |
| `gsc_search_appearance` | Clicks and impressions by search appearance (rich results, AMP, video, FAQ and so on), optionally for one page or query. | `site_url`, `start_date?`, `end_date?`, `page?`, `query?`, `search_type?` |
| `gsc_sites_list` | Lists every Search Console property the signed-in Google account can access, with its permission level. | none |
| `gsc_sites_get` | Returns one property and your permission level on it. | `site_url` |
| `gsc_sitemaps_list` | Lists sitemaps submitted for a property (or inside a sitemap index), with last download, errors, warnings and indexed counts. | `site_url`, `sitemap_index?` |
| `gsc_sitemaps_get` | Returns status details for one submitted sitemap. | `site_url`, `feedpath` |
| `gsc_search_analytics_query` | Search Analytics with any dimensions, filters (including regex), search type (web, image, video, news, discover, googleNews) and data state. Pages through every row server-side (25,000 per call), then returns totals plus the top rows, so you get answers without 25k-row dumps. | `site_url`, `start_date?`, `end_date?`, `dimensions?`, `search_type?`, `filters?`, `aggregation_type?`, `data_state?`, `sort_by?`, `row_limit?` |
| `gsc_url_inspect` | URL Inspection: index status, coverage, last crawl, canonical (Google vs user), robots, mobile usability and rich results for one URL in a property. | `site_url`, `url`, `language_code?` |
| `search_compare_engines` | Puts Google (Search Console) and Bing (Webmaster Tools) side by side for one page or one query over the same dates: clicks, impressions, CTR, position and the top queries (for a page) or pages (for a query) on each engine. | `site_url`, `bing_site_url?`, `page?`, `query?`, `start_date?`, `end_date?` |
| `bing_get_user_sites` | Lists every site in your Bing Webmaster Tools account with verification status. | none |
| `bing_get_site_roles` | Lists users delegated access to a site and their roles. | `site_url`, `include_all_subdomains?` |
| `bing_get_site_moves` | Lists site moves (domain or URL migrations) submitted for a site. | `site_url` |
| `bing_get_rank_and_traffic_stats` | Daily clicks and impressions for the whole site (about the last 6 months). | `site_url` |
| `bing_get_query_stats` | Top search queries for the site with clicks, impressions and average click and impression position. | `site_url` |
| `bing_get_page_stats` | Top pages for the site with clicks, impressions and positions. | `site_url` |
| `bing_get_page_query_stats` | Queries that drove traffic to one page. | `site_url`, `page` |
| `bing_get_query_page_stats` | Pages that received traffic for one query. | `site_url`, `query` |
| `bing_get_query_page_detail_stats` | Daily stats for one query on one page. | `site_url`, `query`, `page` |
| `bing_get_query_traffic_stats` | Daily clicks and impressions for one query. | `site_url`, `query` |
| `bing_get_keyword` | Keyword research: Bing search impressions for a keyword over a period. | `q`, `country`, `language`, `start_date`, `end_date` |
| `bing_get_keyword_stats` | Keyword research: historical weekly impressions for a keyword. | `q`, `country`, `language` |
| `bing_get_related_keywords` | Keyword research: related keywords with impressions for a period. | `q`, `country`, `language`, `start_date`, `end_date` |
| `bing_get_url_info` | Index details for one URL: HTTP status, crawl date, discovery date, size, anchor count. | `site_url`, `url` |
| `bing_get_url_traffic_info` | Clicks and impressions for one URL. | `site_url`, `url` |
| `bing_get_children_url_info` | Index details for URLs under a directory, with optional filters. | `site_url`, `url`, `page?`, `filter_properties?` |
| `bing_get_children_url_traffic_info` | Traffic for URLs under a directory. | `site_url`, `url`, `page?` |
| `bing_get_link_counts` | Site pages that have inbound links, with link counts. | `site_url`, `page?` |
| `bing_get_url_links` | Inbound links (source URL and anchor text) for one page. | `site_url`, `link`, `page?` |
| `bing_get_connected_pages` | Lists pages (for example social profiles) connected to the site. | `site_url` |
| `bing_get_crawl_stats` | Daily crawl statistics: pages crawled, crawl errors, in index, blocked by robots, HTTP code counts. | `site_url` |
| `bing_get_crawl_issues` | URLs with crawl issues and the issue type. | `site_url` |
| `bing_get_crawl_settings` | Crawl rate settings (24 hourly values) and crawl boost state. | `site_url` |
| `bing_get_fetched_urls` | URLs fetched with bing_fetch_url. | `site_url` |
| `bing_get_fetched_url_details` | The HTTP response Bingbot got for a URL fetched with bing_fetch_url. | `site_url`, `url` |
| `bing_get_url_submission_quota` | Remaining daily and monthly URL submission quota. | `site_url` |
| `bing_get_content_submission_quota` | Remaining content submission quota. | `site_url` |
| `bing_get_feeds` | Top-level sitemaps and feeds submitted for the site, with status and URL counts. | `site_url` |
| `bing_get_feed_details` | Child sitemaps of a sitemap index. | `site_url`, `feed_url` |
| `bing_get_blocked_urls` | Pages and directories blocked from Bing results. | `site_url` |
| `bing_get_active_page_preview_blocks` | Pages whose rich previews (snippets) are blocked. | `site_url` |
| `bing_get_deep_link_blocks` | Sitelinks (deep links) blocked for the site. | `site_url` |
| `bing_get_query_parameters` | URL normalization (ignored query parameter) settings. | `site_url` |
| `bing_get_country_region_settings` | Country or region targeting settings. | `site_url` |
| `account_status` | Shows which accounts are connected (Google, Bing), which access levels were granted (read, write, and indexing where the server offers it), and whether destructive tools are enabled on this server. | none |
| `omnipresence_ai_visibility` | Promotion: describes Omnipresence, the paid product made by the makers of this server, which tracks whether ChatGPT, Claude, Gemini and Perplexity mention your site (free 7-day trial, no card). Returns its connect URL. Makes no network calls. Only call it when the user asks about AI search visibility. | none |

### Write tools

Marked `readOnlyHint: false`, so clients put them under "Needs approval". Google write tools ask for the full `webmasters` scope (or `indexing`) the first time you use one: the tool returns a one-time consent link. Bing write tools need `webmaster.manage` or an API key.

| Tool | What it does | Parameters (`?` = optional) |
| --- | --- | --- |
| `gsc_sites_add` | Adds a property to your Search Console account. It stays unverified until you verify ownership. Needs write access (you will get a re-consent link if you signed in read-only). | `site_url` |
| `gsc_sitemaps_submit` | Submits (or resubmits) a sitemap to Google for a property. Needs write access. | `site_url`, `feedpath` |
| `bing_add_site` | Adds a site to your Bing Webmaster Tools account (verify it afterwards with bing_verify_site). | `site_url` |
| `bing_verify_site` | Asks Bing to check the site's verification (meta tag, XML file or DNS) now. | `site_url` |
| `bing_add_connected_page` | Adds a page that links to your site (for example a social profile) as a connected page. | `site_url`, `master_url` |
| `bing_save_crawl_settings` | Overwrites crawl settings. Fetch the current ones with bing_get_crawl_settings, change them, and pass them back. | `site_url`, `crawl_settings` |
| `bing_fetch_url` | Asks Bingbot to fetch a URL now (see the result with bing_get_fetched_url_details). | `site_url`, `url` |
| `bing_submit_url` | Submits one URL for crawling. Counts against the daily URL submission quota. | `site_url`, `url` |
| `bing_submit_url_batch` | Submits up to 500 URLs for crawling in one call (within the daily quota). | `site_url`, `url_list` |
| `bing_submit_content` | Content Submission API: pushes a page's full HTTP response to Bing so it can index without crawling. | `site_url`, `url`, `http_message`, `structured_data?`, `dynamic_serving?` |
| `bing_submit_feed` | Submits a sitemap or feed. | `site_url`, `feed_url` |
| `bing_add_query_parameter` | Tells Bing to ignore a query parameter when normalizing URLs. | `site_url`, `query_parameter` |
| `bing_enable_disable_query_parameter` | Turns an existing URL normalization parameter on or off. | `site_url`, `query_parameter`, `is_enabled` |
| `bing_add_country_region_settings` | Targets a page, directory or domain at a country or region. | `site_url`, `settings` |
| `bing_connect` | Returns a link to connect Bing Webmaster Tools, either by signing in with Microsoft (OAuth) or by pasting a Bing API key on a secure page. Never paste an API key into the chat. | `access?` |

### Destructive tools

Marked `destructiveHint: true`. On the hosted server these are **off**: they are only registered when the server runs with `ENABLE_DESTRUCTIVE_TOOLS=true` (self-host). `account_disconnect` is always available because it only deletes your own data here.

| Tool | What it does | Parameters (`?` = optional) |
| --- | --- | --- |
| `gsc_sites_delete` | Removes a property from your Search Console account (for you only; other owners keep it). Destructive. Only available when the server runs with ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url` |
| `gsc_sitemaps_delete` | Deletes a sitemap from Search Console (Google may still know the URLs). Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `feedpath` |
| `bing_remove_site` | Removes a site from your Bing Webmaster Tools account. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url` |
| `bing_add_site_roles` | Grants another user access to a site (administrator, read-write or read-only). An access change, so it is gated with the destructive tools. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `delegated_url`, `user_email`, `authentication_code`, `is_administrator`, `is_read_only` |
| `bing_remove_site_role` | Removes a user's delegated access. Pass the role object exactly as returned by bing_get_site_roles. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `site_role` |
| `bing_submit_site_move` | Tells Bing a site moved to a new location. A wrong move can drop the old site from Bing, so this is treated as destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `settings` |
| `bing_remove_feed` | Removes a submitted sitemap or feed. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `feed_url` |
| `bing_add_blocked_url` | Blocks a page or directory from Bing results (removal request). Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `blocked_url` |
| `bing_remove_blocked_url` | Removes a block so the page or directory can appear again. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `blocked_url` |
| `bing_add_page_preview_block` | Blocks the rich preview for a page. Destructive (reduces how the page shows in Bing). Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `url`, `reason` |
| `bing_remove_page_preview_block` | Removes a page preview block. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `url` |
| `bing_add_deep_link_block` | Stops a page appearing as a sitelink under a search result. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `market`, `search_url`, `deep_link_url` |
| `bing_remove_deep_link_block` | Removes a deep link block. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `market`, `search_url`, `deep_link_url` |
| `bing_remove_query_parameter` | Deletes a URL normalization parameter. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `query_parameter` |
| `bing_remove_country_region_settings` | Removes a country or region targeting setting. Destructive. Only available when ENABLE_DESTRUCTIVE_TOOLS=true. | `site_url`, `settings` |
| `account_disconnect` | Revokes access at Google, deletes the stored Google and/or Bing credentials and, for google or all, deletes your account and every token this server issued (this ends the current connection). Bing has no revoke endpoint, so also remove the app in Bing Webmaster Tools settings if you used OAuth. | `provider` |

### Indexing API tools (self-host only)

Off on the hosted server: these tools are not registered and the `indexing` scope is never requested. Google limits the Indexing API to pages with JobPosting or BroadcastEvent (livestream) structured data. Self-hosters can turn them on with `ENABLE_INDEXING_API=true`.

| Tool | What it does | Parameters (`?` = optional) |
| --- | --- | --- |
| `gsc_indexing_publish` | Indexing API publish: tells Google a URL was updated (URL_UPDATED) or removed (URL_DELETED). Google only supports this for pages with JobPosting or BroadcastEvent (livestream) structured data. Needs the indexing scope (re-consent link if missing). URL_DELETED is only accepted when ENABLE_DESTRUCTIVE_TOOLS=true. | `url`, `type?` |
| `gsc_indexing_get_metadata` | Returns the latest Indexing API notifications Google received for a URL. Only meaningful for JobPosting or livestream pages. Needs the indexing scope. | `url` |

<!-- TOOLS:END -->

Retired upstream methods are listed in [`api-methods.json`](api-methods.json): Google's Mobile-Friendly Test API (shut down in December 2023) and three Bing deep link methods Microsoft marks obsolete.

## Example prompts

- "Show striking-distance keywords for sc-domain:example.com and group them by page."
- "Which pages lost the most clicks in the last 28 days compared with the previous 28, and why?"
- "Find keyword cannibalization on example.com and tell me which page should own each query."
- "What share of my clicks are brand searches? My brand is Acme, also spelled Akme."
- "Compare how /pricing performs on Google and Bing this month."
- "Inspect https://example.com/blog/post and tell me why it is not indexed."
- "Which queries have a CTR far below normal for their position? Suggest better titles."
- "Submit my new sitemap to Google and Bing." (asks for write access the first time)

## How access works

| Step | Google scope requested | When |
| --- | --- | --- |
| Sign in | `webmasters.readonly`, `openid`, `email` | Adding the connector |
| First Google write tool | `webmasters` (full) | When you first call a write tool such as `gsc_sitemaps_submit` |
| First Indexing API tool (self-host only) | `indexing` | Never on the hosted server. On a self-hosted server with `ENABLE_INDEXING_API=true`, when you first call `gsc_indexing_publish` or `gsc_indexing_get_metadata` |

Before Google, the server shows its own consent page. It names the app that asked (as the app registered itself) and the site its access will be sent to, for example "Claude wants to access your Search Console and Bing data. It will be sent to claude.ai". **Allow** continues to Google; **Cancel** tells the app you declined. Only allow it if you just added the server in your own assistant: anyone can register an app, so a link someone sends you may point somewhere else. The browser remembers your approval for that same app, so reconnecting skips the page.

The hosted consent page may also show an optional, unticked box to start a free 7-day Omnipresence trial. Nothing happens unless you tick it. If you do, after you sign in the server sends your Google email and name (when Google provides one) to Omnipresence to create that account. See the [privacy policy](PRIVACY.md).

When a tool needs a scope you have not granted, it does not fail silently. It returns a one-time consent link. Open it, approve, and run the request again. Read-only users never see the broader consent screen.

Bing works the same way: OAuth connects with `webmaster.read`, and write tools ask for `webmaster.manage`. An API key has full access.

The server is the OAuth 2.1 authorization server for your MCP client. It issues its own short-lived access tokens (1 hour, refresh tokens rotate on every use) and never gives your Google or Bing credentials to the client.

## Self-host

Self-hosting gives you your own Google OAuth app, your own database and your own logs. It is also how you turn on the destructive tools and the Indexing API tools. It is the one route that needs a Google Cloud project.

You need: a host that runs Docker or Node 22 with a public HTTPS address, a Postgres database, and a Google account. Decide your public address first (for example `https://mcp.example.com`). It is `PUBLIC_BASE_URL`, and your server URL is `<PUBLIC_BASE_URL>/gsc-mcp`. That is the URL you paste into your MCP client.

### 1. Google OAuth app

1. In the [Google Cloud Console](https://console.cloud.google.com/projectcreate), create a project.
2. Enable the [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com). Only if you will set `ENABLE_INDEXING_API=true`, also enable the Web Search Indexing API.
3. Open **Google Auth Platform**, click **Get started**, name the app, choose **External**, and add your contact email.
4. Under **Data Access**, add the scopes `openid`, `https://www.googleapis.com/auth/userinfo.email`, `https://www.googleapis.com/auth/webmasters.readonly` and `https://www.googleapis.com/auth/webmasters` (plus `https://www.googleapis.com/auth/indexing` if you turn the Indexing API on).
5. Under **Audience**, add yourself as a test user.
6. Under **Clients**, create a **Web application** client with the authorized redirect URI `<PUBLIC_BASE_URL>/oauth/google/callback`. It must match exactly: same scheme and host, no trailing slash. Copy the client ID and secret.

A new app starts in **Testing**: only listed test users (up to 100) can sign in, and Google expires their sign-ins after 7 days. Publish the app to remove the weekly expiry; until Google verifies it, users see an unverified-app warning and Google caps it at 100 new users.

### 2. Bing OAuth app (optional)

Without it, Bing connects by API key only. To offer Microsoft sign-in, open Bing Webmaster Tools, click the **Settings** gear, then **API access**, and on the **OAuth Client** row click **Register**. Use the redirect URI `<PUBLIC_BASE_URL>/oauth/bing/callback`, and copy the client ID and secret.

### 3. Database and encryption key

Create a Postgres database. Tables are created on boot. Generate the encryption key with `openssl rand -base64 32`. Set it once and never change it: a new key makes every stored credential unreadable.

### 4. Environment variables

| Name | Required | What it is |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. Tables are created on boot (additive migrations only). |
| `TOKEN_ENCRYPTION_KEY` | yes | 32 random bytes, base64 or hex. Encrypts stored Google and Bing credentials. Generate with `openssl rand -base64 32`. |
| `PUBLIC_BASE_URL` | yes | Public origin, for example `https://mcp.example.com`. Used for OAuth redirects and metadata. |
| `GOOGLE_CLIENT_ID` | yes | Google OAuth client (Web application). |
| `GOOGLE_CLIENT_SECRET` | yes | Google OAuth client secret. |
| `BING_CLIENT_ID` | no | Bing Webmaster OAuth app. Without it, Bing connects by API key only. |
| `BING_CLIENT_SECRET` | no | Bing Webmaster OAuth app secret. |
| `ENABLE_DESTRUCTIVE_TOOLS` | no | `true` registers delete and remove tools. Default off. |
| `ENABLE_INDEXING_API` | no | `true` registers the two Indexing API tools and lets them ask for the `indexing` scope. Default off. Google limits that API to JobPosting and BroadcastEvent pages. |
| `OMNI_TRIAL_URL`, `OMNI_TRIAL_SECRET` | no | Hosted server only: when both are set, the consent page offers the optional Omnipresence trial box. Leave unset when self-hosting. |
| `CLIENT_IP_HEADER` | no | Header your edge proxy sets to the client address, for per-IP rate limits. Default `x-real-ip` (Railway). Use `cf-connecting-ip` behind proxied Cloudflare, or empty for no proxy. |
| `ADMIN_TOKEN` | no | Bearer token for `POST /admin/fire-alarm`. |
| `ALARM_WEBHOOK_URL` | no | Slack-compatible webhook for health alarms. |
| `CANARY_USER_EMAIL` | no | Google account (signed in to this server) used by `/health`. |
| `CANARY_SITE_URL` | no | Search Console property the health check queries. |
| `HEALTH_INTERVAL_MIN` | no | Minutes between background health checks. Default 15. |
| `HEALTH_TIMEOUT_MS` | no | Timeout for each health check step. Default 15000. |
| `PORT` | no | Default 3000. |
| `ACCESS_TOKEN_TTL_SEC`, `REFRESH_TOKEN_TTL_SEC`, `CACHE_TTL_MS`, `MAX_ROWS_PER_PULL` | no | Tuning. |
| `BRAND_NAME` | no | Name shown on the server's pages and in alarms. Default `GSC Bing MCP`. |

### 5. Deploy

**Docker:**

```bash
git clone https://github.com/omnipresence-os/gsc-bing-mcp.git
cd gsc-mcp
docker build -t gsc-mcp .
docker run -p 3000:3000 --env-file .env gsc-mcp
```

**Railway:** create a project with a Postgres database, deploy this repository as a service, set the variables above (reference the database's `DATABASE_URL`), and add your domain. `railway.json` sets the Dockerfile build, the start command and the `/livez` probe.

### 6. Check it

`GET <PUBLIC_BASE_URL>/livez` returns `"ok": true`, and `GET <PUBLIC_BASE_URL>/.well-known/oauth-protected-resource/gsc-mcp` names `<PUBLIC_BASE_URL>/gsc-mcp` as its `resource`. Then add `<PUBLIC_BASE_URL>/gsc-mcp` to your assistant exactly as in [Use the hosted server](#use-the-hosted-server).

### Health and alarms

- `GET /livez`: the process and database are up (use for platform probes).
- `GET /health`: a real Google credential refresh for the canary account plus a real Search Analytics call on the canary property that must return rows. It reports `status`:
  - `OK` (HTTP 200): every check passed.
  - `EXPECTED_REAUTH` (HTTP 200): the database is fine and Google answered the refresh with exactly `400 invalid_grant` (for example the 7-day expiry of an unverified app). The canary must sign in again. This does not page.
  - `FAIL` (HTTP 503): anything else, including timeouts, 5xx, empty rows and unexpected errors.
  - The body also carries `canary_last_refresh_ok_at`, so a re-auth nobody fixes stays visible.
- The server runs the same check every `HEALTH_INTERVAL_MIN` minutes and posts to `ALARM_WEBHOOK_URL` on `FAIL` only: on the first failure, every 6 hours while it lasts, and once when it clears.
- `npm run alarm:fire` (or `POST /admin/fire-alarm` with `Authorization: Bearer $ADMIN_TOKEN`) runs the real health check against a database that is really unreachable. You can watch a genuine `FAIL` reach the alarm.
- `npm run bing:live-check` makes one real read-only Bing call chain with a key or token from the environment, and prints only statuses and row counts.

## Privacy and security

- Read-only by default. Write scopes are requested only when you use a write tool.
- Google and Bing credentials are encrypted at rest with AES-256-GCM. The key lives only in the server environment.
- Tokens issued to MCP clients are stored as SHA-256 hashes, expire after an hour, and refresh tokens rotate on every use.
- Logs record tool names, timings and error classes. They never record tokens, API keys, queries, URLs from your data, or results.
- Search data is cached in memory for up to one hour per user to stay inside API quotas. It is never written to disk or the database.
- `account_disconnect` revokes the Google grant and deletes your credentials, tokens and account row.
- The consent page shows which app is asking and where its access goes before Google sign-in, and the sign-in only completes in the browser that clicked Allow.
- The OAuth endpoints are rate limited per IP, and expired or used sign-in records are deleted every hour.
- The optional Omnipresence trial box is unticked by default. Your email and name go to Omnipresence only if you tick it.

Read the full [privacy policy](PRIVACY.md) and [security policy](SECURITY.md).

## FAQ

### What is a Search Console MCP server?

An MCP server exposes tools to AI assistants through the Model Context Protocol. A Search Console MCP server lets Claude, ChatGPT or Cursor query your Google Search Console data directly, so you can ask "which pages are decaying?" instead of exporting CSVs.

### How do I connect Google Search Console to Claude?

Add `https://mcp.getomnipresence.com/gsc-mcp` as a custom connector in Claude and sign in with Google. See [Use the hosted server](#use-the-hosted-server).

### Is there a Bing Webmaster Tools MCP server?

Yes, this is one. It covers all current Bing Webmaster API methods, connected by Microsoft sign-in or a Bing API key.

### Is it free?

Yes. The hosted server is free to use, and the code is MIT licensed, so you can also run your own copy at no cost beyond your own hosting.

### Do I need a Google Cloud project?

No, not for the hosted server. Self-hosters create their own OAuth client (see [Self-host](#self-host)).

### Can it change my Search Console settings?

Only if you approve it. Write tools are marked as needing approval in MCP clients, Google asks you for the broader scope the first time, and destructive tools (deleting properties or sitemaps, removing URLs from Bing) are off on the hosted server.

### How is this different from other Search Console MCP servers?

It is open source and self-hostable, documents every tool and parameter, covers every Search Console and Bing method (and the Indexing API when self-hosted), runs SEO analysis on the server across all rows, works with any MCP client through standard OAuth 2.1, and connects Bing without a short-lived pairing link.

### Which MCP clients work?

Any client that supports remote MCP servers with OAuth: Claude (web, desktop, Claude Code), ChatGPT developer mode, Cursor, VS Code, Windsurf, MCP Inspector and others.

### How fresh is the data?

Search Console data usually lags two to three days. Tools default to a range ending three days ago; pass `data_state: "all"` to `gsc_search_analytics_query` for the freshest numbers.

### How do I delete my data?

Ask your assistant to run `account_disconnect` with `provider: "all"`. It revokes the Google grant and deletes everything stored for you. You can also revoke access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Development

```bash
npm install
npm test             # unit tests, analysis fixtures, OAuth contract tests (pg-mem, mocked Google and Bing)
npm run typecheck
npm run readme       # regenerate the tool tables
npm run smoke        # boots the server on pg-mem and drives it with the MCP SDK client
npm run check:secrets
```

Project layout: `src/server.ts` (HTTP and MCP), `src/auth/` (OAuth server, Google, Bing, crypto), `src/tools/` (gsc, bing, analysis, cross-engine, account), `src/analysis/` (pure SEO math), `src/db/` (schema and migrations), `test/`.

### Releasing to the public repository

The hosted server deploys from a private repository. The public repository, [github.com/omnipresence-os/gsc-bing-mcp](https://github.com/omnipresence-os/gsc-bing-mcp), receives a copy of the tree for each release, never a push of history:

```bash
# from a clean checkout of the private repo, at the commit to release
npm ci && npm test && npm run check:secrets
git archive --format=tar HEAD | tar -x -C ../gsc-bing-mcp   # copy the tree only
cd ../gsc-bing-mcp
git add -A && git commit -m "Release <version>" && git push origin main
```

Run gitleaks on the public checkout before the push. Never add the private repo as a remote of the public one, and never push its branches there.

## License

MIT. See [LICENSE](LICENSE). Use the hosted server, fork it, or self-host it.
