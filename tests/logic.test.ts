import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate, parseExpression } from "../src/expression.ts";
import { CATALOG, COMPONENTS } from "../src/model/catalog.ts";
import { fromV1, readProject, type Project } from "../src/model/project.ts";
import { compile, Simulation } from "../src/sim/engine.ts";
import { fromNumber, toNumber, E, Z, type Value } from "../src/sim/value.ts";
import { evalInt, parseIntExpr } from "../src/valueexpr.ts";
import { C, W, circuit, fullAdderV1, inPin, outPin, project, rippleAdder } from "./fixtures.ts";

const sim = (p: Project) => { const s = new Simulation(compile(p, p.main)); s.settle(); return s; };
const set = (s: Simulation, values: Record<string, number | Value>) => {
  for (const [k, v] of Object.entries(values)) s.setInput(k, Array.isArray(v) ? v : fromNumber(v, s.compiled.inputs.get(k)!.length));
  assert.equal(s.settle().stable, true, "should settle");
};
const out = (s: Simulation, pin: string) => toNumber(s.port(`${pin}.p`)!);
const raw = (s: Simulation, pin: string) => s.port(`${pin}.p`)!;
const truth = (src: string, names: string[]) => {
  const e = parseExpression(src, names);
  return Array.from({ length: 2 ** names.length }, (_, row) => evaluate(e, Object.fromEntries(names.map((n, i) => [n, ((row >> (names.length - 1 - i)) & 1) === 1]))) ? 1 : 0).join("");
};

test("Boolean expressions keep every 0.1.0 notation and precedence", () => {
  assert.equal(truth("A and B", ["A", "B"]), "0001");
  assert.equal(truth("A + B", ["A", "B"]), "0111");
  assert.equal(truth("A ^ B", ["A", "B"]), "0110");
  assert.equal(truth("(A and B)'", ["A", "B"]), truth("A nand B", ["A", "B"]));
  assert.equal(truth("A or B and C", ["A", "B", "C"]), truth("A or (B and C)", ["A", "B", "C"]));
  assert.throws(() => parseExpression("a and B", ["A", "B"]), /did you mean "A"/);
});

test("integer expressions: C precedence, literals, functions, truncation by the caller", () => {
  const v = (src: string, vars: Record<string, bigint> = {}) => evalInt(parseIntExpr(src, Object.keys(vars)), vars);
  assert.equal(v("A + B * 2", { A: 1n, B: 3n }), 7n);
  assert.equal(v("(A + B) >> 4", { A: 15n, B: 2n }), 1n);
  assert.equal(v("0x1F & 0b101"), 5n);
  assert.equal(v("A > B ? A - B : B - A", { A: 3n, B: 10n }), 7n);
  assert.equal(v("signed(A, 4) < 0", { A: 9n }), 1n);
  assert.equal(v("popcount(A)", { A: 0b1011n }), 3n);
  assert.equal(v("A / 0", { A: 7n }), 0n);
  assert.equal(toNumber(fromNumber(v("~A", { A: 5n }), 4)), 10);
  assert.throws(() => parseIntExpr("A +", ["A"]), /ends too early/);
  assert.throws(() => parseIntExpr("foo(A)", ["A"]), /Unknown function/);
});

test("catalog: every component lays out, has unique port names and evaluates its defaults", () => {
  const ctx = { subPorts: () => ({ inputs: [{ id: "x", label: "X", width: 2 }], outputs: [{ id: "y", label: "Y", width: 1 }] }) };
  for (const def of COMPONENTS) {
    const attrs = Object.fromEntries(def.attrs.map(a => [a.key, a.default]));
    if (def.type === "SUB") attrs.circuit = "X";
    const layout = def.layout(attrs, ctx);
    const names = layout.ports.map(p => p.name);
    assert.equal(new Set(names).size, names.length, `${def.type} port names`);
    for (const p of layout.ports) assert.ok(p.width >= 1 && p.width <= 32, `${def.type}.${p.name} width`);
    if (def.eval) {
      const ins = Object.fromEntries(layout.ports.filter(p => p.dir !== "out").map(p => [p.name, fromNumber(0, p.width)]));
      const outs = def.eval(ins, attrs, def.init?.(attrs));
      for (const p of layout.ports.filter(p => p.dir === "out")) assert.equal(outs[p.name]?.length, p.width, `${def.type}.${p.name} output width`);
    }
  }
  assert.equal(COMPONENTS.filter(d => d.category === "Gates").length, 12);
});

