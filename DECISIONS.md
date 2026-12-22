# Decisions log

Each fork the builder hit, the option taken, and which way it erred. The rule throughout: take the conservative option and keep moving.

## Scope and naming

1. **One tool per API method, named `<engine>_<resource>_<method>`.** Google tools are `gsc_sites_list`, `gsc_sitemaps_submit` and so on, and Bing tools are `bing_` plus the snake_case method name (`GetUrlLinks` becomes `bing_get_url_links`). Some tools in the original plan were renamed or folded in:

   | Plan name | Built as |
   | --- | --- |
   | `gsc_list_sites` | `gsc_sites_list` |
   | `gsc_query_performance` | `gsc_search_analytics_query` |
   | `gsc_inspect_url` | `gsc_url_inspect` |
   | `gsc_list_sitemaps` | `gsc_sitemaps_list` |
   | `bing_list_sites` | `bing_get_user_sites` |
   | `bing_traffic_stats` | `bing_get_rank_and_traffic_stats` |
   | `bing_top_queries` | `bing_get_query_stats` |
   | `bing_top_pages` | `bing_get_page_stats` |
   | `bing_queries_for_page` | `bing_get_page_query_stats` |
   | `bing_pages_for_query` | `bing_get_query_page_stats` |
   | `bing_inspect_url` | `bing_get_url_info` |
   | `bing_crawl_stats` | `bing_get_crawl_stats` |
   | `bing_crawl_issues` | `bing_get_crawl_issues` |
   | `bing_list_sitemaps` | `bing_get_feeds` |

   `gsc_search_appearance`, the 7 analysis tools, `search_compare_engines`, `bing_connect`, `account_status` and `account_disconnect` keep their plan names.
2. **Retired methods are listed, not built**: Google's Mobile-Friendly Test API (shut down on 2023-12-01) and Bing's `GetDeepLink`, `GetDeepLinkAlgoUrls` and `UpdateDeepLink`, which Microsoft marks Obsolete. The coverage test treats them as accounted for.
3. **The Indexing API is one tool per method** (off by default since item 52). `gsc_indexing_publish` takes `type`, and `URL_DELETED` is refused unless `ENABLE_DESTRUCTIVE_TOOLS` is on. The tool is annotated as a write (not destructive), because its default type is `URL_UPDATED`. *Erred conservative*: the delete path is gated in code, not only by annotation.

## What counts as destructive (gated, off by default)

4. **More is classed destructive than literal deletes.** Gated together with every Remove* method, `gsc_sites_delete` and `gsc_sitemaps_delete`:
   - `bing_add_blocked_url`: hides URLs from Bing.
   - `bing_add_deep_link_block` and `bing_add_page_preview_block`: reduce how pages show.
   - `bing_submit_site_move`: a wrong move can drop a site.
   - `bing_add_site_roles`: grants another person access, which is an access change.

   *Erred conservative.*
5. **`account_disconnect` is annotated destructive but always registered.** It only deletes the caller's own data here, and the plan requires a one-call disconnect.
6. **Additive writes are registered normally, with `readOnlyHint: false`.** These are sitemap submit, site add, URL and content submission, fetch, verify, query parameters, crawl settings, country targeting and connected pages. `bing_save_crawl_settings` overwrites a setting, but it can be reversed by saving the old values, so it stays a write.

## Auth

7. **Sign-in asks only for `webmasters.readonly`, `openid` and `email`.** `webmasters` and `indexing` are requested through incremental consent (`include_granted_scopes=true`) the first time a tool needs them. The tool returns a one-time link (30 minutes) instead of failing. A scope upgrade must come from the same Google account (`sub` is checked).
8. **`prompt=consent` on every Google sign-in**, so Google always returns a refresh token. The cost is one extra click.
9. **Bing OAuth connects with `webmaster.read`**, and writes ask for `webmaster.manage`. An API key is treated as full access. API keys are entered on a server page, never in chat.
10. **Bing has no documented revoke endpoint.** Disconnect deletes the stored credential and tells the user to remove the app in Bing settings.
11. **Issued access tokens last 1 hour and refresh tokens rotate on every use** (90-day rolling window). The Omni connector returns the same token forever. Here the tokens are short-lived and rotating, because these tokens unlock third-party data. *Erred conservative.*
12. **Redirect URIs at registration**: https, http on localhost, or a native app scheme such as `cursor://`. `javascript:`, `data:` and `file:` are rejected.
13. **The ID token is decoded without signature verification.** It comes straight from Google's endpoint over TLS in the code exchange, which OpenID Connect Core 3.1.3.7 allows.

