import { E, Z, andBit, bitwise, fromNumber, filled, hasError, isDefined, notBit, onesBit, orBit, toNumber, toSigned, type Bit, type Value } from "../sim/value.ts";

/**
 * The component library, organised like Logisim's explorer. One definition per
 * component drives everything else: palette, attribute editor, port layout,
 * validation, simulation and the netlist the teacher reads.
 *
 * Coordinates: a component's (x, y) is the top-left of its body; ports sit 10
 * units outside the body (left, right, bottom or top) on a 10-unit grid.
 */
export const CATEGORIES = ["Wiring", "Gates", "Plexers", "Arithmetic", "Memory", "I/O"] as const;
export type Category = typeof CATEGORIES[number];

export type AttrValue = number | boolean | string | number[];
export type Attrs = Record<string, AttrValue>;
export type AttrSpec =
  | { key: string; label: string; kind: "int"; min: number; max: number; default: number }
  | { key: string; label: string; kind: "bool"; default: boolean }
  | { key: string; label: string; kind: "choice"; choices: readonly { value: string; label: string }[]; default: string }
  | { key: string; label: string; kind: "text"; maxLength: number; default: string }
  | { key: string; label: string; kind: "ints"; maxItems: number; min: number; max: number; default: number[] };

export type Dir = "in" | "out" | "io";
export type Side = "left" | "right" | "bottom" | "top";
export type PortSpec = { name: string; dir: Dir; width: number; x: number; y: number; side: Side; label?: string };
export type Layout = { w: number; h: number; ports: PortSpec[] };

/** Ports of a circuit used as a block: its input and output pins, top to bottom. */
export type SubPorts = { inputs: { id: string; label: string; width: number }[]; outputs: { id: string; label: string; width: number }[] };
export type LayoutContext = { subPorts(circuit: string): SubPorts | null };

/**
 * logic: evaluated by the simulator · display: only reads its inputs (LED, probe…)
 * pin / sub / tunnel / splitter / pull / text: structural, handled by the compiler.
 */
export type Role = "logic" | "display" | "pin" | "sub" | "tunnel" | "splitter" | "pull" | "text";

export type Inputs = Record<string, Value>;
export type Outputs = Record<string, Value>;
export interface ComponentDef {
  type: string;
  category: Category;
  /** Palette and attribute-panel name. */
  name: string;
  role: Role;
  attrs: readonly AttrSpec[];
  /** Counts toward the payload's maxGates. */
  gate?: boolean;
  /** Allowed even when the payload restricts components (pins, probes, labels…). */
  free?: boolean;
  /** Has memory: values depend on history, not only on current inputs. */
  stateful?: boolean;
  layout(attrs: Attrs, ctx: LayoutContext): Layout;
  init?(attrs: Attrs): unknown;
  eval?(ins: Inputs, attrs: Attrs, state: unknown): Outputs;
}

// ---- attribute specs ------------------------------------------------------
const width = (def = 1, label = "Data bits"): AttrSpec => ({ key: "width", label, kind: "int", min: 1, max: 32, default: def });
const inputs: AttrSpec = { key: "inputs", label: "Inputs", kind: "int", min: 2, max: 16, default: 2 };
const select: AttrSpec = { key: "select", label: "Select bits", kind: "int", min: 1, max: 4, default: 1 };
const enable: AttrSpec = { key: "enable", label: "Enable input", kind: "bool", default: false };
const label: AttrSpec = { key: "label", label: "Label", kind: "text", maxLength: 32, default: "" };
const edgeTrigger: AttrSpec = { key: "trigger", label: "Trigger", kind: "choice", default: "rising", choices: [{ value: "rising", label: "Rising edge" }, { value: "falling", label: "Falling edge" }] };
const anyTrigger: AttrSpec = { ...edgeTrigger, choices: [...edgeTrigger.choices, { value: "high", label: "High level" }, { value: "low", label: "Low level" }] } as AttrSpec;
const xorMode: AttrSpec = { key: "mode", label: "Multiple inputs", kind: "choice", default: "one", choices: [{ value: "one", label: "Exactly one is 1" }, { value: "odd", label: "Odd number of 1s" }] };
const memory = (def: number): AttrSpec => ({ key: "addrWidth", label: "Address bits", kind: "int", min: 1, max: 10, default: def });
const contents: AttrSpec = { key: "contents", label: "Contents", kind: "ints", maxItems: 1024, min: 0, max: 0xffffffff, default: [] };

export function attr<T extends AttrValue>(attrs: Attrs, key: string): T { return attrs[key] as T; }
const num = (a: Attrs, key: string) => a[key] as number;
const log2ceil = (n: number) => Math.max(1, Math.ceil(Math.log2(n)));

// ---- layout helpers -------------------------------------------------------
type P = { name: string; dir: Dir; width: number; label?: string };
const pin = (name: string, dir: Dir, w = 1, lbl?: string): P => (lbl === undefined ? { name, dir, width: w } : { name, dir, width: w, label: lbl });

function place(list: P[], side: Side, w: number, h: number): PortSpec[] {
  const n = list.length;
  return list.map((p, i) => {
    const along = (side === "left" || side === "right" ? h : w) / 2 - (n - 1) * 10 + 20 * i;
    const x = side === "left" ? -10 : side === "right" ? w + 10 : along;
    const y = side === "top" ? -10 : side === "bottom" ? h + 10 : along;
    return { ...p, x, y, side };
  });
}

