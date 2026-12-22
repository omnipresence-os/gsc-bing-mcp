import type { ZodRawShape } from "zod";
import type { Config } from "../config.js";
import type { Store } from "../store.js";
import type { Providers } from "../auth/providers.js";
import type { GscClient } from "../apis/gsc.js";
import type { BingClient } from "../apis/bing.js";
import type { FetchFn, GoogleScopeLevel } from "../auth/google.js";
import type { BingScopeLevel } from "../auth/bing.js";
import type { UserCache } from "../cache.js";

/** Name the MCP server advertises to clients (the connector name). Exactly this, everywhere (DECISIONS 51). */
// "by Omnipresence" names the maker, so nobody takes it for a Google or Microsoft
// product (Anthropic directory review, 2026-12-19).
export const SERVER_NAME = "GSC Bing MCP by Omnipresence";

/** read: no side effects. write: additive or reversible change. destructive: deletes, removes or hides. */
export type Access = "read" | "write" | "destructive";

export type ToolGroup = "gsc" | "indexing" | "bing" | "analysis" | "cross" | "account" | "omni";

export interface ToolCtx {
  userId: string;
  cfg: Config;
  store: Store;
  providers: Providers;
  cache: UserCache;
  fetchFn: FetchFn;
  gsc(level: GoogleScopeLevel): GscClient;
  bing(level: BingScopeLevel): BingClient;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  group: ToolGroup;
  access: Access;
  /** Ids from api-methods.json that this tool calls one-to-one. */
  apiMethods?: string[];
  input: ZodRawShape;
  idempotent?: boolean;
  /** Destructive tools are hidden unless ENABLE_DESTRUCTIVE_TOOLS is on; ungated ones (the user's own account) are always available. */
  ungated?: boolean;
  /** Read tools are cached per user for an hour unless this is false. */
  cache?: boolean;
  run(ctx: ToolCtx, args: any): Promise<unknown>;
}

export function annotationsFor(t: ToolDef) {
  return {
    title: t.title,
    readOnlyHint: t.access === "read",
    destructiveHint: t.access === "destructive",
    idempotentHint: t.access === "read" ? true : (t.idempotent ?? false),
    openWorldHint: true,
  };
}
