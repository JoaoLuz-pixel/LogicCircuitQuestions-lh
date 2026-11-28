import assert from "node:assert/strict";
import { test } from "node:test";
import { assignments, compileCircuit, netlist, outputValues, readCircuit, simulate } from "../src/circuit.ts";
import { evaluate, parseExpression } from "../src/expression.ts";
import { fullAdder } from "./fixtures.ts";

const inputs = ["A", "B", "Cin"];
const truth = (source: string, names = inputs) => {
  const expr = parseExpression(source, names);
  return [...assignments(names)].map(row => evaluate(expr, row) ? 1 : 0).join("");
};

test("expressions: every notation and the documented precedence", () => {
  assert.equal(truth("A and B", ["A", "B"]), "0001");
  assert.equal(truth("A & B", ["A", "B"]), truth("A * B", ["A", "B"]));
  assert.equal(truth("A && B", ["A", "B"]), truth("A · B", ["A", "B"]));
  assert.equal(truth("A or B", ["A", "B"]), "0111");
  assert.equal(truth("A + B", ["A", "B"]), truth("A || B", ["A", "B"]));
  assert.equal(truth("A xor B", ["A", "B"]), "0110");
  assert.equal(truth("A ^ B", ["A", "B"]), truth("A ⊕ B", ["A", "B"]));
  assert.equal(truth("A nand B", ["A", "B"]), "1110");
  assert.equal(truth("A NOR B", ["A", "B"]), "1000");
  assert.equal(truth("A xnor B", ["A", "B"]), "1001");
  assert.equal(truth("not A", ["A"]), "10");
  assert.equal(truth("!A", ["A"]), truth("A'", ["A"]));
  assert.equal(truth("~A", ["A"]), truth("¬A", ["A"]));
  assert.equal(truth("1", ["A"]), "11");
  assert.equal(truth("false", ["A"]), "00");
  // NOT > AND > XOR > OR
  assert.equal(truth("A or B and Cin"), truth("A or (B and Cin)"));
  assert.equal(truth("A xor B and Cin"), truth("A xor (B and Cin)"));
  assert.equal(truth("A or B xor Cin"), truth("A or (B xor Cin)"));
  assert.equal(truth("!A and B"), truth("(not A) and B"));
  assert.equal(truth("(A and B)'"), truth("A nand B"));
  assert.equal(truth("A xor B xor Cin"), "01101001");
});

test("expressions: readable errors for unknown names and bad syntax", () => {
  assert.throws(() => parseExpression("a and B", ["A", "B"]), /Unknown input "a".*did you mean "A"/);
  assert.throws(() => parseExpression("A and", ["A"]), /ends too early/);
  assert.throws(() => parseExpression("(A", ["A"]), /Expected "\)"/);
  assert.throws(() => parseExpression("A B", ["A", "B"]), /Unexpected "B"/);
  assert.throws(() => parseExpression("A % B", ["A", "B"]), /Unexpected character "%"/);
  assert.throws(() => parseExpression("2", ["A"]), /Only 0 and 1/);
  assert.throws(() => parseExpression("   ", ["A"]), /empty/);
});

const pins = { inputs, outputs: ["S", "Cout"] };

test("simulation: a full adder matches its truth table, in evaluation order", () => {
  const compiled = compileCircuit(readCircuit(fullAdder, pins), pins);
  assert.deepEqual(compiled.problems, []);
  const rows = [...assignments(inputs)].map(row => {
    const out = outputValues(compiled, simulate(compiled, row), pins.outputs);
    return `${out.Cout ? 1 : 0}${out.S ? 1 : 0}`;
  });
  assert.deepEqual(rows, ["00", "01", "01", "10", "01", "10", "10", "11"]);
  assert.equal(netlist(fullAdder, pins), "g1 = XOR(A, B)\ng2 = XOR(g1, Cin)\ng3 = AND(A, B)\ng4 = AND(g1, Cin)\ng5 = OR(g3, g4)\nS = g2\nCout = g5");
});

test("simulation: multi-input gates, inverters and direct input-to-output wires", () => {
  const p = { inputs: ["A", "B", "C"], outputs: ["Y", "Z", "W"] };
  const circuit = readCircuit({
    gates: [{ id: "g1", type: "NAND", inputs: 3, x: 0, y: 0 }, { id: "g2", type: "NOT", inputs: 1, x: 0, y: 0 }, { id: "g3", type: "XNOR", inputs: 3, x: 0, y: 0 }],
    wires: [
      { from: "in:A", to: "g1", pin: 0 }, { from: "in:B", to: "g1", pin: 1 }, { from: "in:C", to: "g1", pin: 2 },
      { from: "g1", to: "g2", pin: 0 }, { from: "g2", to: "out:Y", pin: 0 },
      { from: "in:A", to: "g3", pin: 0 }, { from: "in:B", to: "g3", pin: 1 }, { from: "in:C", to: "g3", pin: 2 }, { from: "g3", to: "out:Z", pin: 0 },
      { from: "in:B", to: "out:W", pin: 0 },
    ],
  }, p);
  const compiled = compileCircuit(circuit, p);
  const y = [...assignments(p.inputs)].map(row => outputValues(compiled, simulate(compiled, row), p.outputs));
  assert.deepEqual(y.map(r => r.Y ? 1 : 0).join(""), "00000001");
  assert.deepEqual(y.map(r => r.Z ? 1 : 0).join(""), "10010110");
  assert.deepEqual(y.map(r => r.W ? 1 : 0).join(""), "00110011");
});

