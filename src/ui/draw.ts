import { splitOf, type Attrs, type ComponentDef, type Layout } from "../model/catalog.ts";
import type { Component } from "../model/project.ts";
import { E, Z, toNumber, type Bit, type Value } from "../sim/value.ts";

export const SVG_NS = "http://www.w3.org/2000/svg";
export type SvgFactory = (tag: string, attrs?: Record<string, string | number>, text?: string) => SVGElement;
export function svgFactory(doc: Document): SvgFactory {
  return (tag, attrs = {}, text) => {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text !== undefined) node.textContent = text;
    return node;
  };
}

/** What a component body needs to show itself. */
export type DrawEnv = {
  el: SvgFactory;
  /** Current value at one of this component's ports, when simulated. */
  value(port: string): Value | undefined;
  /** Live simulator state (buttons, switches, clocks, flip-flops) when this is a top-level part. */
  state: unknown;
  /** Pokes (toggling input bits, pressing buttons) are wired to this component. */
  interactive: boolean;
  /** This input pin is the question's clock. */
  clock: boolean;
};

export const valueClass = (v: Value | undefined): string => {
  if (!v || v.length === 0) return "is-unknown";
  if (v.includes(E)) return "is-e";
  if (v.every(b => b === Z)) return "is-z";
  if (v.length > 1) return "is-bus";
  return v[0] === 1 ? "is-on" : v[0] === 0 ? "is-off" : "is-z";
};

const bitChar = (b: Bit | undefined) => (b === 0 ? "0" : b === 1 ? "1" : b === E ? "E" : "x");
export function shortValue(v: Value | undefined): string {
  if (!v) return "?";
  const n = toNumber(v);
  if (n === null) return v.length <= 8 ? v.slice().reverse().map(bitChar).join("") : v.includes(E) ? "E" : "x";
  return v.length <= 4 ? v.slice().reverse().map(bitChar).join("") : `0x${n.toString(16).toUpperCase()}`;
}

/** Gate outlines in local coordinates, `width` wide (60 unless resized). */
function gateShape(type: string, h: number, width = 60): { body: string; extra?: string; bubble?: [number, number] } {
  const inverted = type === "NAND" || type === "NOR" || type === "XNOR" || type === "NOT" || type === "CTRLINV";
  const w = inverted ? width - 9 : width, mid = h / 2;
  const bubble: [number, number] | undefined = inverted ? [w + 4.5, mid] : undefined;
  let shape: { body: string; extra?: string };
  switch (type) {
    case "AND": case "NAND": shape = { body: `M0 0 H${w / 2} A${w / 2} ${mid} 0 0 1 ${w / 2} ${h} H0 Z` }; break;
    case "OR": case "NOR": shape = { body: `M0 0 Q${w * 0.33} ${mid} 0 ${h} Q${w * 0.66} ${h} ${w} ${mid} Q${w * 0.66} 0 0 0 Z` }; break;
    case "XOR": case "XNOR": shape = { body: `M8 0 Q${8 + w * 0.3} ${mid} 8 ${h} Q${w * 0.7} ${h} ${w} ${mid} Q${w * 0.7} 0 8 0 Z`, extra: `M1 0 Q${1 + w * 0.3} ${mid} 1 ${h}` }; break;
    default: shape = { body: `M0 0 L${w} ${mid} L0 ${h} Z` }; // NOT and buffers: a triangle filling the body
  }
  return bubble ? { ...shape, bubble } : shape;
}

