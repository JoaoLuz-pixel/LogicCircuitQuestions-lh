import { CATALOG, splitOf, type Attrs, type ComponentDef } from "../model/catalog.ts";
import { circuitOf, layoutContext, LIMITS, resolveAttrs, splitRef, type Project } from "../model/project.ts";
import { E, Z, filled, resolveBit, type Bit, type Value } from "./value.ts";

/**
 * Compilation flattens the chosen top circuit and every block inside it into
 * primitive components and bit-level "threads" (Logisim's term): one thread per
 * electrically connected bit. Wires, splitters and same-label tunnels merge
 * threads; a block's ports are its inner pins' threads. Pins inside blocks are
 * pass-through; only the top circuit's input pins are driven from outside.
 */
type PrimSpec = {
  path: string;
  def: ComponentDef;
  attrs: Attrs;
  ins: { name: string; threads: number[] }[];
  outs: { name: string; drivers: number[] }[];
};

export type Compiled = {
  top: string;
  threadCount: number;
  prims: PrimSpec[];
  driverThread: number[];
  /** Top input pin id → its stimulus drivers. */
  inputs: Map<string, number[]>;
  /** "componentId.port" in the top circuit → threads. */
  ports: Map<string, number[]>;
  pulls: Map<number, Bit>;
  /** Top-circuit wire indexes whose ends have different widths (drawn as broken). */
  badWires: Set<number>;
  /** Anything that makes the design impossible to simulate faithfully. */
  problems: string[];
  /** Flattened counts, for constraints. */
  typeCounts: Map<string, number>;
  stateful: boolean;
};

const MAX_PRIMS = 20000;

export function compile(project: Project, top: string): Compiled {
  const ctx = layoutContext(project);
  const parent: number[] = [];
  const slots = (w: number) => Array.from({ length: w }, () => { parent.push(parent.length); return parent.length - 1; });
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const problems: string[] = [];
  const badWires = new Set<number>();
  const typeCounts = new Map<string, number>();
  const prims: { path: string; def: ComponentDef; attrs: Attrs; ports: Map<string, number[]> }[] = [];
  const stimuli = new Map<string, number[]>();
  const pullSlots: { slots: number[]; mode: Bit }[] = [];
  let topPorts = new Map<string, number[]>();
  let tooBig = false;

  const instantiate = (name: string, prefix: string, depth: number): Map<string, Map<string, number[]>> => {
    const circuit = circuitOf(project, name);
    const result = new Map<string, Map<string, number[]>>();
    if (!circuit) { problems.push(`Missing circuit "${name}".`); return result; }
    if (depth > LIMITS.depth) { problems.push(`Blocks nested too deeply in ${name}.`); return result; }
    const tunnels = new Map<string, number[][]>();
    for (const comp of circuit.components) {
      const def = CATALOG.get(comp.type);
      if (!def) continue;
      const attrs = resolveAttrs(def, comp.attrs);
      const layout = def.layout(attrs, ctx);
      const ports = new Map<string, number[]>();
      if (def.role === "sub") {
        const inner = instantiate(String(attrs.circuit), `${prefix}${comp.id}/`, depth + 1);
        for (const port of layout.ports) ports.set(port.name, inner.get(port.name)?.get("p") ?? slots(port.width));
      } else {
        for (const port of layout.ports) ports.set(port.name, slots(port.width));
      }
      result.set(comp.id, ports);
      if (def.role !== "sub" && def.role !== "text") typeCounts.set(def.type, (typeCounts.get(def.type) ?? 0) + 1);
      switch (def.role) {
        case "logic":
          if (prims.length >= MAX_PRIMS) tooBig = true;
          else prims.push({ path: prefix + comp.id, def, attrs, ports });
          break;
        case "pin":
          if (depth === 0 && attrs.output !== true) stimuli.set(comp.id, ports.get("p")!);
          break;
        case "pull":
          pullSlots.push({ slots: ports.get("p")!, mode: attrs.mode === "1" ? 1 : attrs.mode === "E" ? E : 0 });
          break;
        case "tunnel": {
          const lbl = String(attrs.label);
          if (lbl) tunnels.set(lbl, [...(tunnels.get(lbl) ?? []), ports.get("p")!]);
          break;
        }
        case "splitter": {
          const combined = ports.get("c")!;
          let bit = 0;
          splitOf(attrs).forEach((bits, i) => {
            const end = ports.get(`f${i}`)!;
            for (let j = 0; j < bits; j++) union(combined[bit++]!, end[j]!);
          });
          break;
        }
        default: break;
      }
    }
    circuit.wires.forEach((wire, index) => {
      const a = splitRef(wire.a), b = splitRef(wire.b);
      const sa = a && result.get(a[0])?.get(a[1]);
      const sb = b && result.get(b[0])?.get(b[1]);
      if (!sa || !sb) return;
      if (sa.length !== sb.length) {
        if (depth === 0) badWires.add(index);
        problems.push(`${prefix ? `${prefix.slice(0, -1)} (${name})` : name}: a wire joins ${wire.a} (${sa.length} bits) and ${wire.b} (${sb.length} bits); widths must match.`);
        return;
      }
      sa.forEach((s, i) => union(s, sb[i]!));
    });
    for (const [lbl, group] of tunnels) {
      const first = group[0]!;
      for (const other of group.slice(1)) {
        if (other.length !== first.length) problems.push(`${name}: tunnels labelled "${lbl}" have different widths.`);
        else other.forEach((s, i) => union(first[i]!, s));
      }
    }
    if (depth === 0) {
      topPorts = new Map();
      for (const [id, ports] of result) for (const [port, s] of ports) topPorts.set(`${id}.${port}`, s);
    }
    return result;
  };
  instantiate(top, "", 0);
  if (tooBig) problems.push(`The design flattens to more than ${MAX_PRIMS} components.`);

  // Compress slots into thread numbers.
  const threadOf = new Map<number, number>();
  const thread = (slot: number) => {
    const root = find(slot);
    let t = threadOf.get(root);
    if (t === undefined) { t = threadOf.size; threadOf.set(root, t); }
    return t;
  };
  const driverThread: number[] = [];
  const driver = (slot: number) => { driverThread.push(thread(slot)); return driverThread.length - 1; };
  const compiledPrims: PrimSpec[] = prims.map(p => {
    const layout = p.def.layout(p.attrs, ctx);
    return {
      path: p.path, def: p.def, attrs: p.attrs,
      ins: layout.ports.filter(port => port.dir !== "out").map(port => ({ name: port.name, threads: p.ports.get(port.name)!.map(thread) })),
      outs: layout.ports.filter(port => port.dir === "out").map(port => ({ name: port.name, drivers: p.ports.get(port.name)!.map(driver) })),
    };
  });
  const inputs = new Map([...stimuli].map(([id, s]) => [id, s.map(driver)]));
  const ports = new Map([...topPorts].map(([ref, s]) => [ref, s.map(thread)]));
  const pulls = new Map<number, Bit>();
  for (const { slots: s, mode } of pullSlots) for (const slot of s) {
    const t = thread(slot);
    pulls.set(t, pulls.has(t) && pulls.get(t) !== mode ? E : mode);
  }
  return {
    top, threadCount: threadOf.size, prims: compiledPrims, driverThread, inputs, ports, pulls, badWires, problems, typeCounts,
    stateful: compiledPrims.some(p => p.def.stateful),
  };
}

