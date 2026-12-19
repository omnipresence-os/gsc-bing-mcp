// The MCP endpoint path, in one place. Every route, discovery document, page and doc derives from these.
import { log } from "./log.js";
import { hashToken } from "./auth/crypto.js";

/** Canonical MCP endpoint path. The public URL is PUBLIC_BASE_URL + MCP_PATH. */
export const MCP_PATH = "/gsc-mcp";

/**
 * Legacy alias, kept only so clients added before the rename keep working. It has a written expiry in
 * DECISIONS.md: remove it once neither legacy event has been logged for one full refresh-token lifetime after launch.
 */
export const LEGACY_MCP_PATH = "/mcp";

export const PRM_PATH = "/.well-known/oauth-protected-resource";

export function mcpUrl(baseUrl: string): string {
  return baseUrl + MCP_PATH;
}

export function legacyMcpUrl(baseUrl: string): string {
  return baseUrl + LEGACY_MCP_PATH;
}

/** The resource indicator a request on `path` belongs to. */
export function resourceForPath(baseUrl: string, path: string): string {
  return path === LEGACY_MCP_PATH ? legacyMcpUrl(baseUrl) : mcpUrl(baseUrl);
}

/** RFC 9728 path-suffixed metadata URL for the endpoint at `path`. */
export function prmUrlForPath(baseUrl: string, path: string): string {
  return baseUrl + PRM_PATH + (path === LEGACY_MCP_PATH ? LEGACY_MCP_PATH : MCP_PATH);
}

/** Truncated hash, so a log can tell clients apart without carrying the id itself. */
export function clientHash(clientId: string): string {
  return hashToken(clientId).slice(0, 12);
}

export function logLegacyPathHit(method: string): void {
  log("info", "legacy_mcp_path_hit", { method });
}

export function logLegacyResourceToken(clientId: string): void {
  log("info", "legacy_resource_token_accepted", { client_hash: clientHash(clientId) });
}
