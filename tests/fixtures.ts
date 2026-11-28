import type { Attrs } from "../src/model/catalog.ts";
import type { CircuitDoc, Component, Project, Wire } from "../src/model/project.ts";

export const C = (id: string, type: string, attrs?: Attrs, x = 100, y = 100): Component => ({ id, type, x, y, ...(attrs ? { attrs } : {}) });
export const W = (a: string, b: string): Wire => ({ a, b });
const attrsOrNone = (a: Attrs) => (Object.keys(a).length ? a : undefined);
export const inPin = (id: string, width = 1, label?: string) => C(id, "PIN", attrsOrNone({ ...(width !== 1 ? { width } : {}), ...(label ? { label } : {}) }), 20, 20);
export const outPin = (id: string, width = 1, label?: string) => C(id, "PIN", { output: true, ...(width !== 1 ? { width } : {}), ...(label ? { label } : {}) }, 600, 20);
export const circuit = (name: string, components: Component[], wires: Wire[]): CircuitDoc => ({ name, components, wires });
export const project = (main: CircuitDoc, ...others: CircuitDoc[]): Project => ({ main: main.name, circuits: [main, ...others] });

/** One-bit full adder, as a reusable block with pins a, b, ci → s, co. */
export const fullAdderBlock = circuit("FA", [
  C("a", "PIN", { label: "A" }, 20, 20), C("b", "PIN", { label: "B" }, 20, 60), C("ci", "PIN", { label: "Cin" }, 20, 100),
  C("s", "PIN", { output: true, label: "S" }, 400, 20), C("co", "PIN", { output: true, label: "Cout" }, 400, 80),
  C("x1", "XOR"), C("x2", "XOR"), C("a1", "AND"), C("a2", "AND"), C("o1", "OR"),
], [
  W("a.p", "x1.in0"), W("b.p", "x1.in1"), W("x1.out", "x2.in0"), W("ci.p", "x2.in1"),
  W("a.p", "a1.in0"), W("b.p", "a1.in1"), W("x1.out", "a2.in0"), W("ci.p", "a2.in1"),
  W("a1.out", "o1.in0"), W("a2.out", "o1.in1"), W("x2.out", "s.p"), W("o1.out", "co.p"),
]);

/** 4-bit ripple-carry adder: four FA blocks, buses split with splitters. */
export const rippleAdder: Project = project(circuit("main", [
  inPin("A", 4), inPin("B", 4), inPin("Cin"), outPin("S", 4), outPin("Cout"),
  C("sA", "SPLITTER", { width: 4, split: [1, 1, 1, 1] }), C("sB", "SPLITTER", { width: 4, split: [1, 1, 1, 1] }), C("sS", "SPLITTER", { width: 4, split: [1, 1, 1, 1] }),
  ...[0, 1, 2, 3].map(i => C(`u${i}`, "SUB", { circuit: "FA" }, 200, 20 + 80 * i)),
], [
  W("A.p", "sA.c"), W("B.p", "sB.c"), W("S.p", "sS.c"), W("Cin.p", "u0.ci"), W("u3.co", "Cout.p"),
  ...[0, 1, 2, 3].flatMap(i => [W(`sA.f${i}`, `u${i}.a`), W(`sB.f${i}`, `u${i}.b`), W(`u${i}.s`, `sS.f${i}`)]),
  ...[0, 1, 2].map(i => W(`u${i}.co`, `u${i + 1}.ci`)),
]), fullAdderBlock);

export const adderPayload = {
  inputs: ["A[4]", "B[4]", "Cin"], outputs: ["S[4]", "Cout"],
  tests: { expect: [{ output: "S", value: "A + B + Cin" }, { output: "Cout", value: "(A + B + Cin) >> 4" }] },
};

/** A contract v1 (0.1.0) answer: the 1-bit full adder as single-circuit gates and wires. */
export const fullAdderV1 = {
  gates: [
    { id: "g1", type: "XOR", inputs: 2, x: 160, y: 30 }, { id: "g2", type: "XOR", inputs: 2, x: 160, y: 90 },
    { id: "g3", type: "AND", inputs: 2, x: 160, y: 150 }, { id: "g4", type: "AND", inputs: 2, x: 160, y: 210 },
    { id: "g5", type: "OR", inputs: 2, x: 270, y: 180 },
  ],
  wires: [
    { from: "in:A", to: "g1", pin: 0 }, { from: "in:B", to: "g1", pin: 1 }, { from: "g1", to: "g2", pin: 0 }, { from: "in:Cin", to: "g2", pin: 1 },
    { from: "in:A", to: "g3", pin: 0 }, { from: "in:B", to: "g3", pin: 1 }, { from: "g1", to: "g4", pin: 0 }, { from: "in:Cin", to: "g4", pin: 1 },
    { from: "g3", to: "g5", pin: 0 }, { from: "g4", to: "g5", pin: 1 }, { from: "g2", to: "out:S", pin: 0 }, { from: "g5", to: "out:Cout", pin: 0 },
  ],
};
export const fullAdderV1Payload = {
  inputs: ["A", "B", "Cin"], outputs: ["S", "Cout"],
  tests: { expect: [{ output: "S", expression: "A xor B xor Cin" }, { output: "Cout", expression: "(A and B) or (Cin and (A xor B))" }] },
};
