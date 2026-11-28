/**
 * The saved answer/submission: gates the learner placed and the wires between them.
 * Input and output pins are not stored; they come from the question payload and
 * are addressed as `in:<name>` (a signal source) and `out:<name>` (a sink, pin 0).
 * Every gate has exactly one output, addressed by the gate id.
 */
export const GATE_TYPES = ["AND", "OR", "NOT", "NAND", "NOR", "XOR", "XNOR", "BUF"] as const;
export type GateType = typeof GATE_TYPES[number];

export type Gate = { id: string; type: GateType; inputs: number; x: number; y: number };
export type Wire = { from: string; to: string; pin: number };
export type Circuit = { gates: Gate[]; wires: Wire[] };

export const MAX_GATES = 200;
export const MAX_WIRES = 1000;
export const MAX_FAN_IN = 8;
export const GATE_ID_PATTERN = /^g[1-9][0-9]{0,3}$/;
export const PIN_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,15}$/;

export function isGateType(value: unknown): value is GateType {
  return typeof value === "string" && (GATE_TYPES as readonly string[]).includes(value);
}

/** Single-input gates have a fixed fan-in of 1; the rest take 2..MAX_FAN_IN. */
export function fanInRange(type: GateType): [number, number] {
  return type === "NOT" || type === "BUF" ? [1, 1] : [2, MAX_FAN_IN];
}

export function applyGate(type: GateType, values: readonly boolean[]): boolean {
  switch (type) {
    case "BUF": return values[0] === true;
    case "NOT": return values[0] !== true;
    case "AND": return values.every(Boolean);
    case "NAND": return !values.every(Boolean);
    case "OR": return values.some(Boolean);
    case "NOR": return !values.some(Boolean);
    case "XOR": return values.filter(Boolean).length % 2 === 1;
    case "XNOR": return values.filter(Boolean).length % 2 === 0;
  }
}

export const emptyCircuit = (): Circuit => ({ gates: [], wires: [] });

/**
 * Defensive structural read of saved or incoming JSON. Throws a readable error for
 * malformed data; it does not judge whether the circuit is complete or correct.
 */
export function readCircuit(value: unknown, pins: { inputs: readonly string[]; outputs: readonly string[] }): Circuit {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Circuit must be an object with gates and wires.");
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.gates) || !Array.isArray(raw.wires)) throw new Error("Circuit must have gates and wires arrays.");
  if (raw.gates.length > MAX_GATES) throw new Error(`A circuit can have at most ${MAX_GATES} gates.`);
  if (raw.wires.length > MAX_WIRES) throw new Error(`A circuit can have at most ${MAX_WIRES} wires.`);
  const gates: Gate[] = [];
  const byId = new Map<string, Gate>();
  for (const [i, item] of raw.gates.entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error(`Gate ${i + 1} is not an object.`);
    const g = item as Record<string, unknown>;
    if (typeof g.id !== "string" || !GATE_ID_PATTERN.test(g.id)) throw new Error(`Gate ${i + 1} has an invalid id.`);
    if (byId.has(g.id)) throw new Error(`Gate id ${g.id} is used twice.`);
    if (!isGateType(g.type)) throw new Error(`Gate ${g.id} has an unknown type.`);
    const [min, max] = fanInRange(g.type);
    if (typeof g.inputs !== "number" || !Number.isInteger(g.inputs) || g.inputs < min || g.inputs > max) throw new Error(`Gate ${g.id} (${g.type}) must have ${min === max ? min : `${min}–${max}`} inputs.`);
    if (typeof g.x !== "number" || !Number.isFinite(g.x) || typeof g.y !== "number" || !Number.isFinite(g.y)) throw new Error(`Gate ${g.id} has an invalid position.`);
    const gate: Gate = { id: g.id, type: g.type, inputs: g.inputs, x: g.x, y: g.y };
    gates.push(gate);
    byId.set(gate.id, gate);
  }
  const inputs = new Set(pins.inputs), outputs = new Set(pins.outputs);
  const wires: Wire[] = [];
  const driven = new Set<string>();
  for (const [i, item] of raw.wires.entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error(`Wire ${i + 1} is not an object.`);
    const w = item as Record<string, unknown>;
    if (typeof w.from !== "string" || typeof w.to !== "string" || typeof w.pin !== "number" || !Number.isInteger(w.pin)) throw new Error(`Wire ${i + 1} is malformed.`);
    const fromOk = w.from.startsWith("in:") ? inputs.has(w.from.slice(3)) : byId.has(w.from);
    if (!fromOk) throw new Error(`Wire ${i + 1} starts at unknown source ${w.from}.`);
    if (w.to.startsWith("out:")) {
      if (!outputs.has(w.to.slice(4)) || w.pin !== 0) throw new Error(`Wire ${i + 1} ends at unknown output ${w.to}.`);
    } else {
      const gate = byId.get(w.to);
      if (!gate) throw new Error(`Wire ${i + 1} ends at unknown gate ${w.to}.`);
      if (w.pin < 0 || w.pin >= gate.inputs) throw new Error(`Wire ${i + 1} ends at missing input ${w.pin + 1} of ${w.to}.`);
    }
    const key = `${w.to}#${w.pin}`;
    if (driven.has(key)) throw new Error(`${describeSink(w.to, w.pin)} is connected to more than one wire.`);
    driven.add(key);
    wires.push({ from: w.from, to: w.to, pin: w.pin });
  }
  return { gates, wires };
}

export function describeSink(to: string, pin: number): string {
  return to.startsWith("out:") ? `Output ${to.slice(4)}` : `Input ${pin + 1} of ${to}`;
}

export function describeSource(from: string): string {
  return from.startsWith("in:") ? from.slice(3) : from;
}