function box(left: P[], right: P[], bottom: P[] = [], top: P[] = [], minW = 60, minH = 40): Layout {
  const h = Math.max(minH, Math.max(left.length, right.length) * 20);
  const w = Math.max(minW, Math.max(bottom.length, top.length) * 20 + 20);
  return { w, h, ports: [...place(left, "left", w, h), ...place(right, "right", w, h), ...place(bottom, "bottom", w, h), ...place(top, "top", w, h)] };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const get = (ins: Inputs, name: string, w: number): Value => ins[name] ?? filled(w, Z);
const b0 = (ins: Inputs, name: string): Bit => ins[name]?.[0] ?? Z;

// ---- gates ----------------------------------------------------------------
function gateLayout(n: number): Layout {
  // One-input gates (NOT, buffers) are small, like Logisim's: 30 × 20.
  if (n === 1) return { w: 30, h: 20, ports: [{ name: "in", dir: "in", width: 1, x: -10, y: 10, side: "left" }, { name: "out", dir: "out", width: 1, x: 40, y: 10, side: "right" }] };
  const h = Math.max(40, n * 20);
  const ports = place(range(n).map(i => pin(n === 1 ? "in" : `in${i}`, "in")), "left", 60, h);
  return { w: 60, h, ports: [...ports, { name: "out", dir: "out", width: 1, x: 70, y: h / 2, side: "right" }] };
}
function withWidth(layout: Layout, w: number): Layout {
  return { ...layout, ports: layout.ports.map(p => (p.name === "ctrl" ? p : { ...p, width: w })) };
}

function gate(type: string, name: string, op: (bits: Bit[], attrs: Attrs) => Bit, opts: { single?: boolean; mode?: boolean } = {}): ComponentDef {
  return {
    type, category: "Gates", name, role: "logic", gate: true,
    attrs: opts.single ? [width(), label] : opts.mode ? [width(), inputs, xorMode, label] : [width(), inputs, label],
    layout: a => withWidth(gateLayout(opts.single ? 1 : num(a, "inputs")), num(a, "width")),
    eval(ins, a) {
      const n = opts.single ? 1 : num(a, "inputs");
      const values = opts.single ? [get(ins, "in", num(a, "width"))] : range(n).map(i => get(ins, `in${i}`, num(a, "width")));
      return { out: bitwise(values, num(a, "width"), bits => op(bits, a)) };
    },
  };
}
const xorOne = (bits: Bit[], a: Attrs): Bit => {
  const ones = onesBit(bits);
  if (ones === null) return E;
  return (a.mode === "odd" ? ones % 2 === 1 : ones === 1) ? 1 : 0;
};
const single = (bits: Bit[]) => bits[0] ?? Z;

function controlled(type: string, name: string, invert: boolean): ComponentDef {
  return {
    type, category: "Gates", name, role: "logic", gate: true, attrs: [width(), label],
    layout: a => {
      const base = gateLayout(1);
      return withWidth({ ...base, ports: [...base.ports, { name: "ctrl", dir: "in", width: 1, x: 10, y: base.h + 10, side: "bottom" }] }, num(a, "width"));
    },
    eval(ins, a) {
      const w = num(a, "width"), c = b0(ins, "ctrl");
      if (c === 0) return { out: filled(w, Z) };
      if (c !== 1) return { out: filled(w, E) };
      const v = get(ins, "in", w);
      return { out: v.map(b => (invert ? notBit(b) : b === Z ? E : b)) };
    },
  };
}

// ---- plexers ----------------------------------------------------------------
function enabled(ins: Inputs, a: Attrs): Bit {
  if (!a.enable) return 1;
  const e = b0(ins, "en");
  return e === Z ? 1 : e; // unconnected enable = enabled
}

const plexers: ComponentDef[] = [
  {
    type: "MUX", category: "Plexers", name: "Multiplexer", role: "logic", attrs: [select, width(), enable, label],
    layout: a => {
      const n = 2 ** num(a, "select");
      return box(range(n).map(i => pin(`in${i}`, "in", num(a, "width"), String(i))), [pin("out", "out", num(a, "width"))],
        [pin("sel", "in", num(a, "select"), "s"), ...(a.enable ? [pin("en", "in", 1, "en")] : [])], [], 40);
    },
    eval(ins, a) {
      const w = num(a, "width"), en = enabled(ins, a);
      if (en !== 1) return { out: filled(w, en === 0 ? Z : E) };
      const sel = get(ins, "sel", num(a, "select"));
      const s = toNumber(sel);
      if (s === null) return { out: filled(w, hasError(sel) ? E : Z) };
      return { out: [...get(ins, `in${s}`, w)] };
    },
  },
  {
    type: "DEMUX", category: "Plexers", name: "Demultiplexer", role: "logic", attrs: [select, width(), enable, label],
    layout: a => {
      const n = 2 ** num(a, "select");
      return box([pin("in", "in", num(a, "width"))], range(n).map(i => pin(`out${i}`, "out", num(a, "width"), String(i))),
        [pin("sel", "in", num(a, "select"), "s"), ...(a.enable ? [pin("en", "in", 1, "en")] : [])], [], 40);
    },
    eval(ins, a) {
      const w = num(a, "width"), n = 2 ** num(a, "select"), en = enabled(ins, a);
      const sel = toNumber(get(ins, "sel", num(a, "select")));
      const out: Outputs = {};
      for (const i of range(n)) {
        out[`out${i}`] = en === 0 ? filled(w, Z) : en === E || sel === null ? filled(w, E) : i === sel ? [...get(ins, "in", w)] : filled(w, 0);
      }
      return out;
    },
  },
  {
    type: "DECODER", category: "Plexers", name: "Decoder", role: "logic", attrs: [select, enable, label],
    layout: a => box([pin("sel", "in", num(a, "select"), "s")], range(2 ** num(a, "select")).map(i => pin(`out${i}`, "out", 1, String(i))),
      a.enable ? [pin("en", "in", 1, "en")] : [], [], 40),
    eval(ins, a) {
      const n = 2 ** num(a, "select"), en = enabled(ins, a);
      const sel = toNumber(get(ins, "sel", num(a, "select")));
      const out: Outputs = {};
      for (const i of range(n)) out[`out${i}`] = [en === 0 ? Z : en === E || sel === null ? E : i === sel ? 1 : 0];
      return out;
    },
  },
  {
    type: "PRIENC", category: "Plexers", name: "Priority encoder", role: "logic", attrs: [select, enable, label],
    layout: a => box(range(2 ** num(a, "select")).map(i => pin(`in${i}`, "in", 1, String(i))),
      [pin("out", "out", num(a, "select")), pin("gs", "out", 1, "gs"), pin("eo", "out", 1, "eo")],
      a.enable ? [pin("en", "in", 1, "en")] : [], [], 50),
    eval(ins, a) {
      const s = num(a, "select"), n = 2 ** s, en = enabled(ins, a);
      if (en !== 1) return { out: filled(s, en === 0 ? Z : E), gs: [en === 0 ? 0 : E], eo: [en === 0 ? 0 : E] };
      const bits = range(n).map(i => b0(ins, `in${i}`));
      if (bits.includes(E)) return { out: filled(s, E), gs: [E], eo: [E] };
      const top = bits.lastIndexOf(1);
      return top < 0 ? { out: filled(s, Z), gs: [0], eo: [1] } : { out: fromNumber(top, s), gs: [1], eo: [0] };
    },
  },
  {
    type: "BITSELECT", category: "Plexers", name: "Bit selector", role: "logic",
    attrs: [width(8), { key: "widthOut", label: "Output bits", kind: "int", min: 1, max: 32, default: 1 }, label],
    layout: a => box([pin("in", "in", num(a, "width"))], [pin("out", "out", num(a, "widthOut"))],
      [pin("sel", "in", log2ceil(Math.ceil(num(a, "width") / num(a, "widthOut"))), "s")], [], 40),
    eval(ins, a) {
      const w = num(a, "width"), ow = num(a, "widthOut");
      const sel = toNumber(get(ins, "sel", log2ceil(Math.ceil(w / ow))));
      if (sel === null) return { out: filled(ow, E) };
      const data = get(ins, "in", w);
      return { out: range(ow).map(j => data[sel * ow + j] ?? 0) };
    },
  },
];

// ---- arithmetic ---------------------------------------------------------------
/** Undefined operands give all-error (if any error bit) or all-floating outputs, like Logisim. */
function operands(values: Value[]): bigint[] | Bit {
  if (values.some(hasError)) return E;
  if (!values.every(isDefined)) return Z;
  return values.map(v => BigInt(toNumber(v)!));
}
const big = (n: bigint, w: number): Value => fromNumber(n, w);
/** A carry/borrow input left unconnected counts as 0. */
const carry = (ins: Inputs, name: string, w: number): Value => {
  const v = ins[name];
  return !v || v.every(b => b === Z) ? filled(w, 0) : v;
};
const arithmetic = "Arithmetic" as const;

const arith: ComponentDef[] = [
  {
    type: "ADDER", category: arithmetic, name: "Adder", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("a", "in", num(a, "width"), "a"), pin("b", "in", num(a, "width"), "b")], [pin("sum", "out", num(a, "width")), pin("cout", "out", 1, "c")], [pin("cin", "in", 1, "c")]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "a", w), get(ins, "b", w), carry(ins, "cin", 1)]);
      if (!Array.isArray(ops)) return { sum: filled(w, ops), cout: [ops] };
      const total = ops[0]! + ops[1]! + ops[2]!;
      return { sum: big(total, w), cout: [total >> BigInt(w) ? 1 : 0] };
    },
  },
  {
    type: "SUBTRACTOR", category: arithmetic, name: "Subtractor", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("a", "in", num(a, "width"), "a"), pin("b", "in", num(a, "width"), "b")], [pin("diff", "out", num(a, "width")), pin("bout", "out", 1, "b")], [pin("bin", "in", 1, "b")]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "a", w), get(ins, "b", w), carry(ins, "bin", 1)]);
      if (!Array.isArray(ops)) return { diff: filled(w, ops), bout: [ops] };
      const total = ops[0]! - ops[1]! - ops[2]!;
      return { diff: big(total, w), bout: [total < 0n ? 1 : 0] };
    },
  },
  {
    type: "MULTIPLIER", category: arithmetic, name: "Multiplier", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("a", "in", num(a, "width"), "a"), pin("b", "in", num(a, "width"), "b")], [pin("prod", "out", num(a, "width")), pin("carry", "out", num(a, "width"), "c")], [pin("cin", "in", num(a, "width"), "c")]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "a", w), get(ins, "b", w), carry(ins, "cin", w)]);
      if (!Array.isArray(ops)) return { prod: filled(w, ops), carry: filled(w, ops) };
      const total = ops[0]! * ops[1]! + ops[2]!;
      return { prod: big(total, w), carry: big(total >> BigInt(w), w) };
    },
  },
  {
    type: "DIVIDER", category: arithmetic, name: "Divider", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("a", "in", num(a, "width"), "a"), pin("b", "in", num(a, "width"), "b")], [pin("quot", "out", num(a, "width")), pin("rem", "out", num(a, "width"), "r")], [], [pin("upper", "in", num(a, "width"), "u")]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "a", w), get(ins, "b", w), carry(ins, "upper", w)]);
      if (!Array.isArray(ops)) return { quot: filled(w, ops), rem: filled(w, ops) };
      const dividend = (ops[2]! << BigInt(w)) + ops[0]!;
      const divisor = ops[1]! === 0n ? 1n : ops[1]!; // Logisim: a zero divisor is taken as 1
      return { quot: big(dividend / divisor, w), rem: big(dividend % divisor, w) };
    },
  },
  {
    type: "NEGATOR", category: arithmetic, name: "Negator", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("in", "in", num(a, "width"))], [pin("out", "out", num(a, "width"))]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "in", w)]);
      return { out: Array.isArray(ops) ? big(-ops[0]!, w) : filled(w, ops) };
    },
  },
  {
    type: "COMPARATOR", category: arithmetic, name: "Comparator", role: "logic",
    attrs: [width(8), { key: "mode", label: "Numbers", kind: "choice", default: "signed", choices: [{ value: "signed", label: "2's complement" }, { value: "unsigned", label: "Unsigned" }] }, label],
    layout: a => box([pin("a", "in", num(a, "width"), "a"), pin("b", "in", num(a, "width"), "b")], [pin("gt", "out", 1, ">"), pin("eq", "out", 1, "="), pin("lt", "out", 1, "<")]),
    eval(ins, a) {
      const w = num(a, "width"), ops = operands([get(ins, "a", w), get(ins, "b", w)]);
      if (!Array.isArray(ops)) return { gt: [ops], eq: [ops], lt: [ops] };
      const [x, y] = a.mode === "unsigned" ? [Number(ops[0]), Number(ops[1])] : [toSigned(Number(ops[0]), w), toSigned(Number(ops[1]), w)];
      return { gt: [x! > y! ? 1 : 0], eq: [x === y ? 1 : 0], lt: [x! < y! ? 1 : 0] };
    },
  },
  {
    type: "SHIFTER", category: arithmetic, name: "Shifter", role: "logic",
    attrs: [width(8), { key: "mode", label: "Shift", kind: "choice", default: "lsl", choices: [{ value: "lsl", label: "Logical left" }, { value: "lsr", label: "Logical right" }, { value: "asr", label: "Arithmetic right" }, { value: "rol", label: "Rotate left" }, { value: "ror", label: "Rotate right" }] }, label],
    layout: a => box([pin("in", "in", num(a, "width")), pin("dist", "in", log2ceil(num(a, "width")), "d")], [pin("out", "out", num(a, "width"))]),
    eval(ins, a) {
      const w = num(a, "width"), data = get(ins, "in", w), dist = toNumber(get(ins, "dist", log2ceil(w)));
      if (dist === null || !isDefined(data)) return { out: filled(w, hasError(data) || dist === null ? E : Z) };
      const out = range(w).map(i => {
        switch (a.mode) {
          case "lsl": return i - dist >= 0 ? data[i - dist]! : 0;
          case "lsr": return i + dist < w ? data[i + dist]! : 0;
          case "asr": return data[Math.min(w - 1, i + dist)]!;
          case "rol": return data[(((i - dist) % w) + w) % w]!;
          default: return data[(i + dist) % w]!;
        }
      });
      return { out };
    },
  },
  {
    type: "BITADDER", category: arithmetic, name: "Bit adder", role: "logic", attrs: [width(8), label],
    layout: a => box([pin("in", "in", num(a, "width"))], [pin("out", "out", log2ceil(num(a, "width") + 1))]),
    eval(ins, a) {
      const w = num(a, "width"), v = get(ins, "in", w), ow = log2ceil(w + 1);
      if (hasError(v)) return { out: filled(ow, E) };
      return { out: fromNumber(v.filter(b => b === 1).length, ow) };
    },
  },
  {
    type: "BITFINDER", category: arithmetic, name: "Bit finder", role: "logic",
    attrs: [width(8), { key: "mode", label: "Find", kind: "choice", default: "low1", choices: [{ value: "low1", label: "Lowest 1" }, { value: "high1", label: "Highest 1" }, { value: "low0", label: "Lowest 0" }, { value: "high0", label: "Highest 0" }] }, label],
    layout: a => box([pin("in", "in", num(a, "width"))], [pin("present", "out", 1, "?"), pin("index", "out", log2ceil(num(a, "width")), "i")]),
    eval(ins, a) {
      const w = num(a, "width"), v = get(ins, "in", w), iw = log2ceil(w);
      if (!isDefined(v)) return { present: [E], index: filled(iw, E) };
      const mode = String(a.mode), want: Bit = mode.endsWith("1") ? 1 : 0;
      const at = mode.startsWith("low") ? v.indexOf(want) : v.lastIndexOf(want);
      return at < 0 ? { present: [0], index: filled(iw, 0) } : { present: [1], index: fromNumber(at, iw) };
    },
  },
];