## Bing API details (verify on first live call)

14. **Parameter names** come from Microsoft's per-method reference pages. These enum and object values are passed through as given, because Microsoft does not publish their enum lists: `BlockReason`, `SiteMoveSettings`, `FilterProperties` and the country targeting `Type`. `BlockedUrl` is typed (`page` or `directory`, `cache_only` or `full_removal`), with values 0 and 1 matching Microsoft's sample.
15. **Host**: `https://www.bing.com/webmaster/api.svc/json`, the host Microsoft's OAuth docs use. *Erred to the documented host* over the commonly used `ssl.bing.com`.
16. **The API key is sent as the `apikey` query parameter.** The getting-access page does not say how to pass the key, and this is the convention used in practice. Not yet confirmed against the live API (no key was used in this build).
17. **Dates**: GET methods take `YYYY-MM-DD` in the query string (GetKeyword, GetRelatedKeywords). POST bodies use the WCF `/Date(ms)/` format. Responses are converted back to ISO-8601. Not yet confirmed live.
18. **`GetChildrenUrlInfo` is a POST** although its name starts with Get. Microsoft's page says so.
19. **Bing positions are shown as Bing reports them** (`avg_impression_position_as_reported`), without rescaling.

## Runtime

20. **The MCP transport is stateless Streamable HTTP**: each POST builds a server for that user. GET and DELETE return 405. This needs no sticky sessions, so it can scale to more replicas.
21. **Health has three states** (orchestrator ruling): `OK`, `EXPECTED_REAUTH` and `FAIL`.
    - `EXPECTED_REAUTH` only when the DB check passed and the canary refresh returned HTTP 400 with the OAuth `error` field exactly `invalid_grant`, parsed from a JSON body.
    - Everything else is `FAIL`: a 401 with `invalid_grant`, a non-JSON 400, an `error` that is not a string, timeouts, 5xx, empty rows, a missing canary, an unexpected throw.
    - HTTP is 200 for `OK` and `EXPECTED_REAUTH`, and 503 for `FAIL`. An uptime monitor on `/health` therefore pages only on `FAIL` as well.
    - `canary_last_refresh_ok_at` is stored in a new `health_state` table (migration 002, additive), so a stuck re-auth stays visible across restarts.
    - The health check refreshes directly, never through the cached access token. Each step has a timeout (`HEALTH_TIMEOUT_MS`).
    - `/livez` stays the Railway deploy probe.
22. **The alarm pages on `FAIL` only.** It posts a Slack-compatible `{"text"}` to `ALARM_WEBHOOK_URL` on the first `FAIL`, every 6 hours while failing, and once when `FAIL` clears. Without a webhook, the alert is logged at error level (`alarm_not_configured`). The drill (`POST /admin/fire-alarm`) runs the real check against a real unreachable database (a `pg` connection to 127.0.0.1 port 1, which is refused), so the `FAIL` it reports comes from a genuine failure, not a flag.
23. **The cache** is per-user LRU (200 entries per user, 2,000 users, 1-hour TTL). Only read tools are cached, and any write clears that user's cache. Nothing is persisted.
24. **The response cap**: tools return at most 1,000 rows and 200,000 characters. Totals always cover every row pulled. One pull is capped at `MAX_ROWS_PER_PULL` (default 100,000).

## Build and verification