/**
 * Compiled evaluation order for one circuit. `problems` explains anything that
 * prevents evaluating an output (floating pins, feedback loops). Outputs that
 * cannot be evaluated are listed in `blocked`.
 */
export type CompiledCircuit = {
  order: Gate[];
  sources: Map<string, (string | undefined)[]>;
  outputSources: Map<string, string | undefined>;
  problems: string[];
  warnings: string[];
  blocked: Set<string>;
};

export function compileCircuit(circuit: Circuit, pins: { inputs: readonly string[]; outputs: readonly string[] }): CompiledCircuit {
  const byId = new Map(circuit.gates.map(g => [g.id, g]));
  const sources = new Map<string, (string | undefined)[]>(circuit.gates.map(g => [g.id, Array.from({ length: g.inputs }, () => undefined)]));
  const outputSources = new Map<string, string | undefined>(pins.outputs.map(name => [name, undefined]));
  for (const wire of circuit.wires) {
    if (wire.to.startsWith("out:")) outputSources.set(wire.to.slice(4), wire.from);
    else { const list = sources.get(wire.to); if (list) list[wire.pin] = wire.from; }
  }
  const problems: string[] = [];
  const warnings: string[] = [];
  const blocked = new Set<string>();
  const order: Gate[] = [];
  // 0 = unvisited, 1 = on the current path, 2 = done (ok), 3 = done (broken)
  const state = new Map<string, number>();
  const reported = new Set<string>();
  // `report` is false for gates that feed no output: they are still evaluated
  // (the canvas shows their live values) but cannot make the circuit fail.
  const visit = (id: string, path: string[], report: boolean): boolean => {
    const s = state.get(id) ?? 0;
    if (s === 2) return true;
    if (s === 3) return false;
    if (s === 1) {
      const loop = path.slice(path.indexOf(id)).concat(id).join(" → ");
      if (report && !reported.has(`loop:${loop}`)) { reported.add(`loop:${loop}`); problems.push(`Feedback loop ${loop}: this checker supports combinational circuits only.`); }
      return false;
    }
    state.set(id, 1);
    const gate = byId.get(id)!;
    let ok = true;
    for (const [pin, from] of (sources.get(id) ?? []).entries()) {
      if (from === undefined) {
        const key = `${id}#${pin}`;
        if (report && !reported.has(key)) { reported.add(key); problems.push(`${describeSink(id, pin)} (${gate.type}) is not connected.`); }
        ok = false;
      } else if (!from.startsWith("in:") && !visit(from, [...path, id], report)) ok = false;
    }
    state.set(id, ok ? 2 : 3);
    if (ok) order.push(gate);
    return ok;
  };
  for (const name of pins.outputs) {
    const from = outputSources.get(name);
    if (from === undefined) { problems.push(`Output ${name} is not connected.`); blocked.add(name); continue; }
    if (!from.startsWith("in:") && !visit(from, [], true)) blocked.add(name);
  }
  const unused = circuit.gates.filter(g => !state.has(g.id)).map(g => g.id);
  if (unused.length) warnings.push(`Not connected to any output: ${unused.join(", ")}.`);
  for (const id of unused) visit(id, [], false);
  return { order, sources, outputSources, problems, warnings, blocked };
}

/**
 * Evaluate every reachable signal for one input assignment. Returns a map from
 * source address (`in:A`, gate id) to its value; blocked gates are absent.
 */
export function simulate(compiled: CompiledCircuit, inputValues: Readonly<Record<string, boolean>>): Map<string, boolean> {
  const values = new Map<string, boolean>();
  for (const [name, value] of Object.entries(inputValues)) values.set(`in:${name}`, value);
  for (const gate of compiled.order) {
    const args = (compiled.sources.get(gate.id) ?? []).map(from => values.get(from!) === true);
    values.set(gate.id, applyGate(gate.type, args));
  }
  return values;
}

export function outputValues(compiled: CompiledCircuit, values: Map<string, boolean>, outputs: readonly string[]): Record<string, boolean | undefined> {
  const result: Record<string, boolean | undefined> = {};
  for (const name of outputs) {
    const from = compiled.outputSources.get(name);
    result[name] = compiled.blocked.has(name) || from === undefined ? undefined : values.get(from);
  }
  return result;
}

/** Readable netlist in evaluation order, e.g. `g1 = AND(A, B)` then `S = g1`. */
export function netlist(circuit: Circuit, pins: { inputs: readonly string[]; outputs: readonly string[] }): string {
  const compiled = compileCircuit(circuit, pins);
  const lines: string[] = [];
  const listed = new Set<string>();
  const line = (gate: Gate) => {
    const args = (compiled.sources.get(gate.id) ?? []).map(from => from === undefined ? "?" : describeSource(from));
    lines.push(`${gate.id} = ${gate.type}(${args.join(", ")})`);
    listed.add(gate.id);
  };
  for (const gate of compiled.order) line(gate);
  for (const gate of circuit.gates) if (!listed.has(gate.id)) line(gate);
  for (const name of pins.outputs) {
    const from = compiled.outputSources.get(name);
    lines.push(`${name} = ${from === undefined ? "?" : describeSource(from)}`);
  }
  return lines.join("\n");
}

/** Every assignment of the given inputs, first input as the most significant bit. */
export function* assignments(inputs: readonly string[]): Generator<Record<string, boolean>> {
  const n = inputs.length;
  for (let row = 0; row < 2 ** n; row++) {
    const values: Record<string, boolean> = {};
    inputs.forEach((name, i) => { values[name] = ((row >> (n - 1 - i)) & 1) === 1; });
    yield values;
  }
}

export const bit = (value: boolean | undefined): 0 | 1 | null => value === undefined ? null : value ? 1 : 0;
