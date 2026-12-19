// Regenerates the tool tables in README.md from the tool registry.
import fs from "node:fs";
import { injectTables } from "../src/tools/docs.js";

const path = "README.md";
const before = fs.readFileSync(path, "utf8");
const after = injectTables(before);
if (after !== before) {
  fs.writeFileSync(path, after);
  console.log("README.md tool tables updated");
} else {
  console.log("README.md tool tables already current");
}