25. **The real-data check was dropped** on the orchestrator's instruction. The OAuth file was never opened. The analysis math is validated on fixtures only. The first live check is DEPLOY.md section 5, step 2.
26. **Tests use pg-mem, not real Postgres.** No Docker and no local Postgres were available on this machine. The SQL is plain DDL and DML (no extensions). Migrations have not yet run against a real Postgres; that first happens on the Railway deploy.
27. **Engines**: the code targets Node 22 or newer (Docker uses `node:22-alpine`) and was developed on Node 24 with TypeScript 7.
28. **The repo is private** until the orchestrator reviews it. Visibility is never changed by the builder.
29. **Secret guard**: `npm run check:secrets` scans the index and the full history for credential file names and token patterns. It runs before every push.
30. **Jonathan sets his four variables on the service's Variables tab**, as Railway's docs show today. That tab only exists once the service exists, so the orchestrator first creates an empty `gsc-mcp` service and connects the repo after Jonathan's GitHub grant. *Erred to the documented path* over Shared Variables.
31. **`TOKEN_ENCRYPTION_KEY` is generated to the clipboard**, not with Railway's `${{secret()}}`. That function is documented only for templates, so it is not relied on in a service variable.
32. **The Bing live check is a separate script** (`npm run bing:live-check`). It reads the key or token from the environment and prints only statuses and counts. It is a post-deploy step, because no Bing credentials exist yet.
33. **Five unconfirmed UI labels in SETUP-GOOGLE-BING.md.** No source confirms them without logging in, so each is the best-evidence label:
    1. The Bing terms-accept button on the first API access visit. Microsoft's docs say only that the user accepts the Terms and Conditions; the button text is unknown, so the step says "Accept the API Terms and Conditions".
    2. Bing **Client ID**: the field label after selecting the registered OAuth client. The docs say "client ID", but no screenshot shows the view.
    3. Bing **Client Secret**: same source and the same gap as the Client ID.
    4. Google **Add to table** in Data Access, under Manually add scopes. Only a third-party guide (Edlink) names it.
    5. Railway **Add** in the New Variable form. Railway's docs name **New Variable** and **Deploy** but not the form's submit button.

    The Bing sign-in step tells him to use the account he already uses for Bing Webmaster Tools. If he has none, he signs in with his Google account.
34. **Bing connect links are bound to the owner's browser** (isolation audit, 2026-12-17). Before this, the `bing_connect` link was a bare capability: anyone who opened it could attach their own Bing key or account to the link owner's user. Now the link first sends the browser through Google sign-in with no extra scopes. Only the owner's Google `sub` gets a cookie, an HMAC over the link state and user id, and the key form and the Bing callback require it. *Erred to the safe side*: one extra Google sign-in click for the user.
35. **The canary lookup requires exactly one user with that email.** With duplicates, `findUserByEmail` returns nothing and health reports FAIL, instead of picking one row. *Erred to a loud failure* over a guess.
36. **The extra Google sign-in when connecting Bing is a deliberate trade.** It costs one visible consent, and it is what prevents the account-binding takeover found in the isolation audit (item 34). Do not remove it as friction.
37. **A security property that has not been attacked in a test is a hypothesis, however carefully it was designed.** The design was multi-tenant, but the connect flow was not. `test/isolation.test.ts` is what turns it into a measurement. It is never deleted or skipped.
38. **Canary resolution fails closed on ambiguity on purpose** (item 35). A health check reporting on the wrong account would lie in the reassuring direction.
39. **The MCP endpoint is `/gsc-mcp`** (Jonathan, 2026-12-17), because `api.getomnipresence.com/mcp` (the Omni product) was too similar. The public URL is `https://mcp.getomnipresence.com/gsc-mcp`. The path is one constant, `MCP_PATH` in `src/endpoint.ts`, and a test fails if any other source file spells it out. The Google and Bing redirect URIs (`/oauth/google/callback`, `/oauth/bing/callback`) did not change.
40. **The `/mcp` alias and cross-resource token acceptance have a written EXPIRY.**
    - *What they are*: `/mcp` serves the same handler as `/gsc-mcp`, with its own discovery document (`/.well-known/oauth-protected-resource/mcp`). A token issued for either resource URL is accepted on either path.
    - *Why they exist*: there were zero users at rename time, but any client added against `/mcp` before the rename should fail soft (keep working, get logged), not hard.
    - *The cost*: accepting both resources deliberately relaxes RFC 8707 resource-indicator binding. Before the rename, tokens were not bound to a resource at all; now the resource a grant was issued for is recorded (migration 003) and an unknown resource is refused with `invalid_target`, but the two known values are interchangeable.
    - *Why the alias discovery document names `/mcp`*: the MCP SDK rejects metadata whose `resource` is not a prefix of the URL the client connected to (`checkResourceAllowed`), so serving `/gsc-mcp` there would break exactly the stale clients the alias exists for. A test proves this both ways.
    - *Observability*: `legacy_mcp_path_hit` (method only) is logged on every alias request; `legacy_resource_token_accepted` (a 12-character hash of the client id, nothing else) is logged whenever a token bound to the old resource is accepted.
    - *Removal condition*: **Remove both once neither event has appeared in logs for one full refresh-token lifetime after launch.** That is 90 days at the default `REFRESH_TOKEN_TTL_SEC`. Removal is expected, not optional: delete `LEGACY_MCP_PATH`, its routes and discovery document, and make `requireBearer` refuse tokens whose resource is not `MCP_PATH`.
