# Privacy Policy: GSC Bing MCP

Last updated: 2026-12-17

This policy covers the hosted GSC Bing MCP server at `mcp.getomnipresence.com`, operated by Omnipresence ("we"). The server's source code is public at https://github.com/omnipresence-os/gsc-bing-mcp, so you can check every statement below against the code. If you self-host, you are the operator and this policy does not apply to your instance.

## What the service does

It lets an AI assistant you choose (for example Claude, ChatGPT or Cursor) read and, only if you approve, change your Google Search Console and Bing Webmaster Tools data through the Model Context Protocol.

## Data we access

| Source | Data | Why |
| --- | --- | --- |
| Google sign-in | Your Google account ID and email address | To identify your account and match later sign-ins |
| Google Search Console API (`webmasters.readonly`) | Properties, search performance, URL inspection results, sitemaps | To answer the questions you ask your assistant |
| Google Search Console API (`webmasters`), only if you approve it later | Write access to properties and sitemaps | To run write tools you call, such as submitting a sitemap |
| Google Indexing API (`indexing`) | Not requested by the hosted server. The Indexing API tools are turned off there | Only self-hosted servers can turn them on |
| Your Google name, only if Google includes it in sign-in and you tick the optional Omnipresence trial box | Your name | To create your Omnipresence trial account (see below) |
| Bing Webmaster Tools, only if you connect it | Site data, traffic, crawl and link data, and write access if you grant it | To answer Bing questions and run Bing tools you call |

## Data we store

- **Your account**: Google account ID, email address, sign-in times.
- **Your credentials**: the Google refresh token and, if you connect Bing, the Bing refresh token or API key. These are encrypted with AES-256-GCM before they are written to the database. The encryption key is held only in the server environment.
- **Connection records**: hashes (SHA-256) of the access and refresh tokens we issue to your MCP client, with their expiry. We never store these tokens in readable form.
- **The scopes you granted.**

We do **not** store your search performance data, queries, URLs, inspection results or any other API response in the database. Responses are cached in server memory for up to one hour per user, to stay within Google and Bing API quotas, and are then discarded.

## Logs

Server logs record events such as "tool called", the tool name, an internal user ID, timing, and error types. Logs never contain tokens, API keys, your search queries, URLs from your data, or API responses.

## How we use data

Only to provide the service to you: run the tools your assistant calls and return the results to that assistant. We do not sell your data, use it for advertising, use it to train AI models, or share it with anyone except the API providers (Google and Microsoft) needed to answer your request, and Omnipresence only if you tick the trial box described below.

The tool results go to the AI assistant you connected. That assistant's provider handles them under its own privacy policy.

## Optional Omnipresence trial

Before Google sign-in, the hosted server shows a consent page. It may offer an optional box: "Also start a free 7-day Omnipresence trial". The box is unticked by default.

- **Only when you tick the box**, after you sign in with Google and Google reports your email as verified, the server sends your Google email address, your name (only if Google included it in the sign-in; it usually does not, so this is often empty), your Google account ID and the time you ticked the box to Omnipresence, to create your Omnipresence trial account. Omnipresence then handles that data under its own privacy policy at https://getomnipresence.com/privacy.
- If you leave the box unticked, nothing is sent to Omnipresence.
- None of your Search Console or Bing data, credentials or tokens are sent to Omnipresence either way.
- Our logs record only whether that request succeeded, never your email, name or account ID.

## Google API Services User Data Policy

GSC Bing MCP's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Retention and deletion

- Credentials and account data are kept while your account is connected.
- Issued access tokens expire after one hour. Refresh tokens expire after 90 days without use and rotate on every use.
- Run the `account_disconnect` tool with `provider: "all"` to revoke our Google access and delete your account, credentials and tokens immediately. `provider: "bing"` deletes only the Bing connection.
- You can also revoke access at any time at https://myaccount.google.com/permissions. The server then loses access to your Search Console data.
- Database backups made by our hosting provider may keep deleted rows for a short rolling window before they are overwritten. Credentials in backups stay encrypted.

## Security

Credentials are encrypted at rest, all traffic uses HTTPS, write and destructive actions need your explicit approval, and destructive tools are disabled on the hosted server. See [SECURITY.md](SECURITY.md) for details and how to report a vulnerability.

## Children

The service is not directed at children under 16.

## Changes

We will update this page and its date when the policy changes. Material changes are noted in the repository's commit history.

## Contact

Privacy questions or requests: open an issue at https://github.com/omnipresence-os/gsc-bing-mcp/issues (do not include personal data in a public issue), or use the contact page at https://getomnipresence.com.
