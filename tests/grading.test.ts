import assert from "node:assert/strict";
import { test } from "node:test";
import type { JsonValue, PluginBackendContext, PluginProblemProcessingContext, PluginProblemTypeDefinition, PluginQuestionGradingContext, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { definition, payloadProblems, problemDefinition, readPayload } from "../src/contract.ts";
import { gradeCircuit, readTestResult } from "../src/grader.ts";
import { netlist } from "../src/netlist.ts";
import { C, W, adderPayload, circuit, fullAdderV1, fullAdderV1Payload, inPin, outPin, project, rippleAdder } from "./fixtures.ts";

test("a 4-bit adder built from reused blocks passes every input combination", () => {
  const result = gradeCircuit(adderPayload, rippleAdder);
  assert.equal(result.status, "passed", JSON.stringify(result.failures));
  assert.equal(result.checkedRows, 512);
  assert.equal(result.gateCount, 20, "5 gates per block × 4 instances");
  assert.equal(result.mode, "every input combination");
  assert.deepEqual(readTestResult(JSON.parse(JSON.stringify(result))), result);
});

test("a wrong design fails with readable example rows", () => {
  const broken = structuredClone(rippleAdder);
  broken.circuits[0]!.wires = broken.circuits[0]!.wires.filter(w => w.a !== "u1.co"); // carry chain cut
  const result = gradeCircuit(adderPayload, broken);
  assert.equal(result.status, "failed");
  assert.ok(result.failedRows > 0);
  const first = result.failures[0]!;
  assert.deepEqual(Object.keys(first.inputs), ["A", "B", "Cin"]);
  assert.ok(result.warnings.some(w => /main: not connected: u2\.Cin/.test(w)), result.warnings.join(" | "));
});

test("wide inputs are sampled deterministically", () => {
  const payload = { inputs: ["A[8]", "B[8]"], outputs: ["Y[8]"], tests: { expect: [{ output: "Y", value: "A ^ B" }] } };
  const p = project(circuit("main", [inPin("A", 8), inPin("B", 8), outPin("Y", 8), C("g", "XOR", { width: 8 })], [W("A.p", "g.in0"), W("B.p", "g.in1"), W("g.out", "Y.p")]));
  const result = gradeCircuit(payload, p);
  assert.equal(result.status, "passed");
  assert.equal(result.checkedRows, 2048);
  assert.match(result.mode!, /sampled/);
});

test("ordered vectors check a sequential design with the clock as an input pin", () => {
  const payload = {
    inputs: ["CLK", "EN"], outputs: ["Q[2]"], clock: "CLK",
    tests: { vectors: { columns: ["CLK", "EN", "Q"], rows: ["0 1 0", "1 1 1", "0 1 1", "1 0 1", "0 x 1", "1 1 2", "0 1 x", "1 1 3", "0 1 3", "1 1 0"] } },
  };
  const counter = project(circuit("main", [inPin("CLK"), inPin("EN"), outPin("Q", 2), C("k", "COUNTER", { width: 2 })], [W("CLK.p", "k.clk"), W("EN.p", "k.en"), W("k.q", "Q.p")]));
  const result = gradeCircuit(payload, counter);
  assert.equal(result.status, "passed", JSON.stringify(result));
  assert.equal(result.checkedRows, 9);
  // Clock components follow the payload clock pin during tests.
  const withClock = project(circuit("main", [inPin("CLK"), inPin("EN"), outPin("Q", 2), C("k", "COUNTER", { width: 2 }), C("clk", "CLOCK")], [W("clk.out", "k.clk"), W("EN.p", "k.en"), W("k.q", "Q.p")]));
  assert.equal(gradeCircuit(payload, withClock).status, "passed");
  const stuck = project(circuit("main", [inPin("CLK"), inPin("EN"), outPin("Q", 2), C("k", "COUNTER", { width: 2 })], [W("EN.p", "k.en"), W("k.q", "Q.p")]));
  const failed = gradeCircuit(payload, stuck);
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.failures[0], { row: 2, inputs: { CLK: 1, EN: 1 }, expected: { Q: 1 }, actual: { Q: 0 } });
});

