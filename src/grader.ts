import { CATALOG } from "./model/catalog.ts";
import { layoutContext, layoutOf, type Project } from "./model/project.ts";
import { allowedTypes, parseCell, pinsOf, readAnswer, readPayload, type CircuitPayload } from "./contract.ts";
import { evaluate, parseExpression } from "./expression.ts";
import { netlist } from "./netlist.ts";
import { compile, Simulation } from "./sim/engine.ts";
import { describe, fromNumber, toNumber, type Bit } from "./sim/value.ts";
import { evalInt, parseIntExpr } from "./valueexpr.ts";

export type Cell = number | string | null;
export type RowFailure = { row?: number; inputs: Record<string, Cell>; expected: Record<string, Cell>; actual: Record<string, Cell> };

/** A simulation observation about the learner's design, not a grade. */
export type CircuitTestResult = {
  status: "passed" | "failed" | "error";
  checkedRows: number;
  failedRows: number;
  /** The first failing rows. Values are numbers when defined, else bit strings with x (floating) / E (error). */
  failures: RowFailure[];
  problems: string[];
  warnings: string[];
  gateCount: number;
  componentCount?: number;
  netlist: string;
  /** How expect was checked, and whether vectors ran. */
  mode?: string;
  message?: string;
};

export const MAX_REPORTED_FAILURES = 8;
export const EXHAUSTIVE_INPUT_BITS = 12;
export const SAMPLED_ROWS = 2048;

const errorResult = (message: string, problems: string[], extra: Partial<CircuitTestResult> = {}): CircuitTestResult =>
  ({ status: "error", checkedRows: 0, failedRows: 0, failures: [], problems, warnings: [], gateCount: 0, netlist: "", message, ...extra });

