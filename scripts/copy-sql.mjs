// Copies SQL migrations next to the compiled JS so dist/db/index.js can find them.
import fs from "node:fs";
import path from "node:path";

const src = path.resolve("src/db/migrations");
const dst = path.resolve("dist/db/migrations");
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) {
  if (f.endsWith(".sql")) fs.copyFileSync(path.join(src, f), path.join(dst, f));
}
console.log("copied migrations to dist/db/migrations");