// ---- memory -----------------------------------------------------------------
type ClockedState = { prevClk: Bit };
/** Edge triggers fire once per edge; level triggers are transparent while the level holds. */
function triggered(trigger: unknown, state: ClockedState, clk: Bit): boolean {
  const prev = state.prevClk;
  state.prevClk = clk;
  switch (trigger) {
    case "falling": return prev === 1 && clk === 0;
    case "high": return clk === 1;
    case "low": return clk === 0;
    default: return prev === 0 && clk === 1;
  }
}

type FlipFlopState = ClockedState & { q: Bit };
function flipFlop(type: string, name: string, inputsNames: string[], next: (ins: Inputs, q: Bit) => Bit, levels: boolean): ComponentDef {
  return {
    type, category: "Memory", name, role: "logic", stateful: true, attrs: [levels ? anyTrigger : edgeTrigger, label],
    layout: () => {
      const left = [...inputsNames.slice(0, 1).map(n => pin(n, "in", 1, n.toUpperCase())), pin("clk", "in", 1, ">"), ...inputsNames.slice(1).map(n => pin(n, "in", 1, n.toUpperCase()))];
      return box(left, [pin("q", "out", 1, "Q"), pin("nq", "out", 1, "Q̄")], [pin("set", "in", 1, "S"), pin("reset", "in", 1, "R")], [], 60, 60);
    },
    init: () => ({ prevClk: Z, q: 0 } satisfies FlipFlopState),
    eval(ins, a, s) {
      const state = s as FlipFlopState;
      const clk = b0(ins, "clk");
      const fire = triggered(a.trigger, state, clk);
      if (b0(ins, "reset") === 1) state.q = 0; // asynchronous reset has priority
      else if (b0(ins, "set") === 1) state.q = 1;
      else if (fire) state.q = next(ins, state.q);
      return { q: [state.q], nq: [notBit(state.q)] };
    },
  };
}
const defined = (b: Bit): b is 0 | 1 => b === 0 || b === 1;