export type SettleResult = { stable: boolean };

/**
 * Event-driven simulation in delay waves: every component whose inputs changed
 * is evaluated against the values of the previous wave, then all outputs update
 * together. This is how edge-triggered parts sample "old" data on a shared clock
 * and how a loop that never settles is recognised as oscillation.
 */
export class Simulation {
  readonly compiled: Compiled;
  private threadValue: Uint8Array;
  private driverValue: Uint8Array;
  private threadDrivers: number[][];
  private threadReaders: number[][];
  private states: unknown[] = [];
  private dirty = new Set<number>();
  private stimulus = new Map<string, Value>();
  private clock: Bit = 0;
  oscillating = false;

  constructor(compiled: Compiled) {
    this.compiled = compiled;
    this.threadValue = new Uint8Array(compiled.threadCount).fill(Z);
    this.driverValue = new Uint8Array(compiled.driverThread.length).fill(Z);
    this.threadDrivers = Array.from({ length: compiled.threadCount }, () => []);
    compiled.driverThread.forEach((t, d) => this.threadDrivers[t]!.push(d));
    this.threadReaders = Array.from({ length: compiled.threadCount }, () => []);
    compiled.prims.forEach((p, i) => { for (const port of p.ins) for (const t of port.threads) { const r = this.threadReaders[t]!; if (r.at(-1) !== i) r.push(i); } });
    this.reset();
  }

  /** Power-on: memory cleared, nothing driven yet; input pins keep their stimulus. */
  reset(): void {
    this.states = this.compiled.prims.map(p => p.def.init?.(p.attrs));
    for (const p of this.compiled.prims) if (p.def.type === "CLOCK") (this.states[this.compiled.prims.indexOf(p)] as { value: Bit }).value = this.clock;
    this.driverValue.fill(Z);
    for (let t = 0; t < this.threadValue.length; t++) this.threadValue[t] = this.resolve(t);
    for (const [id, value] of this.stimulus) this.applyStimulus(id, value);
    this.dirty = new Set(this.compiled.prims.keys());
    this.oscillating = false;
  }