test("gates: bitwise buses, unconnected inputs ignored, XOR exactly-one vs odd", () => {
  const p = project(circuit("main", [
    inPin("A", 4), inPin("B", 4), inPin("X"), inPin("Y"), inPin("Q"), outPin("AND4", 4), outPin("ONE"), outPin("XOR1"), outPin("XODD"), outPin("NONE"),
    C("g1", "AND", { width: 4 }), C("g2", "AND", { inputs: 3 }), C("g3", "XOR", { inputs: 3 }), C("g4", "XOR", { inputs: 3, mode: "odd" }), C("g5", "OR"),
  ], [
    W("A.p", "g1.in0"), W("B.p", "g1.in1"), W("g1.out", "AND4.p"),
    W("X.p", "g2.in0"), W("Y.p", "g2.in2"), W("g2.out", "ONE.p"), // in1 left unconnected
    ...["in0", "in1", "in2"].flatMap((pin, i) => [W(`${["X", "Y", "Q"][i]}.p`, `g3.${pin}`), W(`${["X", "Y", "Q"][i]}.p`, `g4.${pin}`)]),
    W("g3.out", "XOR1.p"), W("g4.out", "XODD.p"), W("g5.out", "NONE.p"),
  ]));
  const s = sim(p);
  set(s, { A: 0b1100, B: 0b1010, X: 1, Y: 1, Q: 1 });
  assert.equal(out(s, "AND4"), 0b1000);
  assert.equal(out(s, "ONE"), 1, "the unconnected AND input is ignored");
  assert.equal(out(s, "XOR1"), 0, "three ones: not exactly one");
  assert.equal(out(s, "XODD"), 1, "three ones: odd");
  assert.deepEqual(raw(s, "NONE"), [E], "a gate with no connected inputs is an error");
});

test("nets: conflicting drivers are errors, tri-state buses and pull resistors resolve", () => {
  const p = project(circuit("main", [
    inPin("D0"), inPin("D1"), inPin("S0"), inPin("S1"), outPin("BUS"), outPin("CLASH"), outPin("PULLED"),
    C("b0", "CTRLBUF"), C("b1", "CTRLBUF"), C("c1", "CONST", { value: 0 }), C("c2", "CONST", { value: 1 }), C("pr", "PULL", { mode: "1" }), C("b2", "CTRLBUF"),
  ], [
    W("D0.p", "b0.in"), W("S0.p", "b0.ctrl"), W("D1.p", "b1.in"), W("S1.p", "b1.ctrl"), W("b0.out", "BUS.p"), W("b1.out", "BUS.p"),
    W("c1.out", "CLASH.p"), W("c2.out", "CLASH.p"),
    W("D0.p", "b2.in"), W("S0.p", "b2.ctrl"), W("b2.out", "PULLED.p"), W("pr.p", "PULLED.p"),
  ]));
  const s = sim(p);
  set(s, { D0: 0, D1: 1, S0: 0, S1: 1 });
  assert.equal(out(s, "BUS"), 1);
  assert.deepEqual(raw(s, "CLASH"), [E]);
  assert.equal(out(s, "PULLED"), 1, "buffer off: the pull resistor wins");
  set(s, { S0: 1, S1: 0 });
  assert.equal(out(s, "BUS"), 0);
  assert.equal(out(s, "PULLED"), 0);
  set(s, { S0: 0, S1: 0 });
  assert.deepEqual(raw(s, "BUS"), [Z], "nothing drives the bus: floating");
});

test("splitters and tunnels join bits both ways; width mismatches are reported", () => {
  const p = project(circuit("main", [
    inPin("A", 4), outPin("HI", 2), outPin("SWAP", 4), outPin("T"),
    C("s1", "SPLITTER", { width: 4, split: [2, 2] }), C("s2", "SPLITTER", { width: 4, split: [2, 2] }),
    C("t1", "TUNNEL", { label: "lsb" }), C("t2", "TUNNEL", { label: "lsb" }), C("s3", "SPLITTER", { width: 4, split: [1, 3] }),
  ], [
    W("A.p", "s1.c"), W("s1.f1", "HI.p"), W("s1.f0", "s2.f1"), W("s1.f1", "s2.f0"), W("s2.c", "SWAP.p"),
    W("A.p", "s3.c"), W("s3.f0", "t1.p"), W("t2.p", "T.p"),
  ]));
  const s = sim(p);
  set(s, { A: 0b1101 });
  assert.equal(out(s, "HI"), 0b11);
  assert.equal(out(s, "SWAP"), 0b0111);
  assert.equal(out(s, "T"), 1);
  const bad = compile(project(circuit("main", [inPin("A", 4), outPin("Y")], [W("A.p", "Y.p")])), "main");
  assert.match(bad.problems[0]!, /4 bits.*1 bits.*widths must match/);
  assert.deepEqual([...bad.badWires], [0]);
});