export function gradeCircuit(payloadValue: unknown, answerValue: unknown, signal?: AbortSignal): CircuitTestResult {
  signal?.throwIfAborted();
  const payload = readPayload(payloadValue);
  let project: Project;
  try { project = readAnswer(answerValue, payload); }
  catch (error) { return errorResult("The submitted project could not be read.", [(error as Error).message]); }

  const compiled = compile(project, project.main);
  const gateCount = [...compiled.typeCounts].reduce((n, [type, count]) => n + (CATALOG.get(type)?.gate ? count : 0), 0);
  const componentCount = [...compiled.typeCounts].reduce((n, [type, count]) => n + (CATALOG.get(type)?.role === "logic" ? count : 0), 0);
  const base = { gateCount, componentCount, netlist: netlist(project), warnings: connectionWarnings(project) };

  const constraints: string[] = [];
  const allowed = allowedTypes(payload.allowedComponents);
  if (allowed) {
    const used = [...compiled.typeCounts.keys()].filter(t => !allowed.has(t));
    if (used.length) constraints.push(`Uses components that are not allowed here: ${used.map(t => CATALOG.get(t)?.name ?? t).join(", ")} (allowed: ${payload.allowedComponents!.join(", ")}).`);
  }
  if (payload.maxGates !== undefined && gateCount > payload.maxGates) constraints.push(`Uses ${gateCount} gates (counted inside every block); the limit is ${payload.maxGates}.`);
  if (compiled.problems.length) {
    return { ...errorResult("The design could not be simulated: fix the problems listed.", [...compiled.problems, ...constraints]), ...base };
  }

  const sim = new Simulation(compiled);
  const failures: RowFailure[] = [];
  let checkedRows = 0, failedRows = 0;
  const modes: string[] = [];
  const record = (failure: RowFailure) => { failedRows++; if (failures.length < MAX_REPORTED_FAILURES) failures.push(failure); };
  const outputValue = (name: string) => sim.port(`${name}.p`) ?? [];
  const setInput = (name: string, value: bigint, width: number) => {
    sim.setInput(name, fromNumber(value, width));
    if (name === payload.clock) sim.setClock(Number(value) as Bit);
  };
  const oscillation = (where: string) => ({ ...errorResult(`The circuit oscillates (never settles) ${where}.`, ["Oscillation: a feedback loop keeps changing. Check loops through inverting gates."]), ...base, checkedRows, failedRows, failures });

  // Combinational check: every row (or a deterministic sample), each from reset.
  if (payload.tests.expect?.length) {
    const exprs = payload.tests.expect.map(e => {
      const out = payload.outputs.find(o => o.name === e.output)!;
      return e.expression !== undefined
        ? { out, bool: parseExpression(e.expression, payload.inputs.filter(i => i.width === 1).map(i => i.name)) }
        : { out, int: parseIntExpr(e.value!, payload.inputs.map(i => i.name)) };
    });
    const dontCare = payload.tests.dontCare === undefined ? undefined : parseExpression(payload.tests.dontCare, payload.inputs.filter(i => i.width === 1).map(i => i.name));
    const dontCareValue = payload.tests.dontCareValue === undefined ? undefined : parseIntExpr(payload.tests.dontCareValue, payload.inputs.map(i => i.name));
    const totalBits = payload.inputs.reduce((n, i) => n + i.width, 0);
    const exhaustive = totalBits <= EXHAUSTIVE_INPUT_BITS;
    modes.push(exhaustive ? "every input combination" : `${SAMPLED_ROWS} sampled input combinations`);
    for (const row of rowsFor(payload, exhaustive)) {
      if (checkedRows % 64 === 0) signal?.throwIfAborted();
      const bools: Record<string, boolean> = {};
      for (const i of payload.inputs) if (i.width === 1) bools[i.name] = row[i.name] === 1n;
      if ((dontCare && evaluate(dontCare, bools)) || (dontCareValue && evalInt(dontCareValue, row) !== 0n)) continue;
      checkedRows++;
      sim.reset();
      for (const i of payload.inputs) setInput(i.name, row[i.name]!, i.width);
      if (!sim.settle().stable) return oscillation(`for inputs ${formatRow(row)}`);
      const expected: Record<string, Cell> = {}, actual: Record<string, Cell> = {};
      let ok = true;
      for (const e of exprs) {
        const want = e.bool ? (evaluate(e.bool, bools) ? 1 : 0) : toNumber(fromNumber(evalInt(e.int!, row), e.out.width))!;
        const got = outputValue(e.out.name);
        expected[e.out.name] = want;
        actual[e.out.name] = describe(got);
        if (toNumber(got) !== want) ok = false;
      }
      if (!ok) record({ inputs: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])), expected, actual });
    }
  }

  // Ordered vectors: one run from reset, memory kept between rows.
  if (payload.tests.vectors) {
    modes.push(`${payload.tests.vectors.rows.length} ordered test vectors`);
    const { columns, rows } = payload.tests.vectors;
    const width = (name: string) => [...payload.inputs, ...payload.outputs].find(p => p.name === name)!.width;
    const isInput = (name: string) => payload.inputs.some(p => p.name === name);
    sim.reset();
    for (const i of payload.inputs) setInput(i.name, 0n, i.width);
    for (const [r, text] of rows.entries()) {
      if (r % 64 === 0) signal?.throwIfAborted();
      const cells = text.trim().split(/\s+/).map((cell, i) => parseCell(cell, width(columns[i]!)));
      columns.forEach((c, i) => { const v = cells[i]!; if (isInput(c) && v !== "x") setInput(c, v, width(c)); });
      if (!sim.settle().stable) return oscillation(`at vector row ${r + 1}`);
      const shown: Record<string, Cell> = {}, expected: Record<string, Cell> = {}, actual: Record<string, Cell> = {};
      let ok = true, checks = false;
      columns.forEach((c, i) => {
        const v = cells[i]!;
        if (isInput(c)) { shown[c] = describe(sim.input(c) ?? []); return; }
        if (v === "x") return;
        checks = true;
        const got = outputValue(c);
        expected[c] = Number(v);
        actual[c] = describe(got);
        if (toNumber(got) !== Number(v)) ok = false;
      });
      if (!checks) continue;
      checkedRows++;
      if (!ok) record({ row: r + 1, inputs: shown, expected, actual });
    }
  }

  const status = failedRows === 0 && constraints.length === 0 ? "passed" : "failed";
  return { status, checkedRows, failedRows, failures, problems: constraints, ...base, mode: modes.join(" + ") };
}

