import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { annotationsFor, type ToolCtx, type ToolDef } from "./types.js";
import { gscTools } from "./gsc/index.js";
import { analysisTools } from "./analysis/index.js";
import { bingTools } from "./bing/index.js";
import { crossTools } from "./cross.js";
import { accountTools } from "./account.js";
import { omniTools } from "./omni.js";
import { UserCache } from "../cache.js";
import { NeedsConsentError } from "../auth/providers.js";
import { ApiError } from "../apis/gsc.js";
import { errInfo, log } from "../log.js";

export const ALL_TOOLS: ToolDef[] = [...gscTools, ...analysisTools, ...bingTools, ...crossTools, ...accountTools, ...omniTools];

export { SERVER_NAME } from "./types.js";
import { SERVER_NAME } from "./types.js";

/**
 * Tools this server exposes. Destructive tools are not registered at all unless ENABLE_DESTRUCTIVE_TOOLS is on, and
 * the Indexing API tools only when ENABLE_INDEXING_API is on.
 */
export function activeTools(enableDestructive: boolean, enableIndexing = false): ToolDef[] {
  return ALL_TOOLS.filter((t) => (t.access !== "destructive" || t.ungated || enableDestructive) && (t.group !== "indexing" || enableIndexing));
}

const MAX_TEXT = 200_000;

function text(obj: unknown, isError = false): CallToolResult {
  let s = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT) + "\n... [truncated: narrow the date range, add filters or lower row_limit]";
  return { content: [{ type: "text", text: s }], isError };
}

export async function runTool(t: ToolDef, ctx: ToolCtx, args: unknown): Promise<CallToolResult> {
  const started = Date.now();
  let cached = false;
  try {
    let value: unknown;
    if (t.access === "read" && t.cache !== false) {
      const r = await ctx.cache.wrap(ctx.userId, UserCache.key(t.name, args ?? {}), () => t.run(ctx, args ?? {}));
      value = r.value;
      cached = r.cached;
    } else {
      value = await t.run(ctx, args ?? {});
      if (t.access !== "read") ctx.cache.clearUser(ctx.userId); // writes invalidate this user's cached reads
    }
    log("info", "tool_call", { tool: t.name, user: ctx.userId, ok: true, cached, ms: Date.now() - started });
    return text(value ?? { ok: true });
  } catch (e) {
    if (e instanceof NeedsConsentError) {
      log("info", "tool_needs_consent", { tool: t.name, user: ctx.userId, provider: e.provider, level: e.level });
      return text(
        {
          needs_consent: true,
          provider: e.provider,
          access: e.level,
          message: e.message,
          consent_url: e.url,
          instructions: "Open consent_url in a browser, approve, then run the same request again. The link expires in 30 minutes.",
        },
        true,
      );
    }
    const info = errInfo(e);
    log("warn", "tool_call", { tool: t.name, user: ctx.userId, ok: false, ms: Date.now() - started, error: info.error, status: e instanceof ApiError ? e.status : undefined });
    const prefix = e instanceof ApiError ? `${e.api === "google" ? "Google" : "Bing"} API error ${e.status}: ` : "Error: ";
    return text(prefix + info.message, true);
  }
}

export function buildMcpServer(ctx: ToolCtx, version = "1.0.0"): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version });
  for (const t of activeTools(ctx.cfg.enableDestructiveTools, ctx.cfg.enableIndexingApi)) {
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input, annotations: annotationsFor(t) },
      (async (args: unknown) => runTool(t, ctx, args)) as any,
    );
  }
  return server;
}
