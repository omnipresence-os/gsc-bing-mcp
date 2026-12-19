import { z } from "zod";
import type { ToolDef } from "./types.js";
import { hasGoogleScope, revokeGoogle } from "../auth/google.js";
import { BING_SCOPES } from "../auth/bing.js";
import { log } from "../log.js";
import { OMNI_POINTER } from "./omni.js";
import { SERVER_NAME } from "./types.js";

export const accountTools: ToolDef[] = [
  {
    name: "account_status",
    title: "Connection status",
    description: "Shows which accounts are connected (Google, Bing), which access levels were granted (read, write, and indexing where the server offers it), and whether destructive tools are enabled on this server.",
    group: "account",
    access: "read",
    cache: false,
    input: {},
    run: async (ctx) => {
      const user = await ctx.store.getUser(ctx.userId);
      const g = await ctx.store.getCred(ctx.userId, "google");
      const b = await ctx.store.getCred(ctx.userId, "bing");
      return {
        server: SERVER_NAME,
        email: user?.email ?? null,
        google: g
          ? {
              connected: true,
              read: hasGoogleScope(g.scopes, "read"),
              write: hasGoogleScope(g.scopes, "write"),
              ...(ctx.cfg.enableIndexingApi ? { indexing: hasGoogleScope(g.scopes, "indexing") } : {}),
            }
          : { connected: false },
        bing: b
          ? { connected: true, method: b.authType, read: true, manage: b.authType === "api_key" || b.scopes.includes(BING_SCOPES.manage) }
          : { connected: false, how: "Call bing_connect to get a connect link." },
        destructive_tools_enabled: ctx.cfg.enableDestructiveTools,
        indexing_api_enabled: ctx.cfg.enableIndexingApi,
        note: "Write tools ask for extra access only when you first use them.",
        ai_visibility: OMNI_POINTER,
      };
    },
  },
  {
    name: "bing_connect",
    title: "Connect Bing Webmaster Tools",
    description: "Returns a link to connect Bing Webmaster Tools, either by signing in with Microsoft (OAuth) or by pasting a Bing API key on a secure page. Never paste an API key into the chat.",
    group: "account",
    access: "write",
    cache: false,
    input: { access: z.enum(["read", "manage"]).optional().describe("read (default) or manage (needed for submit and other write tools).") },
    run: async (ctx, a) => {
      const link = await ctx.providers.consentLink(ctx.userId, "bing_connect", a.access ?? "read");
      return { connect_url: link, expires_in_minutes: 30, instructions: "Open the link in your browser, then come back and run your Bing request again." };
    },
  },
  {
    name: "account_disconnect",
    title: "Disconnect and delete my data",
    description:
      "Revokes access at Google, deletes the stored Google and/or Bing credentials and, for google or all, deletes your account and every token this server issued (this ends the current connection). Bing has no revoke endpoint, so also remove the app in Bing Webmaster Tools settings if you used OAuth.",
    group: "account",
    access: "destructive",
    ungated: true,
    cache: false,
    input: { provider: z.enum(["google", "bing", "all"]).describe("bing removes only Bing. google or all deletes everything.") },
    run: async (ctx, a) => {
      const out: Record<string, unknown> = {};
      if (a.provider === "bing") {
        await ctx.store.deleteCred(ctx.userId, "bing");
        out.bing = "deleted";
      } else {
        const g = await ctx.store.getCred(ctx.userId, "google");
        if (g) {
          try {
            out.google_revoked = await revokeGoogle(ctx.fetchFn, g.secret);
          } catch {
            out.google_revoked = false;
          }
        }
        await ctx.store.deleteUser(ctx.userId);
        out.account = "deleted";
        out.remaining_rows = {
          provider_tokens: await ctx.store.countRows("provider_tokens", ctx.userId),
          access_tokens: await ctx.store.countRows("access_tokens", ctx.userId),
        };
      }
      ctx.cache.clearUser(ctx.userId);
      ctx.providers.forget(ctx.userId);
      log("info", "account_disconnect", { user: ctx.userId, provider: a.provider });
      return { ok: true, ...out };
    },
  },
];