function* rowsFor(payload: CircuitPayload, exhaustive: boolean): Generator<Record<string, bigint>> {
  const inputs = payload.inputs;
  const totalBits = inputs.reduce((n, i) => n + i.width, 0);
  const split = (n: bigint) => {
    const row: Record<string, bigint> = {};
    let shift = BigInt(totalBits);
    for (const i of inputs) { shift -= BigInt(i.width); row[i.name] = (n >> shift) & ((1n << BigInt(i.width)) - 1n); }
    return row;
  };
  if (exhaustive) { for (let n = 0n; n < 1n << BigInt(totalBits); n++) yield split(n); return; }
  // Deterministic sample: all-zero, all-one, then a fixed pseudo-random sequence.
  yield split(0n);
  yield split((1n << BigInt(totalBits)) - 1n);
  let x = 0x9e3779b97f4a7c15n;
  const mask = (1n << 64n) - 1n;
  for (let k = 2; k < SAMPLED_ROWS; k++) {
    x ^= (x << 13n) & mask; x ^= x >> 7n; x ^= (x << 17n) & mask;
    yield split(x & ((1n << BigInt(totalBits)) - 1n));
  }
}

const formatRow = (row: Record<string, bigint>) => Object.entries(row).map(([k, v]) => `${k}=${v}`).join(", ");

/** Unconnected inputs and outputs, per circuit (not per block instance). */
function connectionWarnings(project: Project): string[] {
  const ctx = layoutContext(project);
  const warnings: string[] = [];
  for (const circuit of project.circuits) {
    const wired = new Set(circuit.wires.flatMap(w => [w.a, w.b]));
    const loose: string[] = [];
    for (const c of circuit.components) {
      const def = CATALOG.get(c.type)!;
      if (def.role === "pin" && c.attrs?.output === true && !wired.has(`${c.id}.p`)) loose.push(`output ${String(c.attrs?.label || "") || c.id}`);
      if (def.role !== "logic" && def.role !== "sub") continue;
      for (const p of layoutOf(c, ctx).ports) {
        if (p.dir === "in" && !wired.has(`${c.id}.${p.name}`) && !OPTIONAL_PORTS.has(p.name)) loose.push(`${c.id}.${p.label && c.type === "SUB" ? p.label : p.name}`);
      }
    }
    if (loose.length) warnings.push(`${circuit.name}: not connected: ${loose.slice(0, 12).join(", ")}${loose.length > 12 ? ` and ${loose.length - 12} more` : ""}.`);
  }
  const used = new Set(project.circuits.flatMap(c => c.components.filter(x => x.type === "SUB").map(x => String(x.attrs?.circuit))));
  const unused = project.circuits.filter(c => c.name !== project.main && !used.has(c.name)).map(c => c.name);
  if (unused.length) warnings.push(`Circuits not used in the design: ${unused.join(", ")}.`);
  return warnings;
}
/** Control inputs that are meant to be left unconnected (they then take their inactive default). */
const OPTIONAL_PORTS = new Set(["cin", "bin", "upper", "set", "reset", "clr", "en", "load", "ud", "shift", "we", "ext"]);

/** Defensive reading of saved results, including contract v1 ones. */
export function readTestResult(value: unknown): CircuitTestResult | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.status !== "passed" && r.status !== "failed" && r.status !== "error") return null;
  const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!count(r.checkedRows) || !count(r.failedRows) || !count(r.gateCount)) return null;
  const strings = (v: unknown) => Array.isArray(v) && v.every(item => typeof item === "string");
  if (!strings(r.problems) || !strings(r.warnings) || typeof r.netlist !== "string") return null;
  if (!Array.isArray(r.failures) || !r.failures.every(f => f !== null && typeof f === "object" && !Array.isArray(f))) return null;
  if (r.message !== undefined && typeof r.message !== "string") return null;
  return r as CircuitTestResult;
}

export { pinsOf };
