# DEPLOY: GSC Bing MCP (gsc-mcp)

> **RAILWAY HAZARD, READ FIRST.** If your machine's default Railway link points at another project, a bare `railway up` from the wrong folder deploys into it, which is a production incident.
> Every Railway command must either pass `--project <project-id>` explicitly, or run from your `gsc-mcp` checkout freshly linked to that project **and** checked with `railway status` immediately before the command. **Never run a bare `railway up`.** This plan deploys from GitHub, so no `railway up` is needed at all.

Values never appear in this file. Only variable **names** do.

| Step | Who | Notes |
| --- | --- | --- |
| 1. Create the empty `gsc-mcp` service | Orchestrator | Before Jonathan starts, so his Variables tab exists |
| 2. GitHub grant, Google Cloud, Bing app, four variables | Jonathan | Follows [SETUP-GOOGLE-BING.md](SETUP-GOOGLE-BING.md) only |
| 3. Connect repo, remaining variables, domain, DNS | Orchestrator | |
| 4. Verify, then Jonathan signs in once | Both | SETUP step 9 |
| 5. Post-deploy checks, alarm drill, Bing live check | Orchestrator | |

Railway IDs:
- Project `gsc-mcp`: `<project-id>`
- Environment `production`: `<environment-id>`
- Postgres service: `<postgres-service-id>`
- Dashboard: `https://railway.com/project/<project-id>`

The hosted instance's IDs are kept out of this public file; read them from the Railway dashboard.

## 0. Safety check before any Railway command

```powershell
cd <your gsc-mcp checkout>
railway link --project <project-id> --environment <environment-id>
railway status   # must print Project: gsc-mcp, Environment: production. Stop if it names any other project.
```

Never run `railway variable list` (it prints values).

## 1. Orchestrator: create the empty service

Dashboard, **+ Create**, **Empty Service**. Rename it `gsc-mcp`. Do not attach a source yet: the GitHub grant comes from Jonathan in step 2.

## 2. Jonathan: SETUP-GOOGLE-BING.md

He grants the Railway App access to `boshify/gsc-mcp`, creates the Google Cloud project, consent screen and OAuth client, registers the Bing OAuth client, and sets these four variables on the `gsc-mcp` service:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `BING_CLIENT_ID`
- `BING_CLIENT_SECRET`

## 3. Orchestrator: source, variables, domain

### 3a. Connect the repo

Service **Settings**, **Source**, **Connect Repo**, `boshify/gsc-mcp`, branch `main`. Railway reads `railway.json`: Dockerfile build, `node dist/index.js`, deploy probe `/livez`. Pushing to `main` redeploys. Rollback: **Deployments**, the previous deployment, **Redeploy**.

### 3b. Remaining variables (names only)

Set these on the service's **Variables** tab, then click **Deploy** on the staged-changes banner. Paste secret values in the dashboard. Never put a value on a command line, in a file or in a log.

**Never regenerate TOKEN_ENCRYPTION_KEY. Every stored token becomes undecryptable and every user's connection is destroyed, with no error at the time.**

This is every variable the code reads (`src/config.ts`, `loadConfig`). Only the first three stop the server from starting; the startup error names the missing variable (`server_start_failed`, "DATABASE_URL is required", "TOKEN_ENCRYPTION_KEY is required" or "PUBLIC_BASE_URL is required"). Every other variable fails quietly, so check the "what breaks" column.

