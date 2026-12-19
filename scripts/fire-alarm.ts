// Fires the health alarm on purpose through the real alarm path.
// Usage: GSC_MCP_URL=https://mcp.example.com ADMIN_TOKEN=... npm run alarm:fire
// The token is read from the environment and never printed.
const base = (process.env.GSC_MCP_URL || process.env.PUBLIC_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const admin = process.env.ADMIN_TOKEN;
if (!admin) {
  console.error("ADMIN_TOKEN is not set in the environment");
  process.exit(1);
}
const res = await fetch(`${base}/admin/fire-alarm`, { method: "POST", headers: { authorization: `Bearer ${admin}` } });
const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
console.log(`HTTP ${res.status}`, JSON.stringify(body));
if (!res.ok || body.delivered !== true) {
  console.error("Alarm was NOT delivered. Check ALARM_WEBHOOK_URL on the server.");
  process.exit(1);
}
console.log("Alarm delivered. Check the alarm channel.");
