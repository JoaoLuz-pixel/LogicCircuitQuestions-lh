/** Run tests/browser/run.cjs in Electron against the built dist/.
 *   npm run build && npm run test:browser [-- screenshot-dir]
 * Electron comes from $ELECTRON, or from a sibling LearnHarness checkout
 * (../learnharness/node_modules/electron); this project does not install it. */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
let electron = process.env.ELECTRON;
if (!electron) {
  const sibling = path.join(root, "..", "learnharness", "package.json");
  try { electron = createRequire(sibling)("electron"); } catch { /* reported below */ }
}
if (!electron || !fs.existsSync(electron)) {
  console.error("Electron not found. Set ELECTRON=/path/to/electron or keep a LearnHarness checkout with node_modules next to this project.");
  process.exit(1);
}
if (!fs.existsSync(path.join(root, "dist", "main.js"))) { console.error("Run npm run build first."); process.exit(1); }
const result = spawnSync(electron, [path.join(root, "tests", "browser", "run.cjs"), ...process.argv.slice(2)], { cwd: root, encoding: "utf8" });
// Chromium prints GPU/dbus noise on some Linux setups; show only the harness's own lines.
const output = `${result.stdout}\n${result.stderr}`.split("\n").filter(line => line.trim() && !/^\[\d+:\d+\/|dbus|Fontconfig|libva/.test(line));
console.log(output.join("\n"));
process.exit(result.status ?? 1);
