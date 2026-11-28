import assert from "node:assert/strict";
import { test } from "node:test";
import type { JsonValue, PluginBackendContext, PluginProblemProcessingContext, PluginProblemTypeDefinition, PluginQuestionGradingContext, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { definition, payloadProblems, problemDefinition, readPayload, type CircuitPayload } from "../src/contract.ts";
import { gradeCircuit, readTestResult } from "../src/grader.ts";
import { fullAdder } from "./fixtures.ts";

const adderPayload: CircuitPayload = {
  inputs: ["A", "B", "Cin"],
  outputs: ["S", "Cout"],
  tests: { expect: [{ output: "S", expression: "A xor B xor Cin" }, { output: "Cout", expression: "(A and B) or (Cin and (A xor B))" }] },
};

test("grading: a correct circuit passes every row and reports a netlist", () => {
  const result = gradeCircuit(adderPayload, fullAdder);
  assert.equal(result.status, "passed");
  assert.equal(result.checkedRows, 8);
  assert.equal(result.failedRows, 0);
  assert.deepEqual(result.problems, []);
  assert.equal(result.gateCount, 5);
  assert.match(result.netlist, /^g1 = XOR\(A, B\)/);
  assert.deepEqual(readTestResult(JSON.parse(JSON.stringify(result))), result);
});

test("grading: a wrong circuit fails with example rows", () => {
  // Carry wired as a plain AND of A and B: wrong whenever Cin generates the carry.
  const wrong = { ...fullAdder, wires: fullAdder.wires.map(w => w.to === "out:Cout" ? { ...w, from: "g3" } : w) };
  const result = gradeCircuit(adderPayload, wrong);
  assert.equal(result.status, "failed");
  assert.equal(result.failedRows, 2);
  assert.deepEqual(result.failures[0], { inputs: { A: 0, B: 1, Cin: 1 }, expected: { S: 0, Cout: 1 }, actual: { S: 0, Cout: 0 } });
  assert.deepEqual(result.warnings, ["Not connected to any output: g4, g5."]);
});

test("grading: dontCare rows are skipped", () => {
  const payload = { inputs: ["A", "B"], outputs: ["Y"], tests: { expect: [{ output: "Y", expression: "A and B" }], dontCare: "A and not B" } };
  const circuit = { gates: [], wires: [{ from: "in:A", to: "out:Y", pin: 0 }] };
  const strict = gradeCircuit({ ...payload, tests: { expect: payload.tests.expect } }, circuit);
  assert.equal(strict.status, "failed");
  // Y = A matches A·B everywhere except A=1,B=0, which is a don't-care row.
  const lenient = gradeCircuit(payload, circuit);
  assert.equal(lenient.status, "passed");
  assert.equal(lenient.checkedRows, 3);
});

test("grading: palette and gate-count constraints fail even when behaviour matches", () => {
  const nandOnly = gradeCircuit({ ...adderPayload, allowedGates: ["NAND"] }, fullAdder);
  assert.equal(nandOnly.status, "failed");
  assert.equal(nandOnly.failedRows, 0);
  assert.match(nandOnly.problems[0]!, /not allowed here: XOR, AND, OR/);
  const limited = gradeCircuit({ ...adderPayload, maxGates: 4 }, fullAdder);
  assert.equal(limited.status, "failed");
  assert.match(limited.problems[0]!, /Uses 5 gates; the limit is 4/);
});

test("grading: incomplete circuits are an error with the reasons, not a crash", () => {
  const result = gradeCircuit(adderPayload, { gates: [{ id: "g1", type: "AND", inputs: 2, x: 0, y: 0 }], wires: [{ from: "in:A", to: "g1", pin: 0 }, { from: "g1", to: "out:S", pin: 0 }] });
  assert.equal(result.status, "error");
  assert.deepEqual(result.problems, ["Input 2 of g1 (AND) is not connected.", "Output Cout is not connected."]);
  assert.equal(result.netlist, "g1 = AND(A, ?)\nS = g1\nCout = ?");
  const unreadable = gradeCircuit(adderPayload, { gates: "nope", wires: [] });
  assert.equal(unreadable.status, "error");
  assert.equal(readTestResult({ status: "maybe" }), null);
});

test("grading honours the host signal", () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => gradeCircuit(adderPayload, fullAdder, controller.signal), { name: "AbortError" });
});