const GATE_TEXT: Record<string, string> = { AND: "AND", OR: "OR", NAND: "NAND", NOR: "NOR", XOR: "XOR", XNOR: "XNOR", NOT: "", BUF: "", CTRLBUF: "", CTRLINV: "" };
const BOX_TITLE: Record<string, string> = {
  MUX: "MUX", DEMUX: "DMX", DECODER: "DEC", PRIENC: "PRI", BITSELECT: "SEL", ADDER: "+", SUBTRACTOR: "−", MULTIPLIER: "×", DIVIDER: "÷",
  NEGATOR: "−x", COMPARATOR: "CMP", SHIFTER: "", BITADDER: "#1", BITFINDER: "?", DFF: "D", TFF: "T", JKFF: "JK", SRFF: "SR",
  REGISTER: "REG", COUNTER: "CTR", SHIFTREG: "SHR", RANDOM: "RNG", RAM: "RAM", ROM: "ROM", EXTENDER: "ext", ODDPARITY: "2k+1", EVENPARITY: "2k",
};
const SHIFT_TITLE: Record<string, string> = { lsl: "<<", lsr: ">>", asr: ">>>", rol: "↺", ror: "↻" };

/** Body, port labels and live displays; ports and stubs are drawn by the canvas. */
export function drawBody(comp: Component, def: ComponentDef, attrs: Attrs, layout: Layout, env: DrawEnv): SVGGElement {
  const { el } = env;
  const g = el("g", { class: `lh-part lh-part--${def.type.toLowerCase()}` }) as SVGGElement;
  const { w, h } = layout;
  const text = (x: number, y: number, s: string, cls = "", anchor = "middle") => g.append(el("text", { x, y, class: cls, "text-anchor": anchor }, s));
  const userLabel = String(attrs.label ?? "");

  switch (def.type) {
    case "AND": case "OR": case "NAND": case "NOR": case "XOR": case "XNOR": case "NOT": case "BUF": case "CTRLBUF": case "CTRLINV": {
      const shape = gateShape(def.type, h, w);
      if (attrs.width !== 1) g.classList.add("is-wide");
      g.append(el("path", { d: shape.body, class: "lh-body" }));
      if (shape.extra) g.append(el("path", { d: shape.extra, class: "lh-line" }));
      if (shape.bubble) g.append(el("circle", { cx: shape.bubble[0], cy: shape.bubble[1], r: Math.min(4.5, h / 2), class: "lh-body" }));
      const t = GATE_TEXT[def.type] ?? "";
      if (t && w >= 40 && h >= 24) text((def.type.startsWith("X") ? 32 : 26) * w / 60, h / 2, t, "lh-gate-text");
      break;
    }
    case "PIN": {
      const output = attrs.output === true;
      const v = env.value("p");
      const width = attrs.width as number, cols = Math.min(width, 8);
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: output ? 9 : 2, class: `lh-body lh-pin ${valueClass(v)}` }));
      for (let i = 0; i < width; i++) {
        const col = cols - 1 - (i % 8), row = Math.floor((width - 1) / 8) - Math.floor(i / 8);
        const cx = (w - cols * 12) / 2 + col * 12 + 6, cy = (h - Math.ceil(width / 8) * 14) / 2 + row * 14 + 7;
        const cell = el("g", { class: "lh-bit" });
        if (!output && env.interactive) { cell.setAttribute("data-poke", `bit:${i}`); cell.setAttribute("role", "button"); cell.setAttribute("aria-label", `${comp.id} bit ${i}`); }
        cell.append(el("rect", { x: cx - 6, y: cy - 7, width: 12, height: 14, class: "lh-hit" }), el("text", { x: cx, y: cy, class: "lh-bit-text" }, bitChar(v?.[i])));
        g.append(cell);
      }
      const name = userLabel || comp.id;
      text(output ? w + 2 : -2, -6, env.clock ? `${name} ⏱` : name, "lh-pin-label", output ? "start" : "end");
      return g;
    }
    case "CONST": text(w / 2, h / 2, String(attrs.value), "lh-value"); break;
    case "POWER": g.append(el("path", { d: `M10 20 V6 M2 6 H18`, class: "lh-line" })); g.append(el("path", { d: "M10 0 L4 6 H16 Z", class: "lh-body" })); break;
    case "GROUND": g.append(el("path", { d: "M10 0 V8 M2 8 H18 M5 12 H15 M8 16 H12", class: "lh-line" })); break;
    case "CLOCK": {
      const v = (env.state as { value?: Bit } | undefined)?.value;
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 2, class: `lh-body ${v === 1 ? "is-on" : ""}` }));
      g.append(el("path", { d: "M5 14 H10 V6 H16 V14 H22 V6 H25", class: "lh-line" }));
      break;
    }
    case "PROBE": {
      const v = env.value("p");
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 9, class: `lh-body lh-probe ${valueClass(v)}` }));
      text(w / 2, h / 2, shortValue(v), "lh-value");
      break;
    }
    case "TUNNEL": g.append(el("path", { d: `M0 10 L8 0 H${w} V${h} H8 Z`, class: "lh-body" })); text(w / 2 + 4, h / 2, userLabel || "?", "lh-value"); return g;
    case "PULL": g.append(el("path", { d: "M10 0 L10 4 L4 7 L16 11 L4 15 L16 19 L10 22 V30", class: "lh-line" })); text(18, 26, String(attrs.mode), "lh-port-text", "start"); break;
    case "SPLITTER": {
      const ends = splitOf(attrs);
      const cy = layout.ports.find(p => p.name === "c")!.y;
      const ys = ends.map((_, i) => 10 + 20 * i);
      g.append(el("path", { d: `M0 ${cy} H10 M10 ${Math.min(cy, ys[0]!)} V${Math.max(cy, ys.at(-1)!)} ${ys.map(y => `M10 ${y} H20`).join(" ")}`, class: "lh-line lh-spine" }));
      let bit = 0;
      ends.forEach((n, i) => { text(22, ys[i]! - 6, n === 1 ? `${bit}` : `${bit}-${bit + n - 1}`, "lh-port-text", "start"); bit += n; });
      return g;
    }
    case "TEXT": text(0, h / 2, userLabel || "Text", "lh-free-text", "start"); return g;
    case "LED": {
      const v = env.value("in");
      g.append(el("circle", { cx: 10, cy: 10, r: 9, class: `lh-body lh-led ${v?.[0] === 1 ? "is-lit" : ""}` }));
      break;
    }
    case "RGBLED": {
      const on = (p: string) => (env.value(p)?.[0] === 1 ? 255 : 0);
      const lit = on("r") || on("g") || on("b");
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 4, class: "lh-body" }));
      g.append(el("circle", { cx: w / 2, cy: h / 2, r: 11, class: "lh-body", style: lit ? `fill: rgb(${on("r")}, ${on("g")}, ${on("b")})` : "" }));
      break;
    }
    case "SEVENSEG": case "HEXDISPLAY": {
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 4, class: "lh-body" }));
      let lit: boolean[];
      let dp: boolean;
      if (def.type === "SEVENSEG") {
        lit = ["a", "b", "c", "d", "e", "f", "g"].map(p => env.value(p)?.[0] === 1);
        dp = env.value("dp")?.[0] === 1;
      } else {
        const n = toNumber(env.value("in") ?? []);
        lit = n === null ? [false, false, false, false, false, false, true] : HEX_SEGMENTS[n]!.split("").map(c => c === "1");
        dp = env.value("dp")?.[0] === 1;
      }
      const sx = (w - 30) / 2 + 4, sy = (h - 56) / 2;
      const seg = (on: boolean, d: string) => g.append(el("path", { d, class: `lh-seg ${on ? "is-lit" : ""}` }));
      seg(lit[0]!, `M${sx + 4} ${sy} h18`); seg(lit[1]!, `M${sx + 24} ${sy + 2} v24`); seg(lit[2]!, `M${sx + 24} ${sy + 30} v24`);
      seg(lit[3]!, `M${sx + 4} ${sy + 56} h18`); seg(lit[4]!, `M${sx + 2} ${sy + 30} v24`); seg(lit[5]!, `M${sx + 2} ${sy + 2} v24`);
      seg(lit[6]!, `M${sx + 4} ${sy + 28} h18`);
      g.append(el("circle", { cx: sx + 29, cy: sy + 56, r: 2, class: `lh-seg-dot ${dp ? "is-lit" : ""}` }));
      break;
    }
    case "BUTTON": {
      const pressed = (env.state as { pressed?: boolean } | undefined)?.pressed === true;
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 3, class: "lh-body" }));
      const knob = el("rect", { x: pressed ? 7 : 5, y: pressed ? 7 : 5, width: 18, height: 18, rx: 3, class: `lh-knob ${pressed ? "is-lit" : ""}` });
      if (env.interactive) { knob.setAttribute("data-poke", "press"); knob.setAttribute("role", "button"); knob.setAttribute("aria-label", `Button ${userLabel || comp.id}`); }
      g.append(knob);
      break;
    }
    case "SWITCH": {
      const bits = (env.state as { bits?: Value } | undefined)?.bits;
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 3, class: "lh-body" }));
      for (let i = 0; i < (attrs.width as number); i++) {
        const on = bits?.[i] === 1, x = 4 + i * 12;
        const s = el("g", { class: "lh-bit" });
        if (env.interactive) { s.setAttribute("data-poke", `switch:${i}`); s.setAttribute("role", "button"); s.setAttribute("aria-label", `Switch ${i}`); }
        s.append(el("rect", { x, y: 5, width: 9, height: 20, rx: 2, class: "lh-track" }), el("rect", { x: x + 1, y: on ? 6 : 16, width: 7, height: 8, rx: 1, class: `lh-knob ${on ? "is-lit" : ""}` }));
        g.append(s);
      }
      break;
    }
    case "SUB": {
      g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 3, class: "lh-body lh-sub" }));
      text(w / 2, h + 12, String(attrs.circuit), "lh-sub-title");
      break;
    }
    default: {
      // Boxes: plexers, arithmetic, memory, parity, extender.
      if (def.type === "MUX" || def.type === "DEMUX") {
        const slope = Math.min(10, h / 6);
        const d = def.type === "MUX" ? `M0 0 L${w} ${slope} V${h - slope} L0 ${h} Z` : `M0 ${slope} L${w} 0 V${h} L0 ${h - slope} Z`;
        g.append(el("path", { d, class: "lh-body" }));
      } else g.append(el("rect", { x: 0, y: 0, width: w, height: h, rx: 2, class: "lh-body" }));
      const title = def.type === "SHIFTER" ? SHIFT_TITLE[String(attrs.mode)] ?? "<<" : BOX_TITLE[def.type] ?? def.type;
      const stored = def.type === "REGISTER" || def.type === "COUNTER" || def.type === "RANDOM" ? shortValue(env.value("q"))
        : def.category === "Memory" && def.type.endsWith("FF") ? shortValue(env.value("q")) : "";
      text(w / 2, stored ? h / 2 - 7 : h / 2, title, "lh-box-title");
      if (stored) text(w / 2, h / 2 + 8, stored, "lh-value");
    }
  }
  // Port labels inside boxes.
  if (["logic", "sub", "display"].includes(def.role) && !(def.type in GATE_TEXT) && (def.role === "sub" || def.category !== "Wiring")) {
    for (const p of layout.ports) {
      const lbl = p.label ?? (layout.ports.filter(q => q.side === p.side).length > 1 ? p.name : "");
      if (!lbl) continue;
      if (p.side === "left") text(4, p.y, lbl, "lh-port-text", "start");
      else if (p.side === "right") text(w - 4, p.y, lbl, "lh-port-text", "end");
      else if (p.side === "bottom") text(p.x, h - 6, lbl, "lh-port-text");
      else text(p.x, 8, lbl, "lh-port-text");
    }
  }
  if (userLabel && def.type !== "TEXT") text(w / 2, -6, userLabel, "lh-user-label");
  return g;
}

/** Segments a–g for hex digits 0–F. */
const HEX_SEGMENTS = ["1111110", "0110000", "1101101", "1111001", "0110011", "1011011", "1011111", "1110000", "1111111", "1111011", "1110111", "0011111", "1001110", "0111101", "1001111", "1000111"];