41. **Known risk, no action: the advertised name may sit next to Omni in client lists.** *Superseded by item 51.* The server then called itself by an Omnipresence-branded name, which could appear beside the existing "Omni" / "omnipresence" connector in a user's client. The brand decision is Jonathan's.
42. **The alias's own discovery document advertising `/mcp` is an SDK CONSTRAINT, not an inconsistency.** The MCP SDK's `checkResourceAllowed` rejects protected resource metadata whose `resource` is not a prefix of the URL the client connected to. So `/.well-known/oauth-protected-resource/mcp` must name `<base>/mcp`; advertising `/gsc-mcp` there would make every client on the alias fail sign-in. The proof is the test "discovery passes the MCP SDK's own resource check for both the endpoint and the alias" in `test/oauth.test.ts`, whose last assertion shows the SDK refusing the canonical document for an alias client. **Do not "fix" it.** It goes away only with the alias itself (item 40).
43. **`PUBLIC_BASE_URL` is fatal when unset** (startup error names it), like `DATABASE_URL`. The old localhost fallback failed silently: every redirect and discovery document would have pointed at localhost.
44. **Every running build reports its commit**: `RAILWAY_GIT_COMMIT_SHA` (or `"unknown"`) appears as `commit` in `/livez`, `/health` and the `server_started` line, so a deploy is verified against a SHA, not a version string that does not change.
45. **The base URL comes from `PUBLIC_BASE_URL`, never from the request's Host header. Deliberate.** It becomes the OAuth issuer, the discovery documents, the Google and Bing redirect URIs and every connect link. A Host-derived value is attacker-influenceable: a forged Host header (or a misconfigured proxy) could make the server advertise a foreign issuer and redirect targets. The cost is that a domain move needs the ordered cutover in DEPLOY.md (callbacks first, then DNS, then the variable) and existing clients must reconnect. Do not switch to `req.host`.
46. **Redirect URIs are registered for the host the service actually runs on** (2026-12-17). SETUP had Jonathan register only `mcp.getomnipresence.com` callbacks while the service ran on the Railway host, and Google returned `redirect_uri_mismatch`. That was a docs defect, not a code one. SETUP and DEPLOY now state the rule (`<PUBLIC_BASE_URL>/oauth/<provider>/callback`, exact match, no trailing slash, Google type Web application) and list both the Railway and the future URIs, and the `server_started` line prints both computed URIs. *Unconfirmed:* whether Bing's Register OAuth Client form accepts more than one redirect URI; the docs cover both cases.

## Consent, trial, limits and naming (2026-12-17)