test("payload validation explains authoring mistakes", () => {
  assert.deepEqual(payloadProblems(adderPayload), []);
  const problems = payloadProblems({
    inputs: ["A", "A", "and", "1x"], outputs: ["A", "Y"],
    tests: { expect: [{ output: "Y", expression: "A and Q" }, { output: "Z", expression: "A" }] },
    allowedGates: ["MUX"], maxGates: 0,
  });
  for (const pattern of [/"A" is listed twice/, /"and" is an operator keyword/, /"1x" must start/, /"A" cannot be both/, /Unknown input "Q"/, /unknown output "Z"/, /Output "A" needs an expected expression/, /allowedGates/, /maxGates/]) {
    assert.ok(problems.some(p => pattern.test(p)), `expected a problem matching ${pattern}: ${problems.join(" | ")}`);
  }
  assert.ok(payloadProblems({ ...adderPayload, starterCircuit: { gates: [], wires: [{ from: "in:X", to: "out:S", pin: 0 }] } }).some(p => /starterCircuit: .*in:X/.test(p)));
  assert.throws(() => readPayload({ ...adderPayload, inputs: [] }), /inputs must list/);
});

test("definitions validate through their refinements, as the host calls them", () => {
  const question = { type: "check" as const, nodeId: "n", question: "Build a full adder", payload: { ...adderPayload, modelSolution: "S = A ⊕ B ⊕ Cin" } };
  assert.equal(definition.validateQuestion({ chatId: "c", variant: "teach", contractVersion: 1, input: question }), undefined);
  assert.match(definition.validateQuestion({ chatId: "c", variant: "teach", contractVersion: 1, input: { ...question, payload: { ...question.payload, inputs: [] } } })![0]!, /inputs/);
  assert.equal(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: question, answer: fullAdder }), undefined);
  assert.match(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: question, answer: { gates: [], wires: [{ from: "in:Z", to: "out:S", pin: 0 }] } })![0]!, /unknown source/);
  const problem = { statement: "Build a full adder", mode: "composition" as const, modelSolution: "…", payload: adderPayload };
  assert.equal(problemDefinition.validateProblem({ chatId: "c", contractVersion: 1, input: problem }), undefined);
  assert.equal(problemDefinition.validateSubmission({ chatId: "c", problemId: "p", contractVersion: 1, input: problem, submission: fullAdder }), undefined);
});

test("backend registers both types and instructions, grades through the public hooks and cleans up", async () => {
  let grade!: (context: PluginQuestionGradingContext) => JsonValue | Promise<JsonValue>;
  let process!: (context: PluginProblemProcessingContext) => JsonValue | Promise<JsonValue>;
  const agents: string[] = [];
  let disposed = 0;
  const cleanup = activate({
    registerQuestionType(value: PluginQuestionTypeDefinition) { assert.equal(value.teach?.toolName, "circuit_question"); grade = value.gradeAnswer as typeof grade; return () => { disposed++; }; },
    registerProblemType(value: PluginProblemTypeDefinition) { assert.equal(value.tool.toolName, "circuit_problem"); process = value.processSubmission as typeof process; return () => { disposed++; }; },
    registerInstructions(value: { agents: string[]; text: string }) { agents.push(...value.agents); return () => { disposed++; }; },
  } as unknown as PluginBackendContext);
  assert.deepEqual(agents.sort(), ["practice", "teacher"]);
  const signal = new AbortController().signal;
  const graded = readTestResult(await grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: { type: "check", nodeId: "n", question: "?", payload: { ...adderPayload, modelSolution: "x" } }, answer: fullAdder, signal }));
  assert.equal(graded?.status, "passed");
  const processed = readTestResult(await process({ chatId: "c", problemId: "p", contractVersion: 1, input: { statement: "?", mode: "recall", modelSolution: "x", payload: adderPayload }, submission: fullAdder, thinking: "", signal }));
  assert.equal(processed?.status, "passed");
  cleanup();
  assert.equal(disposed, 4);
});
