import type { Circuit } from "../src/circuit.ts";

export const fullAdder: Circuit = {
  gates: [
    { id: "g1", type: "XOR", inputs: 2, x: 0, y: 0 },
    { id: "g2", type: "XOR", inputs: 2, x: 0, y: 0 },
    { id: "g3", type: "AND", inputs: 2, x: 0, y: 0 },
    { id: "g4", type: "AND", inputs: 2, x: 0, y: 0 },
    { id: "g5", type: "OR", inputs: 2, x: 0, y: 0 },
  ],
  wires: [
    { from: "in:A", to: "g1", pin: 0 }, { from: "in:B", to: "g1", pin: 1 },
    { from: "g1", to: "g2", pin: 0 }, { from: "in:Cin", to: "g2", pin: 1 },
    { from: "in:A", to: "g3", pin: 0 }, { from: "in:B", to: "g3", pin: 1 },
    { from: "g1", to: "g4", pin: 0 }, { from: "in:Cin", to: "g4", pin: 1 },
    { from: "g3", to: "g5", pin: 0 }, { from: "g4", to: "g5", pin: 1 },
    { from: "g2", to: "out:S", pin: 0 }, { from: "g5", to: "out:Cout", pin: 0 },
  ],
};