type RegisterState = ClockedState & { q: Value };
type MemoryState = ClockedState & { cells: number[] };
const clear = (ins: Inputs) => b0(ins, "clr") === 1;
const active = (ins: Inputs, name: string) => b0(ins, name) !== 0; // unconnected = active

const memoryParts: ComponentDef[] = [
  flipFlop("DFF", "D flip-flop", ["d"], ins => { const d = b0(ins, "d"); return defined(d) ? d : E; }, true),
  flipFlop("TFF", "T flip-flop", ["t"], (ins, q) => { const t = b0(ins, "t"); return t === 1 ? notBit(q) : t === 0 ? q : E; }, false),
  flipFlop("JKFF", "J-K flip-flop", ["j", "k"], (ins, q) => {
    const j = b0(ins, "j"), k = b0(ins, "k");
    if (!defined(j) || !defined(k)) return E;
    return j && k ? notBit(q) : j ? 1 : k ? 0 : q;
  }, false),
  flipFlop("SRFF", "S-R flip-flop", ["s", "r"], (ins, q) => {
    const s = b0(ins, "s"), r = b0(ins, "r");
    if (!defined(s) || !defined(r)) return E;
    return s && !r ? 1 : r && !s ? 0 : q; // S=R=1 keeps the value, like Logisim
  }, true),
  {
    type: "REGISTER", category: "Memory", name: "Register", role: "logic", stateful: true, attrs: [width(8), anyTrigger, label],
    layout: a => box([pin("d", "in", num(a, "width"), "D"), pin("clk", "in", 1, ">")], [pin("q", "out", num(a, "width"), "Q")], [pin("en", "in", 1, "en"), pin("clr", "in", 1, "0")]),
    init: a => ({ prevClk: Z, q: filled(num(a, "width"), 0) } satisfies RegisterState),
    eval(ins, a, s) {
      const state = s as RegisterState, w = num(a, "width");
      const fire = triggered(a.trigger, state, b0(ins, "clk"));
      if (clear(ins)) state.q = filled(w, 0);
      else if (fire && active(ins, "en")) state.q = get(ins, "d", w).map(b => (defined(b) ? b : E));
      return { q: [...state.q] };
    },
  },
  {
    type: "COUNTER", category: "Memory", name: "Counter", role: "logic", stateful: true, attrs: [width(4), edgeTrigger, label],
    layout: a => box([pin("d", "in", num(a, "width"), "D"), pin("load", "in", 1, "ld"), pin("en", "in", 1, "ct"), pin("ud", "in", 1, "ud")],
      [pin("q", "out", num(a, "width"), "Q"), pin("carry", "out", 1, "c")], [pin("clk", "in", 1, ">"), pin("clr", "in", 1, "0")], [], 60, 80),
    init: a => ({ prevClk: Z, q: filled(num(a, "width"), 0) } satisfies RegisterState),
    eval(ins, a, s) {
      const state = s as RegisterState, w = num(a, "width"), max = 2 ** w - 1;
      const up = active(ins, "ud");
      const fire = triggered(a.trigger, state, b0(ins, "clk"));
      if (clear(ins)) state.q = filled(w, 0);
      else if (fire) {
        if (b0(ins, "load") === 1) state.q = get(ins, "d", w).map(b => (defined(b) ? b : E));
        else if (active(ins, "en")) {
          const q = toNumber(state.q);
          state.q = q === null ? filled(w, E) : fromNumber(up ? (q === max ? 0 : q + 1) : (q === 0 ? max : q - 1), w);
        }
      }
      const q = toNumber(state.q);
      return { q: [...state.q], carry: [q === null ? E : (up ? q === max : q === 0) ? 1 : 0] };
    },
  },
  {
    type: "SHIFTREG", category: "Memory", name: "Shift register", role: "logic", stateful: true,
    attrs: [width(1), { key: "stages", label: "Stages", kind: "int", min: 1, max: 8, default: 4 }, edgeTrigger, label],
    layout: a => box([pin("d", "in", num(a, "width"), "D"), pin("shift", "in", 1, "sh")], range(num(a, "stages")).map(i => pin(`q${i}`, "out", num(a, "width"), `Q${i}`)),
      [pin("clk", "in", 1, ">"), pin("clr", "in", 1, "0")]),
    init: a => ({ prevClk: Z, stages: range(num(a, "stages")).map(() => filled(num(a, "width"), 0)) }),
    eval(ins, a, s) {
      const state = s as ClockedState & { stages: Value[] }, w = num(a, "width");
      const fire = triggered(a.trigger, state, b0(ins, "clk"));
      if (clear(ins)) state.stages = state.stages.map(() => filled(w, 0));
      else if (fire && active(ins, "shift")) state.stages = [get(ins, "d", w).map(b => (defined(b) ? b : E)), ...state.stages.slice(0, -1)];
      return Object.fromEntries(state.stages.map((v, i) => [`q${i}`, [...v]]));
    },
  },
  {
    type: "RANDOM", category: "Memory", name: "Random generator", role: "logic", stateful: true,
    attrs: [width(8), { key: "seed", label: "Seed", kind: "int", min: 1, max: 0x7fffffff, default: 1 }, edgeTrigger, label],
    layout: a => box([pin("clk", "in", 1, ">"), pin("en", "in", 1, "en")], [pin("q", "out", num(a, "width"), "Q")], [pin("clr", "in", 1, "0")]),
    init: a => ({ prevClk: Z, seed: num(a, "seed"), x: num(a, "seed") }),
    eval(ins, a, s) {
      const state = s as ClockedState & { seed: number; x: number };
      const fire = triggered(a.trigger, state, b0(ins, "clk"));
      if (clear(ins)) state.x = state.seed;
      else if (fire && active(ins, "en")) { // xorshift32: deterministic, so tests are reproducible
        let x = state.x;
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
        state.x = x >>> 0 || 1;
      }
      return { q: fromNumber(state.x, num(a, "width")) };
    },
  },
  {
    type: "RAM", category: "Memory", name: "RAM", role: "logic", stateful: true, attrs: [memory(4), width(8), edgeTrigger, contents, label],
    layout: a => box([pin("addr", "in", num(a, "addrWidth"), "A"), pin("d", "in", num(a, "width"), "D"), pin("we", "in", 1, "st")],
      [pin("q", "out", num(a, "width"), "Q")], [pin("clk", "in", 1, ">"), pin("clr", "in", 1, "0")], [], 60, 60),
    init: a => ({ prevClk: Z, cells: initialCells(a) } satisfies MemoryState),
    eval(ins, a, s) {
      const state = s as MemoryState, w = num(a, "width");
      const addr = toNumber(get(ins, "addr", num(a, "addrWidth")));
      const fire = triggered(a.trigger, state, b0(ins, "clk"));
      if (clear(ins)) state.cells = state.cells.map(() => 0);
      else if (fire && b0(ins, "we") === 1 && addr !== null) {
        const d = toNumber(get(ins, "d", w));
        if (d !== null) state.cells[addr] = d;
      }
      return { q: addr === null ? filled(w, E) : fromNumber(state.cells[addr] ?? 0, w) };
    },
  },
  {
    type: "ROM", category: "Memory", name: "ROM", role: "logic", attrs: [memory(4), width(8), contents, label],
    layout: a => box([pin("addr", "in", num(a, "addrWidth"), "A")], [pin("q", "out", num(a, "width"), "Q")], [], [], 60, 60),
    eval(ins, a) {
      const w = num(a, "width"), addr = toNumber(get(ins, "addr", num(a, "addrWidth")));
      return { q: addr === null ? filled(w, E) : fromNumber((a.contents as number[])[addr] ?? 0, w) };
    },
  },
];
function initialCells(a: Attrs): number[] {
  const list = a.contents as number[];
  return range(2 ** num(a, "addrWidth")).map(i => list[i] ?? 0);
}

