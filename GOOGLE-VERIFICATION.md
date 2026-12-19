# Google OAuth verification checklist: GSC Bing MCP

Researched 2026-12-17 from Google's own pages. States: HAVE / MISSING / UNKNOWN / PARTIAL.

## Scope tiers

- [ ] `webmasters.readonly`: UNKNOWN on public docs, treat as SENSITIVE. Google's scope list names it ("View Search Console data for your verified sites") but shows no sensitivity label; the label appears only on the Console Data Access page. Tier if sensitive: brand + sensitive scope verification. https://developers.google.com/identity/protocols/oauth2/scopes
- [ ] `webmasters`: UNKNOWN on public docs, treat as SENSITIVE ("View and manage Search Console data for your verified sites"). Tier: brand + sensitive scope verification. https://developers.google.com/identity/protocols/oauth2/scopes
- [x] `indexing`: NOT REQUESTED by the hosted server since DECISIONS 52 (`ENABLE_INDEXING_API` off). Remove it from the Data Access page before submitting, so the submission covers only the scopes the app uses. (If ever turned on: UNKNOWN on public docs, treat as SENSITIVE.) https://developers.google.com/identity/protocols/oauth2/scopes
- [x] `openid`, `userinfo.email`: NON-SENSITIVE (basic profile scopes, exempt from the testing 7-day expiry). Tier: brand verification only. https://developers.google.com/identity/protocols/oauth2 , https://support.google.com/cloud/answer/15549945
- [ ] Restricted / CASA: NOT EXPECTED. No fetched Google page names Search Console or Indexing as restricted; restricted examples given are Gmail, Drive, Fit, Photos. CASA applies only to restricted scopes. https://support.google.com/cloud/answer/13464321 , https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- [ ] ACTION: confirm all three classifications on Console > Google Auth Platform > Data Access (Google says categories show there when scopes are added). https://support.google.com/cloud/answer/13463073
- Verdict: brand verification + sensitive scope verification. No restricted review, no CASA (pending console confirmation).

## Consent screen and branding

- [x] Google Cloud project, External user type, Testing: HAVE. https://support.google.com/cloud/answer/13461325
- [ ] App name "GSC Bing MCP": to be set in the console (Jonathan, 2026-12-17, DECISIONS 51), matching the homepage and the MCP server name. Risk: "GSC" stands for Google Search Console, and Google does not allow its product names or marks in app names. https://support.google.com/cloud/answer/13804963
- [ ] User support email (the operator's address): HAVE in console; UNKNOWN whether it qualifies. Must be the logged-in user's Google account or a Google Group they manage, and actively monitored. https://support.google.com/cloud/answer/15549049
- [ ] Developer contact email(s): UNKNOWN. Keep current; all review email goes to project owners/editors. https://support.google.com/cloud/answer/13461325 , https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- [ ] App logo: MISSING. Optional. Square, 120x120 px, JPG/PNG/BMP, max 1 MB, no Google marks, must match the submission. Uploading one on an External production app requires verification. https://support.google.com/cloud/answer/15549049 , https://support.google.com/cloud/answer/13804963
- [ ] Sign-in button follows Google branding guidelines: UNKNOWN. https://support.google.com/cloud/answer/13464321
- [ ] Remove unused or unfinished OAuth clients from the project: UNKNOWN. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Separate projects for dev/staging and production: UNKNOWN. Production app may not be used for development or testing. https://developers.google.com/identity/protocols/oauth2/policies

## Domain, homepage, policies

- [ ] Live domain mcp.getomnipresence.com: MISSING. https://support.google.com/cloud/answer/15549049
- [ ] Authorized domains: MISSING (getomnipresence.com not live). Must list the top private domain of homepage, privacy, terms URIs and redirect URIs/JS origins. https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- [ ] Search Console ownership of getomnipresence.com by a project Owner or Editor account: UNKNOWN. Every authorized domain must be verified. https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification , https://support.google.com/cloud/answer/13464321
- [ ] Homepage on the verified domain: MISSING. Public (not login-gated, not a login-only page), identifies the app, describes its functionality, names it exactly as the consent screen, links privacy policy (same URL as consent screen) and terms. A GitHub, Play or Facebook page does not count. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification , https://support.google.com/cloud/answer/13464321 , https://developers.google.com/identity/protocols/oauth2/policies
- [ ] Hosted privacy policy: MISSING (PRIVACY.md text exists in repo, not hosted). Same domain as homepage, linked from homepage and consent screen with identical URL, discloses how the app accesses, uses, stores and shares Google user data; actual use must match it. https://support.google.com/cloud/answer/13464321 , https://developers.google.com/terms/api-services-user-data-policy
- [x] Limited Use disclosure text: HAVE in PRIVACY.md line 42 ("...adheres to the Google API Services User Data Policy, including the Limited Use requirements"). Must be public on the web (homepage, privacy page or public FAQ). Limited Use applies to sensitive and restricted scopes. https://support.google.com/cloud/answer/13463817 , https://developers.google.com/terms/api-services-user-data-policy
- [ ] Privacy policy covers: no transfer except to provide features, no human reading except stated exceptions, no ads use, data secure in transit and at rest: UNKNOWN (check PRIVACY.md against the policy). https://developers.google.com/terms/api-services-user-data-policy
- [ ] Terms of service URL: MISSING hosted (TERMS.md exists in repo). Required for all External production apps. https://support.google.com/cloud/answer/15549049 , https://developers.google.com/identity/protocols/oauth2/policies
- [x] Public source (github.com/omnipresence-os/gsc-bing-mcp): HAVE (2026-12-19). The deploy repo stays private. Not a Google requirement; only supports the homepage. N/A

## Submission

- [ ] Publish app (Testing to In production) before submitting: MISSING. Apps in testing are not eligible for verification. https://support.google.com/cloud/answer/13461325
- [ ] Brand verification published first (results expire 7 days if not published): MISSING. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] All scopes declared on Data Access page: UNKNOWN. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Scope justification per sensitive scope, incl. why a narrower scope is insufficient, up to 3 doc links: MISSING. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Demo video: MISSING. YouTube, Unlisted. Must show: full OAuth flow in English (language toggle bottom-left), consent screen with correct app name, browser address bar with the OAuth client ID, the exact scopes requested, and the feature each sensitive scope powers (readonly read, webmasters write, indexing submit). https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification , https://support.google.com/cloud/answer/13464321
- [ ] Incremental auth in code (write and indexing scopes asked in context; disable feature if declined): HAVE per design, UNKNOWN in code. Required "where possible". https://developers.google.com/identity/protocols/oauth2/policies
- [ ] Optional additional-info field: MISSING. https://support.google.com/cloud/answer/13461325
- [ ] Monitor owner/editor inbox and reply to OAuth review team: UNKNOWN. https://support.google.com/cloud/answer/13461325