test("feedback: a NOR latch holds its state; a ring oscillator is detected", () => {
  const latch = project(circuit("main", [inPin("S"), inPin("R"), outPin("Q"), C("n1", "NOR"), C("n2", "NOR")], [
    W("R.p", "n1.in0"), W("n2.out", "n1.in1"), W("S.p", "n2.in0"), W("n1.out", "n2.in1"), W("n1.out", "Q.p"),
  ]));
  const s = sim(latch);
  set(s, { S: 1, R: 0 });
  assert.equal(out(s, "Q"), 1);
  set(s, { S: 0 });
  assert.equal(out(s, "Q"), 1, "holds after S is released");
  set(s, { R: 1 });
  set(s, { R: 0 });
  assert.equal(out(s, "Q"), 0);
  // Ring oscillator with an enable: stable while EN=0, oscillates once enabled.
  const ring = sim(project(circuit("main", [inPin("EN"), outPin("Y"), C("n", "NAND")], [W("EN.p", "n.in0"), W("n.out", "n.in1"), W("n.out", "Y.p")])));
  set(ring, { EN: 0 });
  assert.equal(out(ring, "Y"), 1);
  ring.setInput("EN", [1]);
  assert.equal(ring.settle().stable, false);
  assert.equal(ring.oscillating, true);
  // A lone inverter loop never gets a defined value: it settles as an error, like Logisim.
  const lone = sim(project(circuit("main", [inPin("A"), outPin("Y"), C("n", "NOT")], [W("n.out", "n.in"), W("n.out", "Y.p")])));
  assert.deepEqual(raw(lone, "Y"), [E]);
});

test("clocked parts sample old values on a shared edge (no shift-register race)", () => {
  const p = project(circuit("main", [
    inPin("CLK"), inPin("D"), outPin("Q1"), outPin("Q2"), outPin("N", 3), outPin("R", 4), inPin("WE"), inPin("ADDR", 2), inPin("DATA", 4), outPin("MEM", 4),
    C("f1", "DFF"), C("f2", "DFF"), C("k", "COUNTER", { width: 3 }), C("ram", "RAM", { addrWidth: 2, width: 4 }), C("reg", "REGISTER", { width: 4 }),
  ], [
    W("CLK.p", "f1.clk"), W("CLK.p", "f2.clk"), W("D.p", "f1.d"), W("f1.q", "f2.d"), W("f1.q", "Q1.p"), W("f2.q", "Q2.p"),
    W("CLK.p", "k.clk"), W("k.q", "N.p"),
    W("CLK.p", "ram.clk"), W("WE.p", "ram.we"), W("ADDR.p", "ram.addr"), W("DATA.p", "ram.d"), W("ram.q", "MEM.p"),
    W("CLK.p", "reg.clk"), W("DATA.p", "reg.d"), W("reg.q", "R.p"),
  ]));
  const s = sim(p);
  const pulse = () => { set(s, { CLK: 1 }); set(s, { CLK: 0 }); };
  set(s, { CLK: 0, D: 1, WE: 1, ADDR: 2, DATA: 9 });
  pulse();
  assert.deepEqual([out(s, "Q1"), out(s, "Q2")], [1, 0], "Q2 took Q1's value from before the edge");
  pulse();
  assert.deepEqual([out(s, "Q1"), out(s, "Q2")], [1, 1]);
  assert.equal(out(s, "N"), 2);
  assert.equal(out(s, "R"), 9);
  set(s, { WE: 0, ADDR: 1 });
  assert.equal(out(s, "MEM"), 0);
  set(s, { ADDR: 2 });
  assert.equal(out(s, "MEM"), 9, "RAM kept what was stored at address 2");
  for (let i = 0; i < 6; i++) pulse();
  assert.equal(out(s, "N"), 0, "3-bit counter wraps after 8 pulses");
});

