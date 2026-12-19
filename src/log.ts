// Structured JSON logs. Rule: never pass tokens, secrets, API keys, or query/row payloads here.
// Only event names, ids, counts, durations and error classes.

type Level = "debug" | "info" | "warn" | "error";

const FORBIDDEN_KEYS = /token|secret|password|apikey|api_key|authorization|code_verifier|refresh|cookie/i;

let sink: (line: string) => void = (line) => process.stdout.write(line + "\n");

export function setLogSink(fn: (line: string) => void): void {
  sink = fn;
}

function scrub(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (FORBIDDEN_KEYS.test(k)) {
      out[k] = "[redacted]";
    } else if (typeof v === "string" && v.length > 300) {
      out[k] = v.slice(0, 300) + "...";
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  sink(JSON.stringify({ ts: new Date().toISOString(), level, event, ...scrub(fields) }));
}

/** Error to a loggable class/message pair, without request bodies. */
export function errInfo(e: unknown): { error: string; message: string } {
  if (e instanceof Error) return { error: e.name, message: e.message.slice(0, 300) };
  return { error: "unknown", message: String(e).slice(0, 300) };
}