test("constraints: component palette by type or category, gate count across blocks", () => {
  assert.equal(gradeCircuit({ ...adderPayload, allowedComponents: ["Gates"] }, rippleAdder).status, "passed", "splitters and blocks are always allowed");
  const nand = gradeCircuit({ ...adderPayload, allowedComponents: ["NAND"] }, rippleAdder);
  assert.equal(nand.status, "failed");
  assert.match(nand.problems[0]!, /not allowed here: XOR, AND, OR/);
  const limited = gradeCircuit({ ...adderPayload, maxGates: 19 }, rippleAdder);
  assert.match(limited.problems[0]!, /Uses 20 gates.*limit is 19/);
});

test("oscillation and width mismatches are errors with reasons", () => {
  const payload = { inputs: ["A"], outputs: ["Y"], tests: { expect: [{ output: "Y", expression: "A" }] } };
  const ring = project(circuit("main", [inPin("A"), outPin("Y"), C("n", "NAND")], [W("A.p", "n.in0"), W("n.out", "n.in1"), W("n.out", "Y.p")]));
  const osc = gradeCircuit(payload, ring);
  assert.equal(osc.status, "error");
  assert.match(osc.message!, /oscillates/);
  const wide = project(circuit("main", [inPin("A"), outPin("Y"), C("g", "NOT", { width: 2 })], [W("A.p", "g.in"), W("g.out", "Y.p")]));
  const mismatch = gradeCircuit(payload, wide);
  assert.equal(mismatch.status, "error");
  assert.match(mismatch.problems[0]!, /widths must match/);
  assert.equal(gradeCircuit(payload, { circuits: "nope" }).status, "error");
});

test("0.1.0 history still grades: v1 payload and v1 answer", () => {
  const result = gradeCircuit(fullAdderV1Payload, fullAdderV1);
  assert.equal(result.status, "passed");
  assert.equal(result.checkedRows, 8);
  assert.equal(readPayload({ ...fullAdderV1Payload, starterCircuit: fullAdderV1, allowedGates: ["AND"] }).starterProject?.circuits[0]?.components.length, 10);
});

test("netlist describes every circuit and what drives each input", () => {
  const text = netlist(rippleAdder);
  assert.match(text, /^circuit main \(in A\[4\], B\[4\], Cin · out S\[4\], Cout\)/);
  assert.match(text, /u0 = FA\(A=sA\[0\], B=sB\[0\], Cin=Cin\)/);
  assert.match(text, /u1 = FA\(A=sA\[1\], B=sB\[1\], Cin=u0\.Cout\)/);
  assert.match(text, /Cout = u3\.Cout/);
  assert.match(text, /circuit FA \(in A, B, Cin · out S, Cout\)\n  x1 = XOR\(in0=A, in1=B\)/);
  assert.match(text, /S = x2/);
});

test("payload validation explains authoring mistakes", () => {
  assert.deepEqual(payloadProblems(adderPayload), []);
  const problems = payloadProblems({
    inputs: ["A[4]", "A", "and", "c3", "W[40]"], outputs: ["S[4]", "Z"], clock: "S",
    allowedComponents: ["WIDGET"], maxGates: 0,
    tests: { expect: [{ output: "S", expression: "A and B" }, { output: "Q", value: "1" }], vectors: { columns: ["A", "Nope"], rows: ["1 2 3"] } },
  });
  for (const pattern of [/"A" is listed twice/, /"and" is an operator keyword/, /"c3" looks like a component id/, /wider than 32/, /clock must name a 1-bit input/, /unknown "WIDGET"/, /maxGates/, /S is 4 bits: use "value"/, /unknown output "Q"/, /column "Nope" is not a pin/, /row 1 has 3 cells/, /at least one output column/, /Output "Z" is not checked/]) {
    assert.ok(problems.some(p => pattern.test(p)), `expected ${pattern}: ${problems.join(" | ")}`);
  }
  assert.ok(payloadProblems({ ...adderPayload, tests: { vectors: { columns: ["A", "S", "Cout"], rows: ["16 0 0"] } } }).some(p => /does not fit in 4 bits/.test(p)));
  assert.ok(payloadProblems({ ...adderPayload, starterProject: project(circuit("main", [], [])) }).some(p => /starterProject: The main circuit is missing pin A/.test(p)));
});

