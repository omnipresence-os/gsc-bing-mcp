If any screen doesn't match this document, stop and tell the Architect the step number and what you actually see. Never include a secret value.

# Setup: GitHub, Google and Bing for GSC Bing MCP

The product is named GSC Bing MCP everywhere, including the Google consent-screen app name (Jonathan, 2026-12-17, DECISIONS 51). Console entries created before that date may still show the earlier name until they are renamed in the console.

Do each step in order, in your browser. About 15 minutes.

## 1. Let Railway read the private repo

1. Open https://github.com/settings/installations
2. Next to **Railway App**, click **Configure**.
3. Scroll to **Repository access**.
4. Make sure **gsc-mcp** appears under **Repository access**. If it doesn't, click **Select repositories**, add **gsc-mcp**, and click **Save**.

## 2. Create the Google Cloud project

1. Open https://console.cloud.google.com/projectcreate (signed in as the operator's Google account).
2. **Project name**: `Omnipresence MCP`
3. **Location**: leave what is pre-filled.
4. Click **Create**.
5. In the notification that the project is ready, click **Select project**. The project picker at the top left now reads **Omnipresence MCP**. Check it reads that on every Google page below.

## 3. Turn on the two APIs

1. Open https://console.cloud.google.com/apis/library/searchconsole.googleapis.com and click **Enable**.
2. Skip. The Web Search Indexing API is off on the hosted server (`ENABLE_INDEXING_API`, DECISIONS 52). Only a self-hoster who turns it on needs https://console.cloud.google.com/apis/library/indexing.googleapis.com enabled.

## 4. Consent screen

1. Open https://console.cloud.google.com/auth/overview and click **Get started**.
2. **App information**
   - **App name**: `GSC Bing MCP`
   - **User support email**: the operator's email
   - Click **Next**.
3. **Audience**: select **External**. Click **Next**.
4. **Contact information**, **Email address**: the operator's email. Click **Next**.
5. **Finish**: tick **I agree to the Google API Services: User Data Policy**. Click **Continue**, then **Create**.
6. Open https://console.cloud.google.com/auth/branding and fill in:
   - **App home page**: `https://mcp.getomnipresence.com`
   - **Application privacy policy link**: `https://mcp.getomnipresence.com/privacy`
   - **Application terms of service link**: `https://mcp.getomnipresence.com/terms`
   - **Authorized domains**: click **Add domain**, type `getomnipresence.com`
   - Leave the logo empty.
   - Click **Save**.
7. Open https://console.cloud.google.com/auth/scopes
   - Click **Add or remove scopes**.
   - In **Manually add scopes**, paste:
     ```
     https://www.googleapis.com/auth/webmasters.readonly
     https://www.googleapis.com/auth/webmasters
     https://www.googleapis.com/auth/userinfo.email
     openid
     ```
   - Click **Add to table**, then **Update**.
   - Click **Save**.
8. Open https://console.cloud.google.com/auth/audience
   - Leave **Publishing status** on **Testing**.
   - Under **Test users**, click **Add users**, type the operator's Google email, click **Save**.

## 5. Google OAuth client

1. Open https://console.cloud.google.com/auth/clients and click **Create client**.
2. **Application type**: **Web application** (it must be this type; other types have no redirect URIs).
3. **Name**: `GSC Bing MCP`
4. Under **Authorized redirect URIs**, click **Add URI** three times and paste one line into each box:
   ```
   https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/google/callback
   https://mcp.getomnipresence.com/oauth/google/callback
   http://localhost:3000/oauth/google/callback
   ```

   **The rule:** each redirect URI is `<PUBLIC_BASE_URL>/oauth/google/callback`, where `PUBLIC_BASE_URL` is the host the service actually runs on. It must match character for character: same `https`, same host, no trailing slash. Today the service runs on the Railway host (first line). The second line is for after the move to `mcp.getomnipresence.com`; registering it now does no harm. The third is for local runs.

   If you already created the client with only the `mcp.getomnipresence.com` line, open https://console.cloud.google.com/auth/clients, click **GSC Bing MCP**, add the Railway line under **Authorized redirect URIs**, and click **Save**. Google can take a few minutes to apply it.
