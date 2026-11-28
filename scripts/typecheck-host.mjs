/** Typecheck the plugin against the API of another LearnHarness checkout, e.g. the
 * newest upstream or fork build, without replacing the committed v0.6.0 .sdk/:
 *   npm run typecheck:host -- ../learnharness
 * The checkout needs its own node_modules (npm ci) to emit declarations. */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = path.resolve(process.argv[2] ?? path.join(root, "..", "learnharness"));
// Staged under node_modules so the SDK resolves its peer types from this project.
fs.mkdirSync(path.join(root, "node_modules", ".cache"), { recursive: true });
const stage = fs.mkdtempSync(path.join(root, "node_modules", ".cache", "lh-sdk-"));
try {
  const sdk = path.join(stage, "sdk");
  const generated = spawnSync(process.execPath, [path.join(root, "scripts", "sdk.mjs"), checkout, sdk], { stdio: "inherit" });
  if (generated.status !== 0) process.exit(generated.status ?? 1);
  const config = path.join(root, `tsconfig.host-${process.pid}.json`);
  fs.writeFileSync(config, JSON.stringify({
    extends: "./tsconfig.json",
    compilerOptions: { baseUrl: ".", paths: { "learnharness-plugin-api": [path.join(sdk, "index.d.ts")] } },
  }));
  try {
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    const result = spawnSync(process.execPath, [tsc, "--noEmit", "-p", config], { cwd: root, stdio: "inherit" });
    if (result.status === 0) console.log(`Typecheck passed against ${checkout}`);
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(config, { force: true }); }
} finally { fs.rmSync(stage, { recursive: true, force: true }); }
