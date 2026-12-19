import crypto from "node:crypto";
import { LRUCache } from "lru-cache";

/**
 * Per-user LRU cache for read tool results (default TTL 1 hour) to stay inside Google and Bing quotas.
 * Each user gets their own LRU so one heavy user cannot evict everyone else; the set of users is itself bounded.
 */
export class UserCache {
  private users: LRUCache<string, LRUCache<string, object>>;

  constructor(private ttlMs = 60 * 60 * 1000, private perUserMax = 200, maxUsers = 2000) {
    this.users = new LRUCache({ max: maxUsers });
  }

  static key(tool: string, args: unknown): string {
    return tool + ":" + crypto.createHash("sha256").update(stableStringify(args)).digest("hex");
  }

  get<T>(userId: string, key: string): T | undefined {
    return this.users.get(userId)?.get(key) as T | undefined;
  }

  set(userId: string, key: string, value: unknown): void {
    let c = this.users.get(userId);
    if (!c) {
      c = new LRUCache<string, object>({ max: this.perUserMax, ttl: this.ttlMs });
      this.users.set(userId, c);
    }
    c.set(key, { v: value });
  }

  async wrap<T>(userId: string, key: string, fn: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
    const hit = this.users.get(userId)?.get(key) as { v: T } | undefined;
    if (hit) return { value: hit.v, cached: true };
    const value = await fn();
    this.set(userId, key, value);
    return { value, cached: false };
  }

  clearUser(userId: string): void {
    this.users.delete(userId);
  }
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ":" + stableStringify(o[k])).join(",") + "}";
}