// ---- wiring -------------------------------------------------------------------
export function pinLayout(attrs: Attrs): Layout {
  const w = num(attrs, "width"), cols = Math.min(w, 8), rows = Math.ceil(w / 8);
  const bw = Math.max(20, Math.ceil((cols * 12 + 6) / 10) * 10), bh = Math.max(20, Math.ceil((rows * 14 + 6) / 10) * 10);
  const output = attrs.output === true;
  return { w: bw, h: bh, ports: [{ name: "p", dir: output ? "in" : "out", width: w, x: output ? -10 : bw + 10, y: bh / 2, side: output ? "left" : "right" }] };
}

/** Bit counts per fan-out end; default spreads the bits evenly over the ends. */
export function splitOf(attrs: Attrs): number[] {
  return (attrs.split as number[]).length ? (attrs.split as number[]) : [num(attrs, "width")];
}

const one = (name: string, dir: Dir, w: number, side: Side, bw = 20, bh = 20): Layout => ({
  w: bw, h: bh, ports: [{ name, dir, width: w, x: side === "left" ? -10 : side === "right" ? bw + 10 : bw / 2, y: side === "top" ? -10 : side === "bottom" ? bh + 10 : bh / 2, side }],
});

const wiring: ComponentDef[] = [
  {
    type: "PIN", category: "Wiring", name: "Pin", role: "pin", free: true,
    attrs: [width(), { key: "output", label: "Output pin", kind: "bool", default: false }, label],
    layout: pinLayout,
  },
  {
    type: "SPLITTER", category: "Wiring", name: "Splitter", role: "splitter", free: true,
    attrs: [width(2, "Bit width in"), { key: "split", label: "Bits per end", kind: "ints", maxItems: 32, min: 1, max: 32, default: [1, 1] }],
    layout: a => {
      const ends = splitOf(a);
      const h = Math.max(20, ends.length * 20);
      const ports: PortSpec[] = [{ name: "c", dir: "io", width: num(a, "width"), x: -10, y: h / 2 - ((h / 2) % 10), side: "left" }];
      ends.forEach((bits, i) => ports.push({ name: `f${i}`, dir: "io", width: bits, x: 30, y: 10 + 20 * i, side: "right" }));
      return { w: 20, h, ports };
    },
  },
  { type: "PROBE", category: "Wiring", name: "Probe", role: "display", free: true, attrs: [width(), label], layout: a => one("p", "in", num(a, "width"), "left", Math.max(30, num(a, "width") * 8 + 10), 20) },
  { type: "TUNNEL", category: "Wiring", name: "Tunnel", role: "tunnel", free: true, attrs: [width(), label], layout: a => one("p", "io", num(a, "width"), "left", Math.max(40, Math.ceil((String(a.label).length * 7 + 20) / 10) * 10), 20) },
  {
    type: "PULL", category: "Wiring", name: "Pull resistor", role: "pull", attrs: [width(), { key: "mode", label: "Pull to", kind: "choice", default: "0", choices: [{ value: "0", label: "Zero" }, { value: "1", label: "One" }, { value: "E", label: "Error" }] }],
    layout: a => one("p", "io", num(a, "width"), "top", 20, 30),
  },
  {
    type: "CLOCK", category: "Wiring", name: "Clock", role: "logic", stateful: true, attrs: [label],
    layout: () => one("out", "out", 1, "right", 30, 20),
    init: () => ({ value: 0 as Bit }), eval: (_ins, _a, s) => ({ out: [(s as { value: Bit }).value] }),
  },
  {
    type: "CONST", category: "Wiring", name: "Constant", role: "logic", attrs: [width(), { key: "value", label: "Value", kind: "int", min: 0, max: 0xffffffff, default: 1 }],
    layout: a => one("out", "out", num(a, "width"), "right", Math.max(20, Math.ceil((String(num(a, "value")).length * 7 + 8) / 10) * 10), 20),
    eval: (_ins, a) => ({ out: fromNumber(num(a, "value"), num(a, "width")) }),
  },
  { type: "POWER", category: "Wiring", name: "Power", role: "logic", attrs: [width()], layout: a => one("out", "out", num(a, "width"), "bottom", 20, 20), eval: (_i, a) => ({ out: filled(num(a, "width"), 1) }) },
  { type: "GROUND", category: "Wiring", name: "Ground", role: "logic", attrs: [width()], layout: a => one("out", "out", num(a, "width"), "top", 20, 20), eval: (_i, a) => ({ out: filled(num(a, "width"), 0) }) },
  {
    type: "EXTENDER", category: "Wiring", name: "Bit extender", role: "logic",
    attrs: [width(4, "Bits in"), { key: "widthOut", label: "Bits out", kind: "int", min: 1, max: 32, default: 8 },
      { key: "mode", label: "Extend with", kind: "choice", default: "zero", choices: [{ value: "zero", label: "Zero" }, { value: "one", label: "One" }, { value: "sign", label: "Sign" }, { value: "input", label: "Input" }] }],
    layout: a => box([pin("in", "in", num(a, "width")), ...(a.mode === "input" ? [pin("ext", "in", 1, "x")] : [])], [pin("out", "out", num(a, "widthOut"))]),
    eval(ins, a) {
      const w = num(a, "width"), ow = num(a, "widthOut"), v = get(ins, "in", w);
      const fill: Bit = a.mode === "one" ? 1 : a.mode === "sign" ? (v[w - 1] ?? 0) : a.mode === "input" ? b0(ins, "ext") : 0;
      return { out: range(ow).map(i => (i < w ? v[i]! : fill)) };
    },
  },
  { type: "TEXT", category: "Wiring", name: "Text", role: "text", free: true, attrs: [{ ...label, label: "Text", maxLength: 80 } as AttrSpec], layout: a => ({ w: Math.max(20, Math.ceil((String(a.label).length * 7) / 10) * 10), h: 20, ports: [] }) },
];