| Name | Required? | Value or source | What breaks without it |
| --- | --- | --- | --- |
| `DATABASE_URL` | REQUIRED | Reference `${{Postgres.DATABASE_URL}}` | Hard crash at startup: "DATABASE_URL is required". |
| `TOKEN_ENCRYPTION_KEY` | REQUIRED | 32 random bytes as 64 hex characters. Generate straight to the clipboard without printing: `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" \| Set-Clipboard`, then paste. Set once, never change. | Hard crash at startup: "TOKEN_ENCRYPTION_KEY is required" (or "must decode to exactly 32 bytes"). |
| `PUBLIC_BASE_URL` | REQUIRED | `https://mcp.getomnipresence.com` (no trailing slash) | Hard crash at startup: "PUBLIC_BASE_URL is required". It is fatal on purpose: a fallback to localhost would point every OAuth redirect, discovery document and connect link at localhost. |
| `GOOGLE_CLIENT_ID` | REQUIRED | Set by Jonathan (SETUP-GOOGLE-BING.md) | No crash. Sign-in fails with "Google sign-in is not configured on this server", so every Google tool and the Bing connect flow (which starts with Google sign-in) are unusable. |
| `GOOGLE_CLIENT_SECRET` | REQUIRED | Set by Jonathan | No crash. The Google code exchange and every token refresh fail, so sign-in and all Google tools fail. |
| `BING_CLIENT_ID` | OPTIONAL | Set by Jonathan | Bing OAuth connect is not offered. Users can still connect Bing with an API key. |
| `BING_CLIENT_SECRET` | OPTIONAL (REQUIRED if `BING_CLIENT_ID` is set) | Set by Jonathan | Bing OAuth code exchange and refresh fail. |
| `ADMIN_TOKEN` | OPTIONAL | `randomBytes(32).toString('base64url')`, generated the same way | `/admin/fire-alarm` always returns 401, so the alarm drill cannot run. |
| `CANARY_USER_EMAIL` | OPTIONAL, needed for OK | The operator's Google account (signs in at SETUP step 9) | Health never reaches OK: `/health` stays FAIL (503) with "canary not configured". |
| `CANARY_SITE_URL` | OPTIONAL, needed for OK | A Search Console property with traffic every day, in `sc-domain:` form | Same as `CANARY_USER_EMAIL`. |
| `ALARM_WEBHOOK_URL` | OPTIONAL, needed for alarms | A webhook that accepts a JSON POST of `{"text": "..."}` (Slack incoming webhook format) | No alarm ever fires. FAIL is visible only by polling `/health`. |
| `ENABLE_DESTRUCTIVE_TOOLS` | OPTIONAL | `false` (default off) | Default off: the 16 destructive tools are not registered. Set `true` only on purpose. |
| `HEALTH_INTERVAL_MIN` | OPTIONAL | Default `15` | Uses the default. |
| `HEALTH_TIMEOUT_MS` | OPTIONAL | Default `15000` | Uses the default. |
| `PORT` | OPTIONAL | Railway sets it; default `3000` | Uses the default. |
| `RAILWAY_GIT_COMMIT_SHA` | OPTIONAL | Railway sets it on Git deploys; never set it by hand | `commit` reads `"unknown"` in `/livez`, `/health` and the `server_started` line, so a deploy cannot be matched to a commit. |
| `ACCESS_TOKEN_TTL_SEC` | OPTIONAL | Default `3600` | Uses the default. |
| `REFRESH_TOKEN_TTL_SEC` | OPTIONAL | Default `7776000` (90 days) | Uses the default. |
| `CACHE_TTL_MS` | OPTIONAL | Default `3600000` (1 hour) | Uses the default. |
| `MAX_ROWS_PER_PULL` | OPTIONAL | Default `100000` | Uses the default. |
| `BRAND_NAME` | OPTIONAL | Default `GSC Bing MCP` | Uses the default (shown on pages and in alarm messages). Not set on the hosted service. |
| `ENABLE_INDEXING_API` | OPTIONAL | `false` (default off) | Default off: the two Indexing API tools are not registered and the `indexing` scope is never requested. Leave off on the hosted server (DECISIONS 52). |
| `OMNI_TRIAL_URL` | OPTIONAL | `https://getomnipresence.com/api/internal/partner-trial` | Without it (or without `OMNI_TRIAL_SECRET`), the consent page shows no trial box and nothing is ever sent to Omnipresence. |
| `OMNI_TRIAL_SECRET` | OPTIONAL | Shared bearer secret issued by Omnipresence. Set with `railway variable set OMNI_TRIAL_SECRET --stdin --skip-deploys -s <service>` so it never appears on a command line | Same as `OMNI_TRIAL_URL`. A wrong value shows up only as `omni_trial_result` with `http_status: 401` in the logs. |
| `CLIENT_IP_HEADER` | OPTIONAL | Default `x-real-ip` (set by Railway's edge). Set `cf-connecting-ip` after the cutover if Cloudflare is proxied in front | Per-IP rate limits key on the wrong address: behind proxied Cloudflare, `x-real-ip` would be a Cloudflare node, so buckets are per node, not per user. |

### 3c. Domain and DNS

The service runs today on `https://gsc-mcp-production-3c191a3a.up.railway.app`. Moving it to `mcp.getomnipresence.com` follows the **Domain cutover** checklist below, in order.

### Redirect URIs: the rule

Register callbacks for the host the service **actually** runs on: `<PUBLIC_BASE_URL>/oauth/google/callback` and `<PUBLIC_BASE_URL>/oauth/bing/callback`. They must match `PUBLIC_BASE_URL` exactly (same scheme and host, no trailing slash), and the Google client type must be **Web application**. For the hosted instance:

| Provider | Now (Railway host) | After cutover |
| --- | --- | --- |
| Google | `https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/google/callback` | `https://mcp.getomnipresence.com/oauth/google/callback` |
| Bing | `https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/bing/callback` | `https://mcp.getomnipresence.com/oauth/bing/callback` |

The `server_started` log line prints `google_redirect_uri` and `bing_redirect_uri` as the server computes them, so a mismatch can be read from the logs.

**Why the base URL comes from `PUBLIC_BASE_URL`, not the request's Host header:** the base URL becomes the OAuth issuer, the discovery documents, the redirect URIs and every connect link. A Host-header-derived value would let anyone who can send a request with a forged Host (or a misbehaving proxy) make the server advertise an attacker's issuer and redirect targets. A fixed, configured value cannot be steered by a request (DECISIONS 45).

### Domain cutover

Do these in order. Each step is reversible until step 6.

1. **Add the new-domain callbacks**, `https://mcp.getomnipresence.com/oauth/google/callback` in the Google client and `https://mcp.getomnipresence.com/oauth/bing/callback` in the Bing OAuth client, **keeping the old Railway ones**. If the Bing form takes only one redirect URI, change it at step 3 instead: Bing OAuth connect is down between steps 3 and 4, and the Bing API-key path is unaffected.
2. **DNS and the Railway custom domain go live.** Service **Settings**, **Networking**, **Custom Domain**: `mcp.getomnipresence.com`, port `3000`; Railway shows a CNAME target. Cloudflare: a **proxied** CNAME `mcp` pointing at that target, SSL mode Full or Full (strict). Do not touch mail or verification records. Audit Cloudflare Workers and Worker routes on this touch, and confirm nothing routes `mcp.getomnipresence.com`.
3. **Change `PUBLIC_BASE_URL`** to `https://mcp.getomnipresence.com` (no trailing slash) on the service's **Variables** tab, and deploy.
4. **Verify** against the new host: `/livez` shows the expected `commit`; `/.well-known/oauth-authorization-server` shows `"issuer": "https://mcp.getomnipresence.com"`; `/.well-known/oauth-protected-resource/gsc-mcp` shows `"resource": "https://mcp.getomnipresence.com/gsc-mcp"`; the `server_started` line shows the new redirect URIs; and a real Google sign-in through a freshly added connector works.
5. **Existing MCP clients must reconnect** with `https://mcp.getomnipresence.com/gsc-mcp`. The issuer changed, so their stored tokens and discovery belong to the old host. Jonathan re-adds his connector (SETUP step 9 with the new URL).
6. **Only then remove the old Railway callbacks** from the Google and Bing consoles.

## 4. Verify before Jonathan signs in

Replace `https://mcp.getomnipresence.com` below with the current `PUBLIC_BASE_URL` (today, the Railway host).

```bash
curl -s https://mcp.getomnipresence.com/livez
curl -s https://mcp.getomnipresence.com/.well-known/oauth-authorization-server
curl -s https://mcp.getomnipresence.com/.well-known/oauth-protected-resource/gsc-mcp   # resource must be https://mcp.getomnipresence.com/gsc-mcp
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://mcp.getomnipresence.com/gsc-mcp   # expect 401
curl -s https://mcp.getomnipresence.com/health   # expect 503 with status FAIL: the canary has not signed in yet
```

Open `/privacy` and `/terms`: both must render. Then tell Jonathan to do SETUP step 9.

## 5. Post-deploy checks

1. **Health**: `GET /health` returns 200 with `"status": "OK"` and `canary_search_analytics.rows > 0`.
2. **Real data**: in Claude, "striking-distance queries for sc-domain:<a property you own>". Compare the top rows with a direct Search Console pull for the same dates.
3. **Alarm drill (FAIL path)**: with `GSC_MCP_URL=https://mcp.getomnipresence.com` and `ADMIN_TOKEN` in the environment of the shell (never echoed), run `npm run alarm:fire`. The server runs the real health check against a database that is really unreachable. That is a FAIL, and it goes through the real alarm path. Confirm that a message starting `health check FAILED: ALARM DRILL (database unreachable)` arrives in the alarm channel.
4. **Bing live check**: one real read against a real property, before Bing is called testable. In a shell, set `BING_API_KEY` (from Bing Webmaster Tools, **Settings**, **API access**, **API Key**) in the environment without echoing it, then run `npm run bing:live-check`. It prints only HTTP statuses and row counts. Pass: `GetUserSites: HTTP 200, sites: N` with N > 0, then `GetQueryStats (first site): HTTP 200, rows: M`. To test OAuth instead, set `BING_ACCESS_TOKEN`. If the documented host fails, rerun with `BING_API_BASE=https://ssl.bing.com/webmaster/api.svc/json` and record which host worked in DECISIONS.md.
5. **Bing through the server**: in Claude, "connect Bing", open the link, sign in, then run `search_compare_engines` for one page.
6. **Disconnect** on a throwaway Google account: `account_disconnect` with `provider: "all"`. Confirm its rows are gone and the grant is gone at https://myaccount.google.com/permissions.

## Health states

`GET /health` always reports one of three states in `status`:

| Status | Meaning | HTTP | Pages? |
| --- | --- | --- | --- |
| `OK` | DB answered, the canary's Google refresh succeeded, and a real Search Analytics call returned rows | 200 | no |
| `EXPECTED_REAUTH` | DB answered, and the canary refresh returned HTTP 400 with OAuth error exactly `invalid_grant`. This is the Testing-mode 7-day expiry: the canary must sign in again (SETUP step 9) | 200 | no |
| `FAIL` | Anything else: DB down, timeout, any 5xx, a 400 or 401 that is not exactly `invalid_grant`, an unreadable error body, empty rows, a bad query, a missing or never-signed-in canary, any unexpected error | 503 | yes |

- The body includes `canary_last_refresh_ok_at`, stored in the database so it survives restarts. An `EXPECTED_REAUTH` with an old `canary_last_refresh_ok_at` is a canary nobody re-signed: re-sign or verify the app.
- The background monitor runs every `HEALTH_INTERVAL_MIN` minutes. It pages on the first `FAIL`, again every 6 hours while still failing, and once when `FAIL` clears. `EXPECTED_REAUTH` is logged as `health_expected_reauth` and never pages.
- Every check does a fresh refresh (no cached token), each upstream call has a `HEALTH_TIMEOUT_MS` timeout, and nothing is muted or widened.
- `/livez` is the Railway deploy probe (process plus DB only), so deploys never depend on the canary.

## Known limits while the Google app is in Testing

- Only test users can sign in (100 maximum).
- Google expires Testing-mode refresh tokens after 7 days, so `/health` goes to `EXPECTED_REAUTH` weekly until Jonathan signs in again or the app is verified.
- Verification: submit from https://console.cloud.google.com/auth/verification once the domain, `/privacy` and `/terms` are live. `webmasters`, `webmasters.readonly` and `indexing` are sensitive scopes, so Google reviews them (usually with a demo video). Publishing is Jonathan's decision.

## Troubleshooting

- **Google `Error 400: redirect_uri_mismatch`** (or Bing's equivalent): the URI registered in the console differs from `PUBLIC_BASE_URL` plus the callback path (`/oauth/google/callback`, `/oauth/bing/callback`). Compare it with `google_redirect_uri` / `bing_redirect_uri` in the `server_started` log line, character by character, and register the exact value.

## Reference

| Provider | Redirect URI |
| --- | --- |
| Google (prod, now) | `https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/google/callback` |
| Google (prod, after cutover) | `https://mcp.getomnipresence.com/oauth/google/callback` |
| Google (local dev) | `http://localhost:3000/oauth/google/callback` |
| Bing (prod, now) | `https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/bing/callback` |
| Bing (prod, after cutover) | `https://mcp.getomnipresence.com/oauth/bing/callback` |

| Provider | Scope | Requested when |
| --- | --- | --- |
| Google | `openid`, `https://www.googleapis.com/auth/userinfo.email`, `https://www.googleapis.com/auth/webmasters.readonly` | Sign-in |
| Google | `https://www.googleapis.com/auth/webmasters` | First write tool call (incremental consent) |
| Google | `https://www.googleapis.com/auth/indexing` | Never on the hosted server. Only with `ENABLE_INDEXING_API=true`, on the first Indexing API tool call |
| Bing | `webmaster.read` | Connecting Bing (chosen at sign-in, not at app registration) |
| Bing | `webmaster.manage` | First Bing write tool call |