## Timing (Google's stated figures, "not guaranteed")

- Automated brand verification: a few minutes; manual: 2-3 business days. https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- Brand verification: 2-3 business days. https://support.google.com/cloud/answer/13463817
- Sensitive scope verification: 10 business days ("up to 10 days"). https://support.google.com/cloud/answer/13463817 , https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Restricted scope (not expected): 6 weeks plus annual reassessment. https://support.google.com/cloud/answer/13463817
- Branding cannot be changed while verification is in progress. https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- Expected total after submission: about 2 to 3 calendar weeks if accepted first time; each rejection round restarts review.

## Testing-mode limits

- Up to 100 test users listed on the consent screen. https://support.google.com/cloud/answer/15549945
- A test user consumes quota once added; Google does not say removal frees a slot (treat as lifetime, conservative). https://support.google.com/cloud/answer/15549945
- Authorizations by test users expire 7 days after consent, refresh tokens included, for every scope except userinfo.email, userinfo.profile, openid. So all webmasters and indexing grants expire weekly. https://support.google.com/cloud/answer/15549945 , https://developers.google.com/identity/protocols/oauth2
- 100 refresh tokens per Google account per client ID; oldest silently invalidated. https://developers.google.com/identity/protocols/oauth2

## Production but unverified

- Exists: after Publish app, status is In production; unapproved sensitive scopes show the "unverified app" warning screen before consent. https://support.google.com/cloud/answer/15549945 , https://support.google.com/cloud/answer/7454865
- Cap: 100 new users in total after the unverified screen is first shown. https://support.google.com/cloud/answer/7454865
- Cap is over the entire lifetime of the project; cannot be reset or changed. https://support.google.com/cloud/answer/15549945 , https://support.google.com/cloud/answer/13463817
- When exhausted, users see "Sign-in with Google temporarily disabled". https://support.google.com/cloud/answer/13463817
- Without brand verification only the app domain shows on the consent screen, not name or logo. https://support.google.com/cloud/answer/13464321
- Requesting a scope later that was not approved brings back the unverified screen. https://support.google.com/cloud/answer/13463817

## Rejection risks for this app

- [ ] Homepage login-gated, a login page only, or a GitHub page. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Privacy policy on another domain, not linked on the consent screen, or URL differs from the homepage link. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification , https://support.google.com/cloud/answer/13464321
- [ ] Homepage app name differs from consent screen name. https://support.google.com/cloud/answer/13804963
- [ ] Broader access than needed (write for a read-only feature). RISK: `webmasters` full. Justify with the specific write tools (sitemap submit/delete, site add/remove) and say readonly cannot do them. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification , https://support.google.com/cloud/answer/13463817
- [ ] Mitigation: incremental auth is what policy requires ("ask for scopes in context"); requesting `webmasters` only when a write tool is used directly answers the minimum-scope rule. Show both grant moments in the video. https://developers.google.com/identity/protocols/oauth2/policies
- [ ] Video missing the consent screen, client ID in the address bar, or the feature for each scope. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Brand verification expired ("Need to re-verify"). https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Stale owner/editor/developer contacts, so review emails are missed. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Unfinished OAuth clients left in the project. https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- [ ] Transfer to Omnipresence: with the optional trial box ticked, the sign-in email and name go to Omnipresence (DECISIONS 50). It is opt-in, disclosed in PRIVACY.md, and uses only the `openid`/`email` sign-in data, never Search Console data; the reviewer may still ask about it. Show the unticked box in the demo video.
- [ ] Data use beyond the disclosed policy (e.g. AI training, ads, transfers). If any data feeds AI model training, the video must show explicit user consent. https://support.google.com/cloud/answer/13464321 , https://developers.google.com/terms/api-services-user-data-policy