test("definitions validate through the host-called refinements", () => {
  const question = { type: "check" as const, nodeId: "n", question: "Build it", payload: { ...adderPayload, modelSolution: "…" } };
  assert.equal(definition.contractVersion, 2);
  assert.equal(definition.validateQuestion({ chatId: "c", variant: "teach", contractVersion: 2, input: question }), undefined);
  assert.equal(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input: question, answer: rippleAdder }), undefined);
  assert.match(definition.validateAnswer({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input: question, answer: { main: "main", circuits: [] } })![0]!, /1–32 circuits/);
  const problem = { statement: "Build it", mode: "composition" as const, modelSolution: "…", payload: adderPayload };
  assert.equal(problemDefinition.validateProblem({ chatId: "c", contractVersion: 2, input: problem }), undefined);
  assert.equal(problemDefinition.validateSubmission({ chatId: "c", problemId: "p", contractVersion: 2, input: problem, submission: rippleAdder }), undefined);
});

test("backend registers both types and instructions, grades through the public hooks and cleans up", async () => {
  let grade!: (context: PluginQuestionGradingContext) => JsonValue | Promise<JsonValue>;
  let process!: (context: PluginProblemProcessingContext) => JsonValue | Promise<JsonValue>;
  const agents: string[] = [], operations: string[] = [];
  let disposed = 0;
  const cleanup = activate({
    registerQuestionType(value: PluginQuestionTypeDefinition) { assert.equal(value.teach?.toolName, "circuit_question"); grade = value.gradeAnswer as typeof grade; return () => { disposed++; }; },
    registerProblemType(value: PluginProblemTypeDefinition) { assert.equal(value.tool.toolName, "circuit_problem"); process = value.processSubmission as typeof process; return () => { disposed++; }; },
    registerInstructions(value: { agents: string[]; text: string }) { agents.push(...value.agents); return () => { disposed++; }; },
    handle(name: string) { operations.push(name); return () => { disposed++; }; },
    manifest: { id: "logic-circuits", version: "0.3.0", repository: "JoaoLuz-pixel/LogicCircuitQuestions-lh" },
    directory: "/nonexistent/logic-circuits/dist",
  } as unknown as PluginBackendContext);
  assert.deepEqual(agents.sort(), ["practice", "teacher"]);
  assert.deepEqual(operations.sort(), ["install-release", "releases"]);
  const signal = new AbortController().signal;
  const graded = readTestResult(await grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input: { type: "check", nodeId: "n", question: "?", payload: { ...adderPayload, modelSolution: "x" } }, answer: rippleAdder, signal }));
  assert.equal(graded?.status, "passed");
  const processed = readTestResult(await process({ chatId: "c", problemId: "p", contractVersion: 2, input: { statement: "?", mode: "recall", modelSolution: "x", payload: adderPayload }, submission: rippleAdder, thinking: "", signal }));
  assert.equal(processed?.status, "passed");
  const aborted = new AbortController();
  aborted.abort();
  assert.throws(() => grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input: { type: "check", nodeId: "n", question: "?", payload: adderPayload }, answer: rippleAdder, signal: aborted.signal }), { name: "AbortError" });
  cleanup();
  assert.equal(disposed, 6);
});
