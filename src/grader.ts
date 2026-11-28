import { assignments, bit, compileCircuit, netlist, outputValues, readCircuit, simulate } from "./circuit.ts";
import { readPayload } from "./contract.ts";
import { evaluate, parseExpression } from "./expression.ts";

export type Bits = Record<string, 0 | 1>;
export type RowFailure = { inputs: Bits; expected: Bits; actual: Record<string, 0 | 1 | null> };

/** A simulation observation about the learner's circuit, not a grade. */
export type CircuitTestResult = {
  status: "passed" | "failed" | "error";
  /** Rows of the truth table that were checked (don't-care rows excluded). */
  checkedRows: number;
  failedRows: number;
  /** The first failing rows, for review. */
  failures: RowFailure[];
  /** Why the circuit could not be fully simulated, or which constraints it broke. */
  problems: string[];
  warnings: string[];
  gateCount: number;
  netlist: string;
  message?: string;
};

export const MAX_REPORTED_FAILURES = 8;

export function gradeCircuit(payloadValue: unknown, circuitValue: unknown, signal?: AbortSignal): CircuitTestResult {
  signal?.throwIfAborted();
  const payload = readPayload(payloadValue);
  const pins = { inputs: payload.inputs, outputs: payload.outputs };
  let circuit;
  try { circuit = readCircuit(circuitValue, pins); }
  catch (error) {
    return { status: "error", checkedRows: 0, failedRows: 0, failures: [], problems: [(error as Error).message], warnings: [], gateCount: 0, netlist: "", message: "The submitted circuit could not be read." };
  }
  const compiled = compileCircuit(circuit, pins);
  const problems = [...compiled.problems];
  const constraintProblems: string[] = [];
  if (payload.allowedGates) {
    const allowed = new Set(payload.allowedGates);
    const used = [...new Set(circuit.gates.map(g => g.type))].filter(type => !allowed.has(type));
    if (used.length) constraintProblems.push(`Uses gates that are not allowed here: ${used.join(", ")} (allowed: ${payload.allowedGates.join(", ")}).`);
  }
  if (payload.maxGates !== undefined && circuit.gates.length > payload.maxGates) {
    constraintProblems.push(`Uses ${circuit.gates.length} gates; the limit is ${payload.maxGates}.`);
  }
  const base = { warnings: compiled.warnings, gateCount: circuit.gates.length, netlist: netlist(circuit, pins) };
  if (problems.length) {
    return { status: "error", checkedRows: 0, failedRows: 0, failures: [], problems: [...problems, ...constraintProblems], ...base, message: "The circuit could not be simulated: fix the problems listed." };
  }

  const expected = payload.tests.expect.map(e => ({ output: e.output, expr: parseExpression(e.expression, payload.inputs) }));
  const dontCare = payload.tests.dontCare === undefined ? undefined : parseExpression(payload.tests.dontCare, payload.inputs);
  let checkedRows = 0, failedRows = 0;
  const failures: RowFailure[] = [];
  for (const row of assignments(payload.inputs)) {
    if (dontCare && evaluate(dontCare, row)) continue;
    checkedRows++;
    const actual = outputValues(compiled, simulate(compiled, row), payload.outputs);
    const want: Bits = {};
    let ok = true;
    for (const { output, expr } of expected) {
      want[output] = evaluate(expr, row) ? 1 : 0;
      if (bit(actual[output]) !== want[output]) ok = false;
    }
    if (!ok) {
      failedRows++;
      if (failures.length < MAX_REPORTED_FAILURES) {
        const inputs: Bits = {};
        for (const name of payload.inputs) inputs[name] = row[name] ? 1 : 0;
        const got: Record<string, 0 | 1 | null> = {};
        for (const name of payload.outputs) got[name] = bit(actual[name]);
        failures.push({ inputs, expected: want, actual: got });
      }
    }
  }
  const status = failedRows === 0 && constraintProblems.length === 0 ? "passed" : "failed";
  return { status, checkedRows, failedRows, failures, problems: constraintProblems, ...base };
}

/** Defensive reading of saved plugin data; never coerce or infer a missing result. */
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
