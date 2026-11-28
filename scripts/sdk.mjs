/** Regenerate the type-only SDK in .sdk/ from a LearnHarness checkout.
 *   npm run sdk -- [path-to-learnharness-checkout]   (default: ../learnharness)
 * The committed .sdk/ comes from tag v0.6.0, the oldest app with the question and
 * problem plugin API; regenerate from that tag to keep the compatibility floor. */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = path.resolve(process.argv[2] ?? path.join(root, "..", "learnharness"));
const generator = path.join(checkout, "scripts", "build-plugin-types.mjs");
if (!fs.existsSync(generator)) throw new Error(`No LearnHarness checkout with scripts/build-plugin-types.mjs at ${checkout}`);
const result = spawnSync(process.execPath, [generator, process.argv[3] ?? path.join(root, ".sdk")], { cwd: checkout, stdio: "inherit" });
process.exit(result.status ?? 1);
