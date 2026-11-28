import { GATE_TYPES, assignments, compileCircuit, fanInRange, outputValues, simulate, type Circuit, type Gate, type GateType } from "./circuit.ts";
import { CANVAS_WIDTH, canvasHeight, clampGate, freeSlot, gateHeight, gateInputPoint, gateOutputPoint, gateShape, GATE_WIDTH, pinLayout, wirePath, type Point } from "./geometry.ts";

const SVG = "http://www.w3.org/2000/svg";
export const TRUTH_TABLE_MAX_INPUTS = 6;

type Endpoint = { kind: "source"; id: string } | { kind: "sink"; id: string; pin: number };
type Selection = { kind: "gate"; id: string } | { kind: "wire"; index: number } | null;

export type CanvasOptions = {
  inputs: readonly string[];
  outputs: readonly string[];
  circuit: Circuit;
  /** Editing allowed (toolbar, wiring, moving). Input toggles always work. */
  editable: boolean;
  palette?: readonly GateType[];
  label: string;
  onChange?: (circuit: Circuit) => void;
};

export type CircuitCanvas = {
  readonly root: HTMLElement;
  setCircuit(circuit: Circuit): void;
  setEditable(editable: boolean): void;
  focus(): void;
  /** Escape: drop an in-progress wire or the selection. Returns true if it did something. */
  cancel(): boolean;
  dispose(): void;
};

const clone = (c: Circuit): Circuit => ({ gates: c.gates.map(g => ({ ...g })), wires: c.wires.map(w => ({ ...w })) });
const same = (a: Circuit, b: Circuit) => JSON.stringify(a) === JSON.stringify(b);

