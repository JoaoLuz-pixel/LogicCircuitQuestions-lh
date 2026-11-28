import type { Gate, GateType } from "./circuit.ts";

/** Canvas user units. The SVG scales to the card width; the height grows with content. */
export const CANVAS_WIDTH = 720;
export const MIN_CANVAS_HEIGHT = 300;
export const GRID = 10;
export const GATE_WIDTH = 60;
const PIN_STUB = 10;
const PIN_BOX = { width: 46, height: 28 };
const PIN_MARGIN = 14;

export type Point = { x: number; y: number };

export function gateHeight(gate: Pick<Gate, "inputs">): number {
  return Math.max(40, gate.inputs * 20);
}

const inverted = (type: GateType) => type === "NAND" || type === "NOR" || type === "XNOR" || type === "NOT";

/** Gate input pin k, in canvas coordinates. */
export function gateInputPoint(gate: Gate, pin: number): Point {
  const h = gateHeight(gate);
  return { x: gate.x - PIN_STUB, y: gate.y + ((pin + 0.5) * h) / gate.inputs };
}

export function gateOutputPoint(gate: Gate): Point {
  return { x: gate.x + GATE_WIDTH + PIN_STUB, y: gate.y + gateHeight(gate) / 2 };
}

/** Body outline in gate-local coordinates, plus an optional extra stroke (XOR's back curve). */
export function gateShape(type: GateType, h: number): { body: string; extra?: string; bubble?: Point } {
  const w = inverted(type) ? GATE_WIDTH - 9 : GATE_WIDTH;
  const bubble = inverted(type) ? { x: w + 4.5, y: h / 2 } : undefined;
  const mid = h / 2;
  let shape: { body: string; extra?: string };
  switch (type) {
    case "AND": case "NAND":
      shape = { body: `M0 0 H${w / 2} A${w / 2} ${mid} 0 0 1 ${w / 2} ${h} H0 Z` };
      break;
    case "OR": case "NOR":
      shape = { body: `M0 0 Q${w * 0.33} ${mid} 0 ${h} Q${w * 0.66} ${h} ${w} ${mid} Q${w * 0.66} 0 0 0 Z` };
      break;
    case "XOR": case "XNOR":
      shape = {
        body: `M8 0 Q${8 + w * 0.3} ${mid} 8 ${h} Q${w * 0.7} ${h} ${w} ${mid} Q${w * 0.7} 0 8 0 Z`,
        extra: `M1 0 Q${1 + w * 0.3} ${mid} 1 ${h}`,
      };
      break;
    case "NOT": case "BUF":
      shape = { body: `M4 2 L${w} ${mid} L4 ${h - 2} Z` };
      break;
  }
  return bubble ? { ...shape, bubble } : shape;
}

export type PinLayout = { name: string; box: { x: number; y: number; width: number; height: number }; port: Point };

/** Inputs down the left edge, outputs down the right edge, evenly spaced. */
export function pinLayout(names: readonly string[], side: "input" | "output", height: number): PinLayout[] {
  const spacing = height / (names.length + 1);
  return names.map((name, i) => {
    const cy = Math.round(spacing * (i + 1));
    const x = side === "input" ? PIN_MARGIN : CANVAS_WIDTH - PIN_MARGIN - PIN_BOX.width;
    const box = { x, y: cy - PIN_BOX.height / 2, width: PIN_BOX.width, height: PIN_BOX.height };
    const port = side === "input" ? { x: x + PIN_BOX.width + PIN_STUB, y: cy } : { x: x - PIN_STUB, y: cy };
    return { name, box, port };
  });
}

/** Inputs/outputs need ~56 units each; gates may extend the canvas downwards. */
export function canvasHeight(pinCount: number, gates: readonly Gate[]): number {
  const forPins = 56 * (pinCount + 1);
  const forGates = gates.reduce((max, g) => Math.max(max, g.y + gateHeight(g) + 40), 0);
  return Math.ceil(Math.max(MIN_CANVAS_HEIGHT, forPins, forGates) / GRID) * GRID;
}

export function wirePath(a: Point, b: Point): string {
  const dx = Math.max(30, Math.abs(b.x - a.x) / 2);
  return `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`;
}

/** Gate placement keeps clear of the pin columns. */
export const GATE_AREA = { minX: 100, maxX: CANVAS_WIDTH - 100 - GATE_WIDTH - PIN_STUB, minY: 10 };

export const snap = (value: number) => Math.round(value / GRID) * GRID;

export function clampGate(x: number, y: number): Point {
  return {
    x: Math.min(GATE_AREA.maxX, Math.max(GATE_AREA.minX, snap(x))),
    y: Math.max(GATE_AREA.minY, snap(y)),
  };
}

/** First free grid slot, scanning columns left to right, for a newly added gate. */
export function freeSlot(gates: readonly Gate[], inputs: number): Point {
  const h = gateHeight({ inputs });
  const overlaps = (x: number, y: number) => gates.some(g =>
    x < g.x + GATE_WIDTH + 40 && x + GATE_WIDTH + 40 > g.x && y < g.y + gateHeight(g) + 20 && y + h + 20 > g.y);
  for (let x = 160; x <= GATE_AREA.maxX; x += 110) {
    for (let y = 30; y <= 30 + 60 * 8; y += 60) if (!overlaps(x, y)) return { x, y };
  }
  return { x: 160, y: gates.reduce((max, g) => Math.max(max, g.y + gateHeight(g)), 0) + 30 };
}