  private resolve(t: number): Bit {
    let acc: Bit = Z;
    for (const d of this.threadDrivers[t]!) acc = resolveBit(acc, this.driverValue[d] as Bit);
    return acc === Z ? (this.compiled.pulls.get(t) ?? Z) : acc;
  }

  private refresh(threads: Iterable<number>): void {
    for (const t of threads) {
      const next = this.resolve(t);
      if (next !== this.threadValue[t]) {
        this.threadValue[t] = next;
        for (const r of this.threadReaders[t]!) this.dirty.add(r);
      }
    }
  }

  private applyStimulus(id: string, value: Value): void {
    const drivers = this.compiled.inputs.get(id);
    if (!drivers) return;
    const touched = new Set<number>();
    drivers.forEach((d, i) => { this.driverValue[d] = value[i] ?? Z; touched.add(this.compiled.driverThread[d]!); });
    this.refresh(touched);
  }

  setInput(id: string, value: Value): void {
    this.stimulus.set(id, [...value]);
    this.applyStimulus(id, value);
  }

  input(id: string): Value | undefined { return this.stimulus.get(id); }

  /** Every Clock component, at every level, follows one global clock like Logisim's tick. */
  setClock(bit: Bit): void {
    this.clock = bit;
    this.compiled.prims.forEach((p, i) => {
      if (p.def.type !== "CLOCK") return;
      (this.states[i] as { value: Bit }).value = bit;
      this.dirty.add(i);
    });
  }
  get clockValue(): Bit { return this.clock; }

  /** Interactive state (buttons, DIP switches) of a top-level component. */
  stateOf(componentId: string): unknown {
    const i = this.compiled.prims.findIndex(p => p.path === componentId);
    return i < 0 ? undefined : this.states[i];
  }
  touch(componentId: string): void {
    const i = this.compiled.prims.findIndex(p => p.path === componentId);
    if (i >= 0) this.dirty.add(i);
  }

  settle(maxWaves = 2000): SettleResult {
    let waves = 0;
    while (this.dirty.size) {
      if (++waves > maxWaves) { this.oscillating = true; this.dirty.clear(); return { stable: false }; }
      const updates: [number, Bit][] = [];
      for (const i of this.dirty) {
        const p = this.compiled.prims[i]!;
        const ins: Record<string, Value> = {};
        for (const port of p.ins) ins[port.name] = port.threads.map(t => this.threadValue[t] as Bit);
        const outs = p.def.eval!(ins, p.attrs, this.states[i]);
        for (const port of p.outs) {
          const v = outs[port.name] ?? filled(port.drivers.length, E);
          port.drivers.forEach((d, b) => { const bit = v[b] ?? E; if (this.driverValue[d] !== bit) updates.push([d, bit]); });
        }
      }
      this.dirty = new Set();
      const touched = new Set<number>();
      for (const [d, bit] of updates) { this.driverValue[d] = bit; touched.add(this.compiled.driverThread[d]!); }
      this.refresh(touched);
    }
    this.oscillating = false;
    return { stable: true };
  }

  read(threads: readonly number[]): Value {
    return threads.map(t => this.threadValue[t] as Bit);
  }

  /** Value at a top-circuit port such as "c3.out" or "S.p". */
  port(ref: string): Value | undefined {
    const threads = this.compiled.ports.get(ref);
    return threads && this.read(threads);
  }

  /** Keep memory contents across a rebuild of the same design (editor edits). */
  exportStates(): Map<string, { key: string; state: unknown }> {
    return new Map(this.compiled.prims.map((p, i) => [p.path, { key: `${p.def.type}:${JSON.stringify(p.attrs)}`, state: this.states[i] }]));
  }
  importStates(saved: Map<string, { key: string; state: unknown }>): void {
    this.compiled.prims.forEach((p, i) => {
      const old = saved.get(p.path);
      if (old && old.key === `${p.def.type}:${JSON.stringify(p.attrs)}`) this.states[i] = old.state;
    });
    this.dirty = new Set(this.compiled.prims.keys());
  }
}

/** One-shot helper: compile, apply inputs, settle. */
export function run(project: Project, top: string, inputs: Record<string, Value>): Simulation {
  const sim = new Simulation(compile(project, top));
  for (const [id, v] of Object.entries(inputs)) sim.setInput(id, v);
  sim.settle();
  return sim;
}