// ---- input/output -------------------------------------------------------------
const io = "I/O" as const;
const ioParts: ComponentDef[] = [
  {
    type: "BUTTON", category: io, name: "Button", role: "logic", stateful: true, attrs: [label],
    layout: () => one("out", "out", 1, "right", 30, 30),
    init: () => ({ pressed: false }), eval: (_i, _a, s) => ({ out: [(s as { pressed: boolean }).pressed ? 1 : 0] }),
  },
  {
    type: "SWITCH", category: io, name: "DIP switch", role: "logic", stateful: true, attrs: [width(4, "Switches"), label],
    layout: a => one("out", "out", num(a, "width"), "right", num(a, "width") * 12 + 8, 30),
    init: a => ({ bits: filled(num(a, "width"), 0) }), eval: (_i, _a, s) => ({ out: [...(s as { bits: Value }).bits] }),
  },
  { type: "LED", category: io, name: "LED", role: "display", free: true, attrs: [label], layout: () => one("in", "in", 1, "left", 20, 20) },
  { type: "RGBLED", category: io, name: "RGB LED", role: "display", free: true, attrs: [label], layout: () => box([pin("r", "in", 1, "r"), pin("g", "in", 1, "g"), pin("b", "in", 1, "b")], [], [], [], 30, 60) },
  {
    type: "SEVENSEG", category: io, name: "7-segment display", role: "display", free: true, attrs: [label],
    layout: () => box(["a", "b", "c", "d", "e", "f", "g", "dp"].map(n => pin(n, "in", 1, n)), [], [], [], 60, 160),
  },
  { type: "HEXDISPLAY", category: io, name: "Hex digit display", role: "display", free: true, attrs: [label], layout: () => box([pin("in", "in", 4), pin("dp", "in", 1, "dp")], [], [], [], 50, 70) },
];