test("compile: floating pins, unconnected outputs, loops and unused gates are reported", () => {
  const p = { inputs: ["A"], outputs: ["Y", "Z"] };
  const compiled = compileCircuit({
    gates: [
      { id: "g1", type: "AND", inputs: 2, x: 0, y: 0 }, { id: "g2", type: "OR", inputs: 2, x: 0, y: 0 },
      { id: "g3", type: "NOT", inputs: 1, x: 0, y: 0 },
    ],
    wires: [
      { from: "in:A", to: "g1", pin: 0 }, { from: "g2", to: "g1", pin: 1 }, { from: "g1", to: "g2", pin: 0 }, { from: "in:A", to: "g2", pin: 1 },
      { from: "g1", to: "out:Y", pin: 0 },
    ],
  }, p);
  assert.ok(compiled.problems.some(m => /Feedback loop g1 → g2 → g1/.test(m)));
  assert.ok(compiled.problems.includes("Output Z is not connected."));
  assert.ok(compiled.blocked.has("Y") && compiled.blocked.has("Z"));
  assert.deepEqual(compiled.warnings, ["Not connected to any output: g3."]);

  const floating = compileCircuit({ gates: [{ id: "g1", type: "AND", inputs: 2, x: 0, y: 0 }], wires: [{ from: "in:A", to: "g1", pin: 0 }, { from: "g1", to: "out:Y", pin: 0 }, { from: "in:A", to: "out:Z", pin: 0 }] }, p);
  assert.deepEqual(floating.problems, ["Input 2 of g1 (AND) is not connected."]);
  assert.deepEqual([...floating.blocked], ["Y"]);
});

test("readCircuit refuses malformed structures with readable errors", () => {
  const p = { inputs: ["A"], outputs: ["Y"] };
  const gate = { id: "g1", type: "AND", inputs: 2, x: 0, y: 0 };
  assert.throws(() => readCircuit(null, p), /object/);
  assert.throws(() => readCircuit({ gates: [gate, gate], wires: [] }, p), /used twice/);
  assert.throws(() => readCircuit({ gates: [{ ...gate, type: "MUX" }], wires: [] }, p), /unknown type/);
  assert.throws(() => readCircuit({ gates: [{ ...gate, type: "NOT" }], wires: [] }, p), /must have 1 inputs/);
  assert.throws(() => readCircuit({ gates: [{ ...gate, inputs: 9 }], wires: [] }, p), /2–8/);
  assert.throws(() => readCircuit({ gates: [{ ...gate, x: Number.NaN }], wires: [] }, p), /position/);
  assert.throws(() => readCircuit({ gates: [gate], wires: [{ from: "in:B", to: "g1", pin: 0 }] }, p), /unknown source in:B/);
  assert.throws(() => readCircuit({ gates: [gate], wires: [{ from: "in:A", to: "g1", pin: 2 }] }, p), /missing input 3/);
  assert.throws(() => readCircuit({ gates: [], wires: [{ from: "in:A", to: "out:Y", pin: 0 }, { from: "in:A", to: "out:Y", pin: 0 }] }, p), /more than one wire/);
  assert.throws(() => readCircuit({ gates: [], wires: [{ from: "in:A", to: "out:Q", pin: 0 }] }, p), /unknown output/);
});

test("simulation: gates feeding no output still get live values but never fail the circuit", () => {
  const p = { inputs: ["A", "B"], outputs: ["Y"] };
  const compiled = compileCircuit({
    gates: [{ id: "g1", type: "AND", inputs: 2, x: 0, y: 0 }, { id: "g2", type: "NOT", inputs: 1, x: 0, y: 0 }, { id: "g3", type: "OR", inputs: 2, x: 0, y: 0 }],
    wires: [{ from: "in:A", to: "g1", pin: 0 }, { from: "in:B", to: "g1", pin: 1 }, { from: "g1", to: "g2", pin: 0 }, { from: "in:A", to: "g3", pin: 0 }, { from: "in:A", to: "out:Y", pin: 0 }],
  }, p);
  assert.deepEqual(compiled.problems, []);
  assert.deepEqual(compiled.warnings, ["Not connected to any output: g1, g2, g3."]);
  const values = simulate(compiled, { A: true, B: true });
  assert.equal(values.get("g1"), true);
  assert.equal(values.get("g2"), false);
  assert.equal(values.has("g3"), false, "a floating pin leaves the gate unknown");
});