test("plexers and arithmetic follow Logisim", () => {
  const p = project(circuit("main", [
    inPin("A", 8), inPin("B", 8), inPin("S", 2), outPin("MUX", 8), outPin("SUM", 8), outPin("CO"), outPin("LT"), outPin("SHL", 8), outPin("Q", 8), outPin("R", 8), outPin("ENC", 2), outPin("GS"), outPin("DEC"),
    C("m", "MUX", { select: 2, width: 8 }), C("add", "ADDER"), C("cmp", "COMPARATOR"), C("sh", "SHIFTER", { mode: "rol" }), C("div", "DIVIDER"),
    C("k0", "CONST", { width: 8, value: 0x0f }), C("k1", "CONST", { width: 8, value: 0xf0 }), C("pe", "PRIENC", { select: 2 }), C("dec", "DECODER", { select: 2 }), C("sd", "SPLITTER", { width: 2, split: [1, 1] }),
    C("ss", "SPLITTER", { width: 8, split: [3, 5] }),
  ], [
    W("A.p", "m.in0"), W("B.p", "m.in1"), W("k0.out", "m.in2"), W("k1.out", "m.in3"), W("S.p", "m.sel"), W("m.out", "MUX.p"),
    W("A.p", "add.a"), W("B.p", "add.b"), W("add.sum", "SUM.p"), W("add.cout", "CO.p"),
    W("A.p", "cmp.a"), W("B.p", "cmp.b"), W("cmp.lt", "LT.p"),
    W("A.p", "sh.in"), W("B.p", "ss.c"), W("ss.f0", "sh.dist"), W("sh.out", "SHL.p"),
    W("A.p", "div.a"), W("B.p", "div.b"), W("div.quot", "Q.p"), W("div.rem", "R.p"),
    W("S.p", "sd.c"), W("sd.f0", "pe.in1"), W("sd.f1", "pe.in2"), W("pe.out", "ENC.p"), W("pe.gs", "GS.p"),
    W("S.p", "dec.sel"), W("dec.out3", "DEC.p"),
  ]));
  const s = sim(p);
  set(s, { A: 200, B: 100, S: 3 });
  assert.equal(out(s, "MUX"), 0xf0);
  assert.equal(out(s, "SUM"), 44);
  assert.equal(out(s, "CO"), 1);
  assert.equal(out(s, "LT"), 1, "2's complement: 200 is -56 < 100");
  assert.equal(out(s, "SHL"), ((200 << 4) | (200 >> 4)) & 0xff, "rotate by B's low 3 bits = 4");
  assert.deepEqual([out(s, "Q"), out(s, "R")], [2, 0]);
  assert.deepEqual([out(s, "ENC"), out(s, "GS"), out(s, "DEC")], [2, 1, 1]);
  set(s, { B: 0 });
  assert.deepEqual([out(s, "Q"), out(s, "R")], [200, 0], "divide by zero divides by 1");
});

test("subcircuits: a full-adder block reused four times through splitters", () => {
  const s = sim(rippleAdder);
  for (const [a, b, c] of [[0, 0, 0], [7, 9, 0], [15, 15, 1], [5, 10, 1]] as const) {
    set(s, { A: a, B: b, Cin: c });
    assert.equal(out(s, "S"), (a + b + c) & 15);
    assert.equal(out(s, "Cout"), (a + b + c) >> 4);
  }
  assert.equal(compile(rippleAdder, "main").typeCounts.get("XOR"), 8, "flattened: 2 XOR per block × 4");
});

test("readProject: readable refusals for structural mistakes", () => {
  const pins = { inputs: [{ name: "A", width: 1 }], outputs: [{ name: "Y", width: 1 }] };
  const ok = project(circuit("main", [inPin("A"), outPin("Y"), C("g", "NOT")], [W("A.p", "g.in"), W("g.out", "Y.p")]));
  assert.deepEqual(readProject(ok, pins), ok);
  const variants: [unknown, RegExp][] = [
    [{ ...ok, main: "nope" }, /main circuit "nope" is missing/],
    [project(circuit("main", [inPin("A"), C("g", "NOT")], [])), /missing pin Y/],
    [project(circuit("main", [inPin("A", 2), outPin("Y")], [])), /must be a 1-bit input/],
    [project(circuit("main", [inPin("A"), outPin("Y"), inPin("Z")], [])), /Z is not one of them/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("g", "WIDGET")], [])), /unknown type WIDGET/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("g", "AND", { colour: 1 })], [])), /has no attribute "colour"/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("g", "AND", { inputs: 40 })], [])), /invalid inputs/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("s", "SPLITTER", { width: 4, split: [1, 1] })], [])), /carry 2 bits but its width is 4/],
    [project(circuit("main", [inPin("A"), outPin("Y")], [W("A.p", "Y.q")])), /unknown port "Y.q"/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("u", "SUB", { circuit: "X" })], []), circuit("X", [C("v", "SUB", { circuit: "X2" })], []), circuit("X2", [C("w", "SUB", { circuit: "X" })], [])), /loop: X → X2 → X/],
    [project(circuit("main", [inPin("A"), outPin("Y"), C("u", "SUB", { circuit: "main" })], [])), /main circuit cannot be used as a block/],
  ];
  for (const [value, pattern] of variants) assert.throws(() => readProject(value, pins), pattern);
});