// ---- subcircuit ---------------------------------------------------------------
const sub: ComponentDef = {
  type: "SUB", category: "Wiring", name: "Subcircuit", role: "sub", free: true,
  attrs: [{ key: "circuit", label: "Circuit", kind: "text", maxLength: 24, default: "" }, label],
  layout(a, ctx) {
    const ports = ctx.subPorts(String(a.circuit));
    if (!ports) return { w: 80, h: 40, ports: [] };
    const longest = Math.max(0, ...ports.inputs.map(p => p.label.length)) + Math.max(0, ...ports.outputs.map(p => p.label.length));
    const minW = Math.max(80, Math.ceil((Math.max(String(a.circuit).length * 7 + 20, longest * 7 + 30)) / 10) * 10);
    return box(ports.inputs.map(p => pin(p.id, "in", p.width, p.label)), ports.outputs.map(p => pin(p.id, "out", p.width, p.label)), [], [], minW, 40);
  },
};

const gates: ComponentDef[] = [
  gate("NOT", "NOT", bits => notBit(single(bits) === Z ? E : single(bits)), { single: true }),
  gate("BUF", "Buffer", bits => (single(bits) === Z ? E : single(bits)), { single: true }),
  gate("AND", "AND", andBit),
  gate("OR", "OR", orBit),
  gate("NAND", "NAND", bits => notBit(andBit(bits))),
  gate("NOR", "NOR", bits => notBit(orBit(bits))),
  gate("XOR", "XOR", xorOne, { mode: true }),
  gate("XNOR", "XNOR", (bits, a) => notBit(xorOne(bits, a)), { mode: true }),
  gate("ODDPARITY", "Odd parity", bits => { const n = onesBit(bits); return n === null ? E : n % 2 === 1 ? 1 : 0; }),
  gate("EVENPARITY", "Even parity", bits => { const n = onesBit(bits); return n === null ? E : n % 2 === 0 ? 1 : 0; }),
  controlled("CTRLBUF", "Controlled buffer", false),
  controlled("CTRLINV", "Controlled inverter", true),
];

export const COMPONENTS: readonly ComponentDef[] = [...wiring, ...gates, ...plexers, ...arith, ...memoryParts, ...ioParts, sub];
export const CATALOG: ReadonlyMap<string, ComponentDef> = new Map(COMPONENTS.map(d => [d.type, d]));
export const COMPONENT_TYPES = COMPONENTS.map(d => d.type);

export function defaultAttrs(def: ComponentDef): Attrs {
  const out: Attrs = {};
  for (const spec of def.attrs) out[spec.key] = Array.isArray(spec.default) ? [...spec.default] : spec.default;
  return out;
}

/** Splitter's default split, when the width changes: spread bits evenly over the same number of ends. */
export function evenSplit(width: number, ends: number): number[] {
  const n = Math.max(1, Math.min(ends, width));
  return range(n).map(i => Math.floor(width / n) + (i < width % n ? 1 : 0));
}
