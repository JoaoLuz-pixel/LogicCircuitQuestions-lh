/** Zip the built dist/ contents (manifest.json at the top level) as
 * release/logic-circuits-<version>.zip: the file "Install plugin from file…" accepts
 * and the asset name GitHub-release updates look for. Node built-ins only. */
import * as fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
const manifest = JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"));
const files = [];
const walk = (dir, prefix = "") => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) throw new Error(`Refusing symlink in dist: ${entry.name}`);
    const full = path.join(dir, entry.name), name = prefix + entry.name;
    if (entry.isDirectory()) walk(full, name + "/");
    else files.push({ name, data: fs.readFileSync(full) });
  }
};
walk(dist);

// Minimal ZIP (deflate, no extras); DOS timestamp fixed for reproducible output.
const time = 0, date = (2026 - 1980) << 9 | 1 << 5 | 1;
const locals = [], centrals = [];
let offset = 0;
for (const file of files) {
  const name = Buffer.from(file.name, "utf8");
  const deflated = zlib.deflateRawSync(file.data, { level: 9 });
  const crc = zlib.crc32(file.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
  local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(deflated.length, 18); local.writeUInt32LE(file.data.length, 22); local.writeUInt16LE(name.length, 26);
  locals.push(local, name, deflated);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10); central.writeUInt16LE(time, 12); central.writeUInt16LE(date, 14); central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(deflated.length, 20); central.writeUInt32LE(file.data.length, 24); central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, name);
  offset += local.length + name.length + deflated.length;
}
const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
const outDir = path.join(root, "release");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${manifest.id}-${manifest.version}.zip`);
fs.writeFileSync(out, Buffer.concat([...locals, ...centrals, end]));
console.log(`Packaged ${files.length} files: ${out}`);