47. **Our own consent page comes before Google** (security fix). Before, `GET /authorize` redirected straight to Google. Anyone can register a client with their own `redirect_uri`, so a phishing link showed a genuine Google consent screen and the code went to the attacker. Now `/authorize` validates as before, stores the request as kind `consent`, and renders a page naming the client (`client_name`, HTML-escaped; "An app that did not give its name" when absent) and the redirect host ("It will be sent to claude.ai"), with **Allow** and **Cancel**. Allow is a POST to `/authorize/consent`; only then is a separate `authorize` request created and the browser sent to Google with exactly the old URL. Cancel returns `access_denied` (with the client's `state`) to the registered redirect URI.
    - *CSRF*: the form token is an HMAC (key derived from `TOKEN_ENCRYPTION_KEY`, like the bind cookie) over the hashed consent state and a random per-browser nonce held in an HttpOnly `gmcp_csrf` cookie. A cross-site auto-submitted form carries no cookie, and a token copied from the attacker's own browser does not match the victim's nonce.
    - The page sends `X-Frame-Options: DENY` and `frame-ancestors 'none'` (no clickjacking) and `Cache-Control: no-store`. There is deliberately no `form-action` CSP: Chrome applies it to the redirect after the POST, which would block the hop to Google.
    - The proof is `test/consent.test.ts`, "isolation: an unapproved client never reaches the Google redirect". Like `test/isolation.test.ts` (item 37), it is never deleted or skipped.
48. **The Google callback for an MCP sign-in completes only in the browser that approved it.** A consent page alone is not enough: an attacker could approve their own request and send the victim the resulting Google link (the `state` in it is a bearer capability). So the response that redirects to Google also sets an HttpOnly cookie `gmcp_flow_<hash prefix>` holding an HMAC of that state (15 minutes), and the callback refuses an `authorize` state without it, before any code exchange. The pending `consent` state is never accepted at the callback either. *Erred to the safe side*: a user who switches browsers mid-sign-in has to start again.
49. **Remembered approval is per browser, per client and per redirect URI**, in one signed HttpOnly cookie (`gmcp_approved`, HMAC, up to 20 entries, 90 days). The brief said per client_id; keying on the redirect URI too stops a client registered with two redirect URIs from getting approval on the honest one and then skipping the page for the other. *Erred conservative.* A tampered cookie is ignored, not trusted.
50. **The Omnipresence trial box is opt-in and fire-and-forget.**
    - Shown only when `OMNI_TRIAL_URL` and `OMNI_TRIAL_SECRET` are both set, unticked by default; a forged `omni_trial=on` is ignored when the feature is off. The tick time is stored on the `authorize` request (`trial_terms_accepted_at`, migration 004, additive).
    - After a successful sign-in whose ID token has `email_verified` true, the callback POSTs `{email, name, google_sub, source: "gsc-bing-mcp", terms_accepted_at}` with `Authorization: Bearer <secret>`, without awaiting it. A 5-second timeout aborts it. Failures never block the MCP connection.
    - Logs carry only `omni_trial_result` with `ok`, `http_status` and the response `status` word (`trial_started`, `existing_user`, `not_eligible`, or `unknown`, `timeout`, `network_error`). Never the email, name or subject.
    - *`name` is usually null.* Sign-in asks only for `openid` and `email` (item 7), so Google does not put a name in the ID token. Adding the `profile` scope would change the Google consent screen for everyone, which the brief ruled out ("continues to Google exactly as today"). The endpoint accepts `null`.
    - It runs only for the first MCP sign-in (`authorize`), never on scope upgrades or Bing binding. Remembered approvals skip the page and therefore never start a trial.
    - Disclosed in PRIVACY.md. A possible Google verification question, noted in GOOGLE-VERIFICATION.md.
51. **The product is named "GSC Bing MCP"** (Jonathan, 2026-12-17), exactly that: spaces, no hyphens, in every display use. That covers the MCP server name (`SERVER_NAME` in `src/tools/registry.ts`), the default `BRAND_NAME` (page titles, the consent page, alarms), and every doc. There is no "Omni" or "Omnipresence" in it; "Hosted by Omnipresence" credit lines stay where they are attribution. Identifiers that are not the display name do not change: the repo `gsc-mcp`, the `/gsc-mcp` path, the `gsc-bing-mcp` trial source id and CLI connector keys. The Google Cloud consent-screen app name is set in Google's console, not in code, and will also be "GSC Bing MCP" (Jonathan's call). Risk: Google forbids its product names and marks in app names, and "GSC" may draw a verification rejection.
52. **The Indexing API is off on the hosted server.** `ENABLE_INDEXING_API` (default false) gates both Indexing tools: when off they are not registered, `Providers.google` refuses the `indexing` level, and `/connect/google` refuses an `indexing` upgrade link, so the scope is never requested. Reason: Google limits the API to JobPosting and BroadcastEvent pages, and a sensitive scope nobody can use complicates verification. Self-hosters can turn it on. The README lists the two tools in their own "self-host only" table, generated like the rest.
53. **Per-IP rate limits on `/register`, `/authorize`, the consent POST and `/token`** (in-memory token buckets, 429 JSON with `Retry-After`).
    - Limits (burst, per minute): register 60 and 120, authorize 30 and 60, consent 20 and 20, token 300 and 600. `/register` and `/token` are generous because MCP client back ends (claude.ai's servers, for one) call them from shared IPs; the browser-facing routes are tighter.
    - The IP comes from `X-Real-IP` (`CLIENT_IP_HEADER`, default `x-real-ip`), measured live, not assumed. The first build keyed on the rightmost `X-Forwarded-For` entry, and a live burst of 24 consent POSTs from one machine never got a 429. A diagnostic (`forward_shape`, the first 5 requests after boot, address classes and per-process salted equality tags only, never an address) showed why: Railway's edge rewrites `X-Forwarded-For` as `<client>, <edge node>` (a client-sent value was discarded, the count stayed 2), the edge node entry changes from request to request, and `X-Real-IP` equals the client entry. Behind proxied Cloudflare (domain cutover), set `CLIENT_IP_HEADER=cf-connecting-ip`; with no proxy at all, set it empty to use the socket address.
    - A forged header can at worst give a caller a fresh bucket; it never grants access. Buckets are per replica and reset on restart. Acceptable for abuse control. The map is capped at 50,000 keys (least recently used evicted).
54. **Housekeeping prune, at boot and hourly** (`src/prune.ts`): deletes `auth_requests` and `auth_codes` that are expired or used, and `access_tokens` rows that expired or were revoked more than a day ago. None of them can authorize anything any more: a deleted code or refresh token fails exactly as a used one did. Migration 004 is only for the trial opt-in column (additive); the prune needed none.
55. **The Omnipresence pointer is static text.** `account_status` carries one `ai_visibility` line pointing at `https://api.getomnipresence.com/mcp`, and the read-only `omnipresence_ai_visibility` tool returns the offer, what Omnipresence does and the connect URL. Neither makes a network call or touches user data, and nothing from Search Console or Bing is shared with Omnipresence.
56. **`bing_get_site_moves` reports a Bing 404 as no site moves** (2026-12-17). In the first live Bing run, 27 of 28 read tools passed and this one got HTTP 404, although the call matches Microsoft's documented signature (WebGet, `siteUrl`, not marked obsolete). Bing appears to answer 404 when a site has no moves, so the tool returns an empty list with a note instead of an error. Only this tool does it (`emptyOn404` on its spec); every other tool still surfaces a 404 as an error, and a test proves both.
57. **Renamed "GSC Bing MCP by Omnipresence"** (Jonathan, 2026-12-22), replacing the name-only rule in 51. Anthropic's directory review (2026-12-19) flagged that a name built on Google's and Microsoft's products does not say who makes it, and offered "by <maker>" or "Unofficial". `SERVER_NAME` and the default `BRAND_NAME` carry it; the README opens by saying Omnipresence makes it and Google and Microsoft do not. The plugin manifest name is `omnipresence-gsc-bing`. Identifiers that are not the display name still do not change.
58. **Promotion lives only in the labelled tool** (Jonathan, 2026-12-22), replacing the `account_status` half of 55. The same review flagged a promo line in ordinary results that the listing did not disclose. `account_status` no longer carries `ai_visibility`; `omnipresence_ai_visibility` remains, its description starts "Promotion:", its result carries a `disclosure` field, and the README says so.
59. **No promotion in any tool, and renamed "GSC Bing MCP (Unofficial)"** (Jonathan, 2026-12-22), replacing 58 and the name in 57. The directory review flagged the promotion again even with the "Promotion:" label and README note, and the directory prohibits promoted content, so `omnipresence_ai_visibility` is removed. Jonathan renamed the listing "GSC Bing MCP (Unofficial)" so the name no longer leans on the Omnipresence brand; `SERVER_NAME` and the default `BRAND_NAME` match it, and the README still says Omnipresence makes it. The opt-in trial box on the consent page (50) is unchanged: it is not in any tool result.