5. Click **Create**.
6. The box that opens shows the **Client ID** and **Client secret**. Keep it open for step 6. Do not download the JSON.

If that box closes before you copy the secret: Google shows a secret only once. Open https://console.cloud.google.com/auth/clients, click **GSC Bing MCP**, click **Add secret**, and copy the new secret it shows.

## 6. Put the Google values in Railway

1. Open the **gsc-mcp** service's **Variables** tab in the Railway dashboard.
2. Click **New Variable**. Name: `GOOGLE_CLIENT_ID`. Value: copy the **Client ID** from Google. Click **Add**.
3. Click **New Variable**. Name: `GOOGLE_CLIENT_SECRET`. Value: copy the **Client secret** from Google. Click **Add**.
4. Back in Google, click **OK** to close the box.

## 7. Register the Bing app

1. Open https://www.bing.com/webmasters. Sign in with whichever account you already use for Bing Webmaster Tools. If you've never used it, sign in with the operator's Google account.
2. Click the **Settings** gear at the top right, then **API access**.
3. If an API Terms and Conditions panel appears, accept it. Otherwise continue.
4. On the **OAuth Client** row, click **Register**.
5. In **Register OAuth Client**:
   - **Name**: `GSC Bing MCP`
   - **Redirect URI**: `https://gsc-mcp-production-3c191a3a.up.railway.app/oauth/bing/callback`
   - Click **Register**.

   Same rule as Google: the redirect URI is `<PUBLIC_BASE_URL>/oauth/bing/callback` for the host the service actually runs on, with no trailing slash. If the form lets you add more than one, also add `https://mcp.getomnipresence.com/oauth/bing/callback`. If it takes only one, use the Railway one above; it is changed at the domain move.
6. Click **GSC Bing MCP** in the OAuth Client list. It shows the **Client ID** and **Client Secret**.

## 8. Put the Bing values in Railway

1. Back in the Railway **gsc-mcp** service, **Variables** tab.
2. Click **New Variable**. Name: `BING_CLIENT_ID`. Value: the Bing **Client ID**. Click **Add**.
3. Click **New Variable**. Name: `BING_CLIENT_SECRET`. Value: the Bing **Client Secret**. Click **Add**.
4. If a banner showing staged changes appears at the top of the canvas, click **Deploy**. If not, Railway has already applied them. Continue.

## 9. Sign in once (after Claude tells you the server is live)

1. In Claude: **Settings**, **Connectors**, **Add custom connector**.
2. Name `GSC Bing MCP`, URL `https://gsc-mcp-production-3c191a3a.up.railway.app/gsc-mcp` (until the move to `mcp.getomnipresence.com`; then the connector is re-added with `https://mcp.getomnipresence.com/gsc-mcp`). Click **Add**, then **Connect**.
3. The server's consent page says the app wants to access your Search Console and Bing data and that it will be sent to `claude.ai`. Leave the trial box unticked and click **Allow**.
4. Choose the operator's Google account.
5. On the "This app isn't verified" screen, click **Advanced**, then **Go to GSC Bing MCP (unsafe)**.
6. Click **Continue** to allow read access to Search Console.

## If Google shows `Error 400: redirect_uri_mismatch`

The redirect URI registered in step 5 is not exactly `PUBLIC_BASE_URL` plus `/oauth/google/callback`. Compare them character by character (host, `https`, no trailing slash), add the missing one in step 5, wait a few minutes, and try again. The same applies to Bing with `/oauth/bing/callback`.

---

Never paste a secret value into chat, a file, or a message to anyone, including Claude. It goes only into Railway.

Variables you set: [ ] `GOOGLE_CLIENT_ID`  [ ] `GOOGLE_CLIENT_SECRET`  [ ] `BING_CLIENT_ID`  [ ] `BING_CLIENT_SECRET`
