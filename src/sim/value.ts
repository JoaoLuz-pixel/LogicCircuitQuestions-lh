/**
 * Logisim-style signal values. Each bit is 0, 1, Z (floating: nothing drives it)
 * or E (error: conflicting drivers, or an operation on undefined inputs).
 * A value is an array of bits, index 0 = least significant bit.
 */
export const Z = 2;
export const E = 3;
export type Bit = 0 | 1 | 2 | 3;
export type Value = Bit[];
export const MAX_WIDTH = 32;

export const filled = (width: number, bit: Bit): Value => Array.from({ length: width }, () => bit);

/** Integer to `width` bits, two's complement for negatives. */
export function fromNumber(n: number | bigint, width: number): Value {
  const mod = 1n << BigInt(width);
  let x = BigInt(n) % mod;
  if (x < 0n) x += mod;
  const out: Value = [];
  for (let i = 0; i < width; i++) out.push(Number((x >> BigInt(i)) & 1n) as Bit);
  return out;
}

/** Unsigned value, or null when any bit is floating or an error. */
export function toNumber(v: readonly Bit[]): number | null {
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    const b = v[i];
    if (b !== 0 && b !== 1) return null;
    if (b === 1) n += 2 ** i;
  }
  return n;
}

export function toSigned(n: number, width: number): number {
  return n >= 2 ** (width - 1) ? n - 2 ** width : n;
}

export const isDefined = (v: readonly Bit[]) => v.every(b => b === 0 || b === 1);
export const hasError = (v: readonly Bit[]) => v.some(b => b === E);
export const allFloating = (v: readonly Bit[]) => v.length > 0 && v.every(b => b === Z);

/** Most significant bit first, with x for floating and E for error bits. */
export function formatBits(v: readonly Bit[]): string {
  return v.slice().reverse().map(b => (b === Z ? "x" : b === E ? "E" : String(b))).join("");
}

/** A number when fully defined, otherwise the bit string; used in results the model reads. */
export function describe(v: readonly Bit[]): number | string {
  const n = toNumber(v);
  return n === null ? formatBits(v) : n;
}

/** Hover text, e.g. "0101 = 5" or "1 bit: 1". */
export function tooltip(v: readonly Bit[]): string {
  if (v.length === 1) return v[0] === Z ? "floating" : v[0] === E ? "error" : String(v[0]);
  const n = toNumber(v);
  const bits = formatBits(v);
  if (n === null) return `${v.length} bits: ${bits}${hasError(v) ? " (error)" : allFloating(v) ? " (floating)" : ""}`;
  return `${v.length} bits: ${bits} = ${n} = 0x${n.toString(16).toUpperCase()}`;
}

// ---- per-bit logic ------------------------------------------------------
// Floating inputs count as unconnected and are ignored, like Logisim; if every
// input is floating the result is an error.

export function andBit(bits: readonly Bit[]): Bit {
  const live = bits.filter(b => b !== Z);
  if (live.length === 0) return E;
  if (live.includes(0)) return 0;
  return live.includes(E) ? E : 1;
}

export function orBit(bits: readonly Bit[]): Bit {
  const live = bits.filter(b => b !== Z);
  if (live.length === 0) return E;
  if (live.includes(1)) return 1;
  return live.includes(E) ? E : 0;
}

/** Count of ones among live inputs, or null if an input is an error / none are live. */
export function onesBit(bits: readonly Bit[]): number | null {
  const live = bits.filter(b => b !== Z);
  if (live.length === 0 || live.includes(E)) return null;
  return live.filter(b => b === 1).length;
}

export const notBit = (b: Bit): Bit => (b === 0 ? 1 : b === 1 ? 0 : E);

/** Bitwise across equal-width inputs. */
export function bitwise(inputs: readonly Value[], width: number, op: (bits: Bit[]) => Bit): Value {
  const out: Value = [];
  for (let i = 0; i < width; i++) out.push(op(inputs.map(v => v[i] ?? Z)));
  return out;
}

/** Combine every driver of one wire bit. */
export function resolveBit(a: Bit, b: Bit): Bit {
  if (a === Z) return b;
  if (b === Z) return a;
  if (a === E || b === E || a !== b) return E;
  return a;
}