/** One canvas per host mount; no global state. */
export function createCircuitCanvas(container: HTMLElement, options: CanvasOptions): CircuitCanvas {
  const doc = container.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svgEl = (tag: string, attrs: Record<string, string | number> = {}) => {
    const node = doc.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  };

  let circuit = clone(options.circuit);
  let editable = options.editable;
  let selection: Selection = null;
  let pending: Endpoint | null = null;
  let disposed = false;
  const history: Circuit[] = [];
  const inputValues: Record<string, boolean> = Object.fromEntries(options.inputs.map(name => [name, false]));
  const palette = options.palette?.length ? GATE_TYPES.filter(t => options.palette!.includes(t)) : [...GATE_TYPES];

  const root = el("div", "lh-circuit");
  const toolbar = el("div", "lh-circuit__toolbar");
  const svg = svgEl("svg", { class: "lh-circuit__canvas", role: "application", "aria-label": options.label, tabindex: "0" }) as SVGSVGElement;
  const status = el("div", "lh-circuit__status");
  status.setAttribute("aria-live", "polite");
  const tablePanel = el("div", "lh-circuit__table");
  root.append(toolbar, svg, status);
  container.append(root);

  // ---- toolbar -------------------------------------------------------------
  const gateButtons = el("div", "lh-circuit__group");
  const button = (label: string, title: string, onClick: () => void, className = "") => {
    const b = el("button", `lh-circuit__button ${className}`.trim(), label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", event => { event.preventDefault(); if (!disposed) onClick(); });
    return b;
  };
  for (const type of palette) gateButtons.append(button(type, `Add a ${type} gate`, () => addGate(type), "is-gate"));
  const fewer = button("−", "Fewer inputs on the selected gate", () => changeFanIn(-1));
  const more = button("+", "More inputs on the selected gate", () => changeFanIn(1));
  const fanInLabel = el("span", "lh-circuit__fanin", "inputs");
  const fanIn = el("div", "lh-circuit__group");
  fanIn.append(fewer, fanInLabel, more);
  const remove = button("Delete", "Delete the selection (Delete key)", () => deleteSelection());
  const undoButton = button("Undo", "Undo (Ctrl/Cmd+Z)", () => undo());
  const editTools = el("div", "lh-circuit__group");
  editTools.append(fanIn, remove, undoButton);
  const tableToggle = button("Truth table", "Show the live truth table of your circuit", () => toggleTable(), "is-toggle");
  tableToggle.setAttribute("aria-expanded", "false");
  toolbar.append(gateButtons, editTools, el("span", "lh-circuit__spacer"), tableToggle);

  // ---- mutations -----------------------------------------------------------
  const commit = (next: Circuit) => {
    if (same(next, circuit)) return;
    history.push(circuit);
    if (history.length > 100) history.shift();
    circuit = next;
    render();
    options.onChange?.(clone(circuit));
  };
  const nextId = () => `g${circuit.gates.reduce((max, g) => Math.max(max, Number(g.id.slice(1))), 0) + 1}`;
  function addGate(type: GateType) {
    if (!editable) return;
    const inputs = fanInRange(type)[0] === 1 ? 1 : 2;
    const at = freeSlot(circuit.gates, inputs);
    const gate: Gate = { id: nextId(), type, inputs, x: at.x, y: at.y };
    selection = { kind: "gate", id: gate.id };
    commit({ gates: [...circuit.gates, gate], wires: circuit.wires.map(w => ({ ...w })) });
    say(`Added ${type} gate ${gate.id}. Drag it to move; drag from a pin to wire it.`);
  }
  function changeFanIn(delta: number) {
    if (!editable || selection?.kind !== "gate") return;
    const id = selection.id;
    const gate = circuit.gates.find(g => g.id === id);
    if (!gate) return;
    const [min, max] = fanInRange(gate.type);
    const inputs = Math.min(max, Math.max(min, gate.inputs + delta));
    if (inputs === gate.inputs) return;
    commit({
      gates: circuit.gates.map(g => g.id === id ? { ...g, inputs } : { ...g }),
      wires: circuit.wires.filter(w => !(w.to === id && w.pin >= inputs)).map(w => ({ ...w })),
    });
  }
  function deleteSelection() {
    if (!editable || !selection) return;
    const current = selection;
    selection = null;
    if (current.kind === "gate") {
      commit({ gates: circuit.gates.filter(g => g.id !== current.id).map(g => ({ ...g })), wires: circuit.wires.filter(w => w.from !== current.id && w.to !== current.id).map(w => ({ ...w })) });
      say(`Deleted ${current.id}.`);
    } else {
      commit({ gates: circuit.gates.map(g => ({ ...g })), wires: circuit.wires.filter((_, i) => i !== current.index).map(w => ({ ...w })) });
      say("Deleted wire.");
    }
  }
  function undo() {
    if (!editable) return;
    const previous = history.pop();
    if (!previous) return;
    circuit = previous;
    selection = null;
    pending = null;
    render();
    options.onChange?.(clone(circuit));
  }
  function connect(a: Endpoint, b: Endpoint): boolean {
    const source = a.kind === "source" ? a : b.kind === "source" ? b : null;
    const sink = a.kind === "sink" ? a : b.kind === "sink" ? b : null;
    if (!source || !sink) { say("Connect an output pin (right side of a gate, or an input) to an input pin."); return false; }
    if (source.id === sink.id) { say("A gate cannot feed its own input."); return false; }
    const wires = circuit.wires.filter(w => !(w.to === sink.id && w.pin === sink.pin)).map(w => ({ ...w }));
    wires.push({ from: source.id, to: sink.id, pin: sink.pin });
    selection = null;
    commit({ gates: circuit.gates.map(g => ({ ...g })), wires });
    return true;
  }

  // ---- rendering -----------------------------------------------------------
  let height = canvasHeight(Math.max(options.inputs.length, options.outputs.length), circuit.gates);
  let inputPins = pinLayout(options.inputs, "input", height);
  let outputPins = pinLayout(options.outputs, "output", height);
  let tempWire: SVGPathElement | null = null;
  let tableOpen = false;

  const pointOf = (end: Endpoint): Point | undefined => {
    if (end.kind === "source") {
      if (end.id.startsWith("in:")) return inputPins.find(p => p.name === end.id.slice(3))?.port;
      const gate = circuit.gates.find(g => g.id === end.id);
      return gate && gateOutputPoint(gate);
    }
    if (end.id.startsWith("out:")) return outputPins.find(p => p.name === end.id.slice(4))?.port;
    const gate = circuit.gates.find(g => g.id === end.id);
    return gate && gateInputPoint(gate, end.pin);
  };
  const port = (end: Endpoint, at: Point, value: boolean | undefined) => {
    const g = svgEl("g", { class: `lh-circuit__port ${value === true ? "is-on" : value === false ? "is-off" : ""}`.trim() });
    g.dataset.port = end.kind;
    g.dataset.node = end.id;
    if (end.kind === "sink") g.dataset.pin = String(end.pin);
    if (pending && pending.kind === end.kind && pending.id === end.id && (end.kind === "source" || (pending.kind === "sink" && pending.pin === end.pin))) g.classList.add("is-pending");
    g.append(svgEl("circle", { cx: at.x, cy: at.y, r: 10, class: "lh-circuit__hit" }), svgEl("circle", { cx: at.x, cy: at.y, r: 4 }));
    return g;
  };

  function render() {
    if (disposed) return;
    const compiled = compileCircuit(circuit, { inputs: options.inputs, outputs: options.outputs });
    const values = simulate(compiled, inputValues);
    const outs = outputValues(compiled, values, options.outputs);
    height = canvasHeight(Math.max(options.inputs.length, options.outputs.length), circuit.gates);
    inputPins = pinLayout(options.inputs, "input", height);
    outputPins = pinLayout(options.outputs, "output", height);
    svg.setAttribute("viewBox", `0 0 ${CANVAS_WIDTH} ${height}`);
    svg.classList.toggle("is-editable", editable);

    const wiresLayer = svgEl("g", { class: "lh-circuit__wires" });
    circuit.wires.forEach((wire, index) => {
      const a = pointOf({ kind: "source", id: wire.from });
      const b = pointOf({ kind: "sink", id: wire.to, pin: wire.pin });
      if (!a || !b) return;
      const value = values.get(wire.from);
      const d = wirePath(a, b);
      const g = svgEl("g", { class: `lh-circuit__wire ${value === true ? "is-on" : value === false ? "is-off" : "is-unknown"}${selection?.kind === "wire" && selection.index === index ? " is-selected" : ""}` });
      g.dataset.wire = String(index);
      g.append(svgEl("path", { d, class: "lh-circuit__hit" }), svgEl("path", { d }));
      wiresLayer.append(g);
    });

    const gatesLayer = svgEl("g", { class: "lh-circuit__gates" });
    for (const gate of circuit.gates) {
      const h = gateHeight(gate);
      const shape = gateShape(gate.type, h);
      const value = values.get(gate.id);
      const g = svgEl("g", { class: `lh-circuit__gate${selection?.kind === "gate" && selection.id === gate.id ? " is-selected" : ""}` });
      g.dataset.gate = gate.id;
      const sources = compiled.sources.get(gate.id) ?? [];
      for (let pin = 0; pin < gate.inputs; pin++) {
        const p = gateInputPoint(gate, pin);
        const from = sources[pin];
        g.append(svgEl("line", { x1: p.x, y1: p.y, x2: gate.x + 14, y2: p.y, class: "lh-circuit__stub" }));
        g.append(port({ kind: "sink", id: gate.id, pin }, p, from === undefined ? undefined : values.get(from)));
      }
      const out = gateOutputPoint(gate);
      g.append(svgEl("line", { x1: gate.x + GATE_WIDTH - 4, y1: out.y, x2: out.x, y2: out.y, class: "lh-circuit__stub" }));
      const body = svgEl("g", { transform: `translate(${gate.x} ${gate.y})`, class: "lh-circuit__body" });
      body.append(svgEl("path", { d: shape.body }));
      if (shape.extra) body.append(svgEl("path", { d: shape.extra, class: "lh-circuit__extra" }));
      if (shape.bubble) body.append(svgEl("circle", { cx: shape.bubble.x, cy: shape.bubble.y, r: 4.5 }));
      const labelX = gate.type === "NOT" || gate.type === "BUF" ? 20 : gate.type === "XOR" || gate.type === "XNOR" ? 32 : 26;
      const text = svgEl("text", { x: labelX, y: h / 2, class: "lh-circuit__gate-label" });
      text.textContent = gate.type;
      const idText = svgEl("text", { x: 0, y: -4, class: "lh-circuit__gate-id" });
      idText.textContent = gate.id;
      body.append(text, idText);
      g.append(body, port({ kind: "source", id: gate.id }, out, value));
      gatesLayer.append(g);
    }

    const pinsLayer = svgEl("g", { class: "lh-circuit__pins" });
    for (const pin of inputPins) {
      const on = inputValues[pin.name] === true;
      const g = svgEl("g", { class: `lh-circuit__pin is-input ${on ? "is-on" : "is-off"}` });
      const toggle = svgEl("g", { class: "lh-circuit__toggle", role: "button", "aria-label": `Input ${pin.name} is ${on ? 1 : 0}; click to toggle` });
      toggle.dataset.toggle = pin.name;
      toggle.append(svgEl("rect", { ...pin.box, rx: 6 }));
      const label = svgEl("text", { x: pin.box.x + pin.box.width / 2, y: pin.box.y + pin.box.height / 2 });
      label.textContent = `${pin.name} ${on ? 1 : 0}`;
      toggle.append(label);
      g.append(toggle, svgEl("line", { x1: pin.box.x + pin.box.width, y1: pin.port.y, x2: pin.port.x, y2: pin.port.y, class: "lh-circuit__stub" }));
      g.append(port({ kind: "source", id: `in:${pin.name}` }, pin.port, on));
      pinsLayer.append(g);
    }
    for (const pin of outputPins) {
      const value = outs[pin.name];
      const g = svgEl("g", { class: `lh-circuit__pin is-output ${value === true ? "is-on" : value === false ? "is-off" : "is-unknown"}` });
      g.append(svgEl("rect", { ...pin.box, rx: 6 }));
      const label = svgEl("text", { x: pin.box.x + pin.box.width / 2, y: pin.box.y + pin.box.height / 2 });
      label.textContent = `${pin.name} ${value === undefined ? "?" : value ? 1 : 0}`;
      g.append(label, svgEl("line", { x1: pin.port.x, y1: pin.port.y, x2: pin.box.x, y2: pin.port.y, class: "lh-circuit__stub" }));
      g.append(port({ kind: "sink", id: `out:${pin.name}`, pin: 0 }, pin.port, value));
      pinsLayer.append(g);
    }
    tempWire = svgEl("path", { class: "lh-circuit__temp" }) as SVGPathElement;
    svg.replaceChildren(wiresLayer, gatesLayer, pinsLayer, tempWire);

    toolbar.hidden = false;
    for (const node of [gateButtons, editTools]) node.hidden = !editable;
    const gate = selection?.kind === "gate" ? circuit.gates.find(g => g.id === (selection as { id: string }).id) : undefined;
    const range = gate ? fanInRange(gate.type) : [1, 1];
    fanIn.hidden = !gate || range[0] === range[1];
    if (gate) { fanInLabel.textContent = `${gate.inputs} inputs`; fewer.disabled = gate.inputs <= range[0]!; more.disabled = gate.inputs >= range[1]!; }
    remove.disabled = !selection;
    undoButton.disabled = history.length === 0;
    if (tableOpen) renderTable();
  }

  function renderTable() {
    tablePanel.replaceChildren();
    if (options.inputs.length > TRUTH_TABLE_MAX_INPUTS) {
      tablePanel.append(el("p", "", `The live truth table is shown for up to ${TRUTH_TABLE_MAX_INPUTS} inputs. Toggle inputs on the canvas to try rows.`));
      return;
    }
    const compiled = compileCircuit(circuit, { inputs: options.inputs, outputs: options.outputs });
    const table = el("table");
    const head = el("tr");
    for (const name of options.inputs) head.append(el("th", "is-input", name));
    for (const name of options.outputs) head.append(el("th", "is-output", name));
    table.append(el("thead"), el("tbody"));
    table.tHead!.append(head);
    for (const row of assignments(options.inputs)) {
      const outs = outputValues(compiled, simulate(compiled, row), options.outputs);
      const tr = el("tr");
      if (options.inputs.every(name => row[name] === inputValues[name])) tr.className = "is-current";
      for (const name of options.inputs) tr.append(el("td", "is-input", row[name] ? "1" : "0"));
      for (const name of options.outputs) tr.append(el("td", "is-output", outs[name] === undefined ? "–" : outs[name] ? "1" : "0"));
      table.tBodies[0]!.append(tr);
    }
    tablePanel.append(table);
    if (compiled.problems.length) tablePanel.append(el("p", "", `“–” = not computable yet: ${compiled.problems[0]}`));
  }
  function toggleTable() {
    tableOpen = !tableOpen;
    tableToggle.setAttribute("aria-expanded", String(tableOpen));
    tableToggle.classList.toggle("is-active", tableOpen);
    if (tableOpen) { root.append(tablePanel); renderTable(); }
    else tablePanel.remove();
  }
  const say = (text: string) => { status.textContent = text; };

  // ---- pointer interaction -------------------------------------------------
  type Drag =
    | { kind: "gate"; id: string; offset: Point; start: Circuit; moved: boolean; pointer: number }
    | { kind: "wire"; from: Endpoint; origin: Point; moved: boolean; pointer: number };
  let drag: Drag | null = null;

  const toCanvas = (event: PointerEvent): Point => {
    const matrix = svg.getScreenCTM();
    if (!matrix) return { x: 0, y: 0 };
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: p.x, y: p.y };
  };
  const endpointOf = (target: Element | null): Endpoint | null => {
    const node = target?.closest<SVGGElement>("[data-port]");
    if (!node || !svg.contains(node)) return null;
    const id = node.dataset.node!;
    return node.dataset.port === "source" ? { kind: "source", id } : { kind: "sink", id, pin: Number(node.dataset.pin) };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (disposed || event.button !== 0) return;
    const target = event.target as Element;
    const toggle = target.closest<SVGGElement>("[data-toggle]");
    if (toggle) {
      const name = toggle.dataset.toggle!;
      inputValues[name] = !inputValues[name];
      render();
      say(`${name} = ${inputValues[name] ? 1 : 0}`);
      event.preventDefault();
      return;
    }
    if (!editable) return;
    svg.focus({ preventScroll: true });
    const end = endpointOf(target);
    if (end) {
      if (pending) {
        const from = pending;
        pending = null;
        if (!connect(from, end)) render();
        event.preventDefault();
        return;
      }
      const origin = pointOf(end);
      if (!origin) return;
      drag = { kind: "wire", from: end, origin, moved: false, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    const gateNode = target.closest<SVGGElement>("[data-gate]");
    if (gateNode) {
      const gate = circuit.gates.find(g => g.id === gateNode.dataset.gate);
      if (!gate) return;
      selection = { kind: "gate", id: gate.id };
      pending = null;
      const p = toCanvas(event);
      drag = { kind: "gate", id: gate.id, offset: { x: p.x - gate.x, y: p.y - gate.y }, start: circuit, moved: false, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      render();
      event.preventDefault();
      return;
    }
    const wireNode = target.closest<SVGGElement>("[data-wire]");
    selection = wireNode ? { kind: "wire", index: Number(wireNode.dataset.wire) } : null;
    pending = null;
    render();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const p = toCanvas(event);
    if (drag.kind === "wire") {
      if (!drag.moved && Math.hypot(p.x - drag.origin.x, p.y - drag.origin.y) > 4) drag.moved = true;
      if (drag.moved && tempWire) tempWire.setAttribute("d", drag.from.kind === "source" ? wirePath(drag.origin, p) : wirePath(p, drag.origin));
      return;
    }
    const at = clampGate(p.x - drag.offset.x, p.y - drag.offset.y);
    const id = drag.id;
    const gate = circuit.gates.find(g => g.id === id);
    if (!gate || (gate.x === at.x && gate.y === at.y)) return;
    drag.moved = true;
    circuit = { gates: circuit.gates.map(g => g.id === id ? { ...g, x: at.x, y: at.y } : g), wires: circuit.wires };
    render();
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const current = drag;
    drag = null;
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    if (current.kind === "gate") {
      if (current.moved) {
        const moved = circuit;
        circuit = current.start;
        commit(clone(moved));
      }
      return;
    }
    tempWire?.removeAttribute("d");
    if (!current.moved) {
      pending = current.from;
      say(current.from.kind === "source" ? "Now click an input pin to connect to." : "Now click an output pin to connect from.");
      render();
      return;
    }
    const target = endpointOf(doc.elementFromPoint(event.clientX, event.clientY));
    if (target) connect(current.from, target);
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.kind === "gate") circuit = drag.start;
    drag = null;
    render();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (disposed || !editable || event.isComposing) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selection) { event.preventDefault(); deleteSelection(); return; }
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") { event.preventDefault(); undo(); }
  };
  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerCancel);
  svg.addEventListener("keydown", onKeyDown);

  render();
  say(editable ? "Add gates from the toolbar, drag from a pin to wire, click an input to toggle it." : "Click an input to toggle it and watch the signals.");

  return {
    root,
    setCircuit(next) {
      if (disposed || same(next, circuit)) return;
      circuit = clone(next);
      if (selection?.kind === "gate" && !circuit.gates.some(g => g.id === (selection as { id: string }).id)) selection = null;
      if (selection?.kind === "wire" && selection.index >= circuit.wires.length) selection = null;
      pending = null;
      render();
    },
    setEditable(next) {
      if (disposed || next === editable) return;
      editable = next;
      pending = null;
      drag = null;
      render();
    },
    focus() { if (!disposed) svg.focus({ preventScroll: true }); },
    cancel() {
      if (disposed || (!pending && !selection)) return false;
      pending = null;
      selection = null;
      render();
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      svg.removeEventListener("pointerdown", onPointerDown);
      svg.removeEventListener("pointermove", onPointerMove);
      svg.removeEventListener("pointerup", onPointerUp);
      svg.removeEventListener("pointercancel", onPointerCancel);
      svg.removeEventListener("keydown", onKeyDown);
      root.remove();
    },
  };
}
