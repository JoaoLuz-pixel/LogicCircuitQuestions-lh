import { inflateRawSync } from "node:zlib";
import * as zlib from "node:zlib";

/**
 * A small, strict reader for plugin release zips (stored or deflated entries,
 * no encryption, no zip64). It only returns bytes: nothing is ever run.
 */
export class ZipError extends Error {}

export interface ZipLimits { maxEntries: number; maxUnpackedBytes: number }

export function readZip(bytes: Uint8Array, limits: ZipLimits): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  // End of central directory: the last signature within the final 64 KiB + 22 bytes.
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 22 - 0xffff); i--) {
    if (u32(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new ZipError("This is not a zip file.");
  const count = u16(end + 10);
  const dirSize = u32(end + 12), dirOffset = u32(end + 16);
  if (count === 0xffff || dirOffset === 0xffffffff) throw new ZipError("Zip64 archives are not supported.");
  if (count > limits.maxEntries) throw new ZipError("The zip holds too many files.");
  if (dirOffset + dirSize > end) throw new ZipError("The zip is damaged.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const crc32 = (zlib as unknown as { crc32?: (data: Uint8Array) => number }).crc32;
  const files = new Map<string, Uint8Array>();
  let unpacked = 0;
  let at = dirOffset;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || u32(at) !== 0x02014b50) throw new ZipError("The zip is damaged.");
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16);
    const compressed = u32(at + 20), size = u32(at + 24);
    const nameLength = u16(at + 28), extraLength = u16(at + 30), commentLength = u16(at + 32);
    const local = u32(at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue; // folder entry
    if (flags & 1) throw new ZipError("Encrypted zips are not supported.");
    if (files.has(name)) throw new ZipError(`The zip holds ${name} twice.`);
    unpacked += size;
    if (unpacked > limits.maxUnpackedBytes) throw new ZipError("The zip unpacks to too much data.");
    if (local + 30 > bytes.byteLength || u32(local) !== 0x04034b50) throw new ZipError("The zip is damaged.");
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + compressed > bytes.byteLength) throw new ZipError("The zip is damaged.");
    const raw = bytes.subarray(start, start + compressed);
    let data: Uint8Array;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }));
    else throw new ZipError(`${name} uses an unsupported compression method.`);
    if (data.byteLength !== size) throw new ZipError(`${name} is damaged.`);
    if (crc32 && (crc32(data) >>> 0) !== crc) throw new ZipError(`${name} is damaged (checksum).`);
    files.set(name, data);
  }
  return files;
}
