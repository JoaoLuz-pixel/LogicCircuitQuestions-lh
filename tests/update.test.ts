import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { createUpdater } from "../src/update/updater.ts";
import { readZip } from "../src/update/zip.ts";

/** A deflated zip, like scripts/package.mjs makes. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [n, text] of Object.entries(files)) {
    const name = Buffer.from(n), data = Buffer.from(text), packed = zlib.deflateRawSync(data), crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed); centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const size = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}
const pkg = (version: string, extra: Record<string, string> = {}, manifest: Record<string, unknown> = {}) => zip({
  "manifest.json": JSON.stringify({ apiVersion: 1, id: "logic-circuits", name: "x", version, minAppVersion: "0.6.0", main: "main.js", backend: "backend.cjs", styles: "styles.css", ...manifest }),
  "main.js": `// main ${version}`, "backend.cjs": `// backend ${version}`, "styles.css": "", ...extra,
});

function fakeGitHub(zips: Record<string, Uint8Array>, extraReleases: unknown[] = []) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://api.github.com/repos/me/repo/releases")) {
      const body = [...Object.keys(zips).map(v => ({
        tag_name: `v${v}`, name: v, draft: false, prerelease: false, published_at: "2026-11-29T10:00:00Z", body: `Notes ${v}`, html_url: `https://github.com/me/repo/releases/tag/v${v}`,
        assets: [{ name: `logic-circuits-${v}.zip`, browser_download_url: `https://github.com/me/repo/releases/download/v${v}/logic-circuits-${v}.zip`, size: zips[v]!.byteLength }],
      })), ...extraReleases];
      return new Response(JSON.stringify(body), { status: 200 });
    }
    const m = url.match(/download\/v([\d.]+)\//);
    if (m && zips[m[1]!]) return new Response(Buffer.from(zips[m[1]!]!), { status: 200 });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function pluginFolder(version: string): { dist: string; root: string } {
  const plugins = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugins-"));
  const root = path.join(plugins, "logic-circuits"), dist = path.join(root, "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "data", "keep.json"), "{}");
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ id: "logic-circuits", version }));
  fs.writeFileSync(path.join(dist, "main.js"), `// main ${version}`);
  return { dist, root };
}

test("zip reader: reads deflated entries and refuses damage", () => {
  const bytes = pkg("0.3.0");
  const files = readZip(bytes, { maxEntries: 10, maxUnpackedBytes: 1e6 });
  assert.deepEqual([...files.keys()].sort(), ["backend.cjs", "main.js", "manifest.json", "styles.css"]);
  assert.equal(new TextDecoder().decode(files.get("main.js")), "// main 0.3.0");
  assert.throws(() => readZip(bytes.slice(0, 40), { maxEntries: 10, maxUnpackedBytes: 1e6 }), /not a zip/);
  assert.throws(() => readZip(bytes, { maxEntries: 2, maxUnpackedBytes: 1e6 }), /too many/);
  const broken = bytes.slice(); broken[48] = broken[48]! ^ 0xff; // inside the first file's data
  assert.throws(() => readZip(broken, { maxEntries: 10, maxUnpackedBytes: 1e6 }));
});

test("releases: lists 0.3.0 and newer, newest first, skipping drafts and older ones", async () => {
  const gh = fakeGitHub({ "0.3.0": pkg("0.3.0"), "0.4.0": pkg("0.4.0") }, [
    { tag_name: "v0.2.0", draft: false, assets: [{ name: "logic-circuits-0.2.0.zip", browser_download_url: "https://github.com/x", size: 1 }] },
    { tag_name: "v0.9.0", draft: true, assets: [{ name: "logic-circuits-0.9.0.zip", browser_download_url: "https://github.com/x", size: 1 }] },
    { tag_name: "v0.5.0", draft: false, assets: [] },
  ]);
  const { dist } = pluginFolder("0.3.0");
  const updater = createUpdater({ directory: dist, currentVersion: "0.3.0", repository: "me/repo", fetch: gh.fetchImpl });
  const list = await updater.list(false);
  assert.deepEqual(list.releases.map(r => r.version), ["0.4.0", "0.3.0"]);
  assert.equal(list.current, "0.3.0");
  assert.equal(list.blocked, undefined);
  await updater.list(false);
  assert.equal(gh.calls.length, 1, "the list is cached");
});

test("install: updates and downgrades by swapping dist/, keeping data/", async () => {
  const gh = fakeGitHub({ "0.3.0": pkg("0.3.0"), "0.4.0": pkg("0.4.0") });
  const { dist, root } = pluginFolder("0.3.0");
  const updater = createUpdater({ directory: dist, currentVersion: "0.3.0", repository: "me/repo", fetch: gh.fetchImpl, appVersion: "0.7.5" });
  await assert.rejects(updater.install({ version: "0.3.0" }), /already installed/);
  const up = await updater.install({ version: "0.4.0" });
  assert.deepEqual(up, { installed: "0.4.0", from: "0.3.0", direction: "update" });
  assert.equal(fs.readFileSync(path.join(dist, "main.js"), "utf8"), "// main 0.4.0");
  assert.equal(fs.readFileSync(path.join(root, "data", "keep.json"), "utf8"), "{}");
  assert.deepEqual(fs.readdirSync(root).sort(), ["data", "dist"], "no staging or backup folders are left");
  assert.equal((await updater.list(false)).pendingRestart, "0.4.0");
  const down = await updater.install({ version: "0.3.0" });
  assert.equal(down.direction, "downgrade");
  assert.equal(fs.readFileSync(path.join(dist, "main.js"), "utf8"), "// main 0.3.0");
  await assert.rejects(updater.install({ version: "0.2.0" }), /not a release that can be installed/);
});

test("install: refuses bad packages and development installs, leaving the plugin as it was", async () => {
  const gh = fakeGitHub({
    "0.4.0": pkg("0.4.0", {}, { id: "other" }),
    "0.5.0": pkg("0.5.0", { "../evil.js": "x" }),
    "0.6.0": pkg("0.6.0", {}, { minAppVersion: "9.0.0" }),
    "0.7.0": pkg("0.6.9"),
  });
  const { dist, root } = pluginFolder("0.3.0");
  const updater = createUpdater({ directory: dist, currentVersion: "0.3.0", repository: "me/repo", fetch: gh.fetchImpl, appVersion: "0.7.5" });
  await assert.rejects(updater.install({ version: "0.4.0" }), /holds the plugin "other"/);
  await assert.rejects(updater.install({ version: "0.5.0" }), /unsafe file name/);
  await assert.rejects(updater.install({ version: "0.6.0" }), /needs LearnHarness 9\.0\.0/);
  await assert.rejects(updater.install({ version: "0.7.0" }), /is version 0\.6\.9/);
  assert.equal(fs.readFileSync(path.join(dist, "main.js"), "utf8"), "// main 0.3.0");
  assert.deepEqual(fs.readdirSync(root).sort(), ["data", "dist"]);

  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const dev = createUpdater({ directory: dist, currentVersion: "0.3.0", repository: "me/repo", fetch: gh.fetchImpl });
  assert.match((await dev.list(false)).blocked ?? "", /development install/);
  await assert.rejects(dev.install({ version: "0.4.0" }), /development install/);
});
