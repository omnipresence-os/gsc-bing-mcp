// Pre-push guard: fails if a secret-looking file or value is in the index or anywhere in git history.
// Prints only file names and rule names, never the matched value.
import { execFileSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const BAD_NAME = [/(^|\/)\.env(\.|$)/i, /\.pem$/i, /\.p12$/i, /\.pfx$/i, /(^|\/)id_rsa/i, /client_secret.*\.json$/i, /credentials?.*\.json$/i, /service-account.*\.json$/i, /oauth.*\.json$/i];
const ALLOW_NAME = [/^\.env\.example$/];

const RULES = [
  ["google access token", /ya29\.[A-Za-z0-9_-]{20,}/],
  ["google refresh token", /1\/\/0[A-Za-z0-9_-]{30,}/],
  ["google client secret", /GOCSPX-[A-Za-z0-9_-]{10,}/],
  ["google api key", /AIza[0-9A-Za-z_-]{35}/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["github token", /gh[pousr]_[A-Za-z0-9]{30,}/],
  ["slack webhook", /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/],
  ["postgres url with password", /postgres(ql)?:\/\/[^:\s/]+:[^@\s]{6,}@(?!localhost|127\.0\.0\.1|host|db)/],
  ["railway token", /railway_[a-z]*token\s*[:=]\s*["']?[0-9a-f-]{30,}/i],
];

const problems = [];

const indexFiles = git("ls-files").split("\n").filter(Boolean);
for (const f of indexFiles) {
  if (BAD_NAME.some((r) => r.test(f)) && !ALLOW_NAME.some((r) => r.test(f))) problems.push(`index: forbidden file name ${f}`);
}

const historyFiles = new Set(
  (() => {
    try {
      return git("log", "--all", "--name-only", "--pretty=format:").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  })(),
);
for (const f of historyFiles) {
  if (BAD_NAME.some((r) => r.test(f)) && !ALLOW_NAME.some((r) => r.test(f))) problems.push(`history: forbidden file name ${f}`);
}

function scanText(where, text) {
  for (const [name, re] of RULES) if (re.test(text)) problems.push(`${where}: ${name}`);
}

for (const f of indexFiles) {
  if (f === "package-lock.json") continue;
  let text = "";
  try {
    text = git("show", `:${f}`);
  } catch {
    continue;
  }
  scanText(`index ${f}`, text);
}

try {
  const revs = git("rev-list", "--all").split("\n").filter(Boolean);
  for (const rev of revs) {
    const patch = git("show", "--no-color", "--pretty=format:", rev, "--", ".", ":(exclude)package-lock.json");
    scanText(`commit ${rev.slice(0, 8)}`, patch);
  }
} catch {
  // no commits yet
}

if (problems.length) {
  console.error("SECRET CHECK FAILED:\n" + [...new Set(problems)].map((p) => "  - " + p).join("\n"));
  process.exit(1);
}
console.log(`secret check passed: ${indexFiles.length} tracked files and full history scanned`);