test("0.1.0 answers convert to an equivalent project", () => {
  const pins = { inputs: ["A", "B", "Cin"].map(name => ({ name, width: 1 })), outputs: ["S", "Cout"].map(name => ({ name, width: 1 })) };
  const p = fromV1(fullAdderV1, pins);
  assert.deepEqual(readProject(p, pins), p);
  const s = sim(p);
  set(s, { A: 1, B: 1, Cin: 1 });
  assert.deepEqual([out(s, "S"), out(s, "Cout")], [1, 1]);
  set(s, { A: 1, B: 0, Cin: 0 });
  assert.deepEqual([out(s, "S"), out(s, "Cout")], [1, 0]);
  assert.ok(CATALOG.get("XOR"));
});

test("resizing: ports spread with the size, readable minimums, saved sizes validated", async () => {
  const { layoutOf, layoutContext, sizeLimits } = await import("../src/model/project.ts");
  const p = project(circuit("main", [inPin("A"), outPin("Y")], []));
  const ctx = layoutContext(p);
  const and = { id: "g", type: "AND", x: 0, y: 0, attrs: { inputs: 3 } };
  const base = layoutOf(and, ctx);
  const big = layoutOf({ ...and, w: 120, h: 120 }, ctx);
  assert.equal(big.w, 120); assert.equal(big.h, 120);
  assert.deepEqual(big.ports.filter(q => q.side === "left").map(q => q.x), base.ports.filter(q => q.side === "left").map(q => q.x));
  assert.equal(big.ports.find(q => q.name === "out")!.x, 130, "the output follows the right edge");
  const ys = big.ports.filter(q => q.side === "left").map(q => q.y);
  assert.ok(ys[1]! - ys[0]! > 20, "inputs spread out");
  assert.deepEqual(sizeLimits(and, ctx), { w: 60, h: 60, minW: 40, minH: 30 });
  const small = layoutOf({ ...and, w: 10, h: 10 }, ctx);
  assert.deepEqual([small.w, small.h], [40, 30], "a gate can shrink, but not below its minimum");
  const adder = { id: "a", type: "ADDER", x: 0, y: 0 };
  const limits = sizeLimits(adder, ctx)!;
  assert.equal(limits.minW, limits.w, "labelled boxes never shrink below their natural size");
  assert.deepEqual(sizeLimits({ id: "n", type: "NOT", x: 0, y: 0 }, ctx), { w: 30, h: 20, minW: 20, minH: 10 }, "NOT is small and resizable");
  const bigNot = layoutOf({ id: "n", type: "NOT", x: 0, y: 0, w: 60, h: 40 }, ctx);
  assert.deepEqual(bigNot.ports.map(q => [q.name, q.x, q.y]), [["in", -10, 20], ["out", 70, 20]]);
  assert.deepEqual(layoutOf({ id: "b", type: "CTRLBUF", x: 0, y: 0 }, ctx).ports.find(q => q.name === "ctrl"), { name: "ctrl", dir: "in", width: 1, x: 10, y: 30, side: "bottom" });
  assert.equal(sizeLimits({ id: "p", type: "PIN", x: 0, y: 0 }, ctx), null);

  const pins = { inputs: [{ name: "A", width: 1 }], outputs: [{ name: "Y", width: 1 }] };
  const withSize = (w: unknown) => ({ main: "main", circuits: [{ name: "main", components: [inPin("A"), outPin("Y"), { id: "g", type: "AND", x: 100, y: 0, w, h: 80 }], wires: [] }] });
  assert.equal(readProject(withSize(100), pins).circuits[0]!.components[2]!.w, 100);
  assert.throws(() => readProject(withSize(5), pins), /invalid size/);
  assert.throws(() => readProject(withSize(1.5), pins), /invalid size/);
});
