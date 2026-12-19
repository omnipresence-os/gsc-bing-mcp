# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and click **Report a vulnerability**. Do not open a public issue for a security problem. We aim to acknowledge reports within 3 business days.

## Design

**Authorization**
- The server is an OAuth 2.1 authorization server for MCP clients: dynamic client registration (RFC 7591), metadata (RFC 8414 and RFC 9728), authorization code flow with mandatory PKCE S256.
- Redirect URIs must be HTTPS, HTTP on localhost, or a native app scheme. `javascript:`, `data:` and `file:` are rejected. The redirect at `/authorize` must exactly match a registered URI.
- Authorization codes are single use (claimed atomically), expire in 10 minutes, and are bound to the client, redirect URI and PKCE challenge.
- Access tokens expire after 1 hour. Refresh tokens rotate on every use; a used refresh token is revoked.
- Issued tokens, codes, OAuth state values and client secrets are stored only as SHA-256 hashes and compared in constant time.
- `/authorize` shows the server's own consent page before Google. It names the client (escaped) and the host its redirect goes to. Allow is a POST whose CSRF token is an HMAC over the request state and a per-browser HttpOnly cookie nonce; the page cannot be framed. Cancel returns `access_denied`. The Google callback for an MCP sign-in completes only in the browser that approved it (an HttpOnly cookie bound to the state), so a Google link taken from someone else's approved flow is refused. Approval is remembered per browser for the exact client and redirect URI in a signed, HttpOnly cookie.
- `/register`, `/authorize`, the consent POST and `/token` are rate limited per IP (in-memory token buckets, HTTP 429 with JSON and `Retry-After`).
- Expired or used authorization requests and codes, and issued tokens expired or revoked more than a day ago, are deleted at boot and hourly.

**Upstream credentials**
- Google and Bing refresh tokens and Bing API keys are encrypted with AES-256-GCM (random 96-bit IV, authenticated) before storage. The key comes from `TOKEN_ENCRYPTION_KEY` and never touches the database.
- Short-lived Google and Bing access tokens are held only in memory.
- Sign-in requests read-only Search Console access. The full `webmasters` scope is requested through incremental consent only when a tool needs it, and a scope upgrade must be approved by the same Google account. The `indexing` scope is never requested unless the server runs with `ENABLE_INDEXING_API=true` (off on the hosted server).

**Tenant isolation**
- Every tool call resolves credentials from the bearer token's user only. There is no server-wide Google or Bing credential and no fallback: a user with nothing stored gets a "not connected" error with a connect link, and no upstream call is made.
- The response cache is partitioned by user before any key is looked up.
- The health-check canary account is read only by the health check.
- A Bing connect link cannot be used by anyone but its owner. Opening it first requires Google sign-in as the same account that requested it, which sets a short-lived, HttpOnly cookie bound to that link and user. The key form and the Bing OAuth callback refuse requests without it.

**Least privilege for actions**
- Every tool carries MCP annotations: read tools are `readOnlyHint: true`; write tools are `readOnlyHint: false`, so clients ask before running them; destructive tools are `destructiveHint: true`.
- Destructive tools (deleting properties or sitemaps, removing or blocking URLs on Bing, site moves, removing users) are not registered unless the server runs with `ENABLE_DESTRUCTIVE_TOOLS=true`. The hosted server runs with it off.

**Logging**
- Structured JSON logs carry event names, internal IDs, timings and error classes. A redaction layer blanks any field whose name looks like a credential, and tests assert that tokens never appear in logs.

**Data minimization**
- API responses are cached in memory for at most one hour, per user, and never persisted.
- `account_disconnect` revokes the Google grant and deletes all stored rows for the user.

## Supported versions

Only the latest release on `main` receives fixes.
