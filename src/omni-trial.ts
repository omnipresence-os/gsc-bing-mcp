// Optional Omnipresence trial, started server to server after a successful sign-in, ONLY when the user ticked the
// box on our consent page. Fire and forget: it never throws and never blocks the MCP connection. Logs carry the
// HTTP status and the result word only, never the email, name or Google subject.
import type { Config } from "./config.js";
import type { FetchFn } from "./auth/google.js";
import { log } from "./log.js";

export const OMNI_TRIAL_SOURCE = "gsc-bing-mcp";
export const OMNI_TRIAL_TIMEOUT_MS = 5000;
const RESULTS = ["trial_started", "existing_user", "not_eligible"] as const;

export interface OmniTrialPayload {
  email: string;
  name: string | null;
  google_sub: string;
  source: typeof OMNI_TRIAL_SOURCE;
  terms_accepted_at: string;
}

export interface OmniTrialOutcome {
  ok: boolean;
  http_status: number | null;
  result: (typeof RESULTS)[number] | "unknown" | "timeout" | "network_error";
}

export async function startOmniTrial(
  fetchFn: FetchFn,
  cfg: Pick<Config, "omniTrial">,
  payload: OmniTrialPayload,
  timeoutMs = OMNI_TRIAL_TIMEOUT_MS,
): Promise<OmniTrialOutcome> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  let outcome: OmniTrialOutcome;
  try {
    const call = (async () => {
      const res = await fetchFn(cfg.omniTrial.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.omniTrial.secret}` },
        body: JSON.stringify(payload),
        signal: ac.signal,
      });
      let result: OmniTrialOutcome["result"] = "unknown";
      try {
        const body = (await res.json()) as { status?: unknown };
        if (typeof body?.status === "string" && (RESULTS as readonly string[]).includes(body.status)) result = body.status as OmniTrialOutcome["result"];
      } catch {
        // Not JSON (for example a 404 page before the endpoint ships). The status code is enough.
      }
      return { ok: res.ok, http_status: res.status, result } satisfies OmniTrialOutcome;
    })();
    const r = await Promise.race([call, timeout]);
    outcome = r === "timeout" ? { ok: false, http_status: null, result: "timeout" } : r;
    if (r === "timeout") call.catch(() => {});
  } catch {
    outcome = { ok: false, http_status: null, result: ac.signal.aborted ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timer);
  }
  log(outcome.ok ? "info" : "warn", "omni_trial_result", { ...outcome });
  return outcome;
}
