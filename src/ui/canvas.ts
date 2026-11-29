import { CATALOG, CATEGORIES, COMPONENTS, defaultAttrs, evenSplit, splitOf, type AttrSpec, type Attrs, type AttrValue, type Category, type Layout, type Side } from "../model/catalog.ts";
import { canPlace, circuitOf, clone, CIRCUIT_NAME_PATTERN, layoutContext, layoutOf, LIMITS, prune, resolveAttrs, sizeLimits, splitRef, type CircuitDoc, type Component, type Pins, type Project } from "../model/project.ts";
import { compile, Simulation } from "../sim/engine.ts";
import { filled, tooltip, type Bit, type Value } from "../sim/value.ts";
import { drawBody, shortValue, svgFactory, valueClass } from "./draw.ts";

export type CanvasOptions = {
  pins: Pins;
  project: Project;
  /** Editing allowed. Poking (inputs, buttons, clock) always works. */
  editable: boolean;
  /** Component types the palette offers; null = all. */
  allowed: Set<string> | null;
  /** The main circuit's clock input pin, if the question has one. */
  clock?: string;
  label: string;
  onChange?: (project: Project) => void;
};

export type CircuitCanvas = {
  readonly root: HTMLElement;
  setProject(project: Project): void;
  setEditable(editable: boolean): void;
  focus(): void;
  /** Host-routed Enter/Escape. True when the canvas used the key. */
  key(key: "Enter" | "Escape"): boolean;
  dispose(): void;
};

type Selection = { kind: "comp"; id: string } | { kind: "wire"; index: number } | null;
type Tab = Category | "Circuits";
const TAB_LABEL: Record<Tab, string> = { Wiring: "Wiring", Gates: "Gates", Plexers: "Plexers", Arithmetic: "Arithmetic", Memory: "Memory", "I/O": "Input/Output", Circuits: "Circuits" };
const MIN_ZOOM = 0.25, MAX_ZOOM = 4;
const MIN_VIEW_HEIGHT = 200, MAX_VIEW_HEIGHT = 1400;
/** The smallest saved position (room above for a pin's label). */
const MIN_X = 0, MIN_Y = 10;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const snap = (v: number) => Math.round(v / 10) * 10;

/** One canvas per host mount; all state is local to it. */
export function createCircuitCanvas(container: HTMLElement, options: CanvasOptions): CircuitCanvas {
  const doc = container.ownerDocument;
  const svgEl = svgFactory(doc);
  const html = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label: string, title: string, onClick: () => void, className = "") => {
    const b = html("button", `lh-circuit__button ${className}`.trim(), label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", event => { event.preventDefault(); if (!disposed) onClick(); });
    return b;
  };

  let project = clone(options.project);
  let editable = options.editable;
  let current = project.main;
  let selection: Selection = null;
  let pending: string | null = null;
  const undoStack: Project[] = [], redoStack: Project[] = [];
  let tab: Tab = options.allowed && ![...options.allowed].some(t => CATALOG.get(t)?.category === "Gates") ? "Wiring" : "Gates";
  let zoom = 1, panX = -20, panY = -30, viewW = 720, viewH = 420, fitted = false;
  const stimulus = new Map<string, Map<string, Value>>();
  let clockBit: Bit = 0;
  let sim!: Simulation;
  let runTimer: ReturnType<typeof setInterval> | undefined;
  let tableOpen = false;
  let disposed = false;
  /** A property edit typed but not yet committed; flushed before anything re-renders. */
  let pendingEdit: (() => void) | null = null;
  const gridId = `lh-circuit-grid-${Math.random().toString(36).slice(2)}`;

  // ---- DOM ------------------------------------------------------------------
  const root = html("div", "lh-circuit");
  const bar = html("div", "lh-circuit__bar");
  const tabs = html("div", "lh-circuit__tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Circuits");
  const circuitTools = html("div", "lh-circuit__group");
  const zoomOut = button("−", "Zoom out (mouse wheel, or −)", () => zoomBy(1 / 1.25));
  const zoomLabel = button("100%", "Reset zoom to 100%", () => zoomTo(1));
  const zoomIn = button("+", "Zoom in (mouse wheel, or +)", () => zoomBy(1.25));
  const fit = button("Fit", "Fit the circuit in view (0)", () => fitView(2));
  const zoomGroup = html("div", "lh-circuit__group lh-circuit__zoom");
  zoomGroup.append(zoomOut, zoomLabel, zoomIn, fit);
  // Each toolbar row stays one line: what does not fit scrolls sideways.
  const scroller = (...children: HTMLElement[]) => { const s = html("div", "lh-circuit__scroll"); s.append(...children); return s; };
  bar.append(scroller(tabs, circuitTools), zoomGroup);

  const palette = html("div", "lh-circuit__palette");
  const cats = html("div", "lh-circuit__cats");
  cats.setAttribute("role", "tablist");
  cats.setAttribute("aria-label", "Component categories");
  const parts = html("div", "lh-circuit__parts");
  const editTools = html("div", "lh-circuit__group");
  const remove = button("Delete", "Delete the selection (Delete key)", () => deleteSelection());
  const undoButton = button("Undo", "Undo (Ctrl/Cmd+Z)", () => undo());
  const redoButton = button("Redo", "Redo (Ctrl/Cmd+Shift+Z)", () => redo());
  editTools.append(remove, undoButton, redoButton);
  const catsRow = html("div", "lh-circuit__cats-row");
  catsRow.append(scroller(cats), editTools);
  const partsRow = html("div", "lh-circuit__parts-row");
  partsRow.append(scroller(parts));
  palette.append(catsRow, partsRow);

  const viewport = html("div", "lh-circuit__viewport");
  const svg = svgEl("svg", { class: "lh-circuit__canvas", role: "application", "aria-label": options.label, tabindex: "0" }) as SVGSVGElement;
  // The properties bar floats over the bottom of the canvas, so selecting a part
  // never changes the height of the answer card.
  const props = html("div", "lh-circuit__props");
  const grip = html("div", "lh-circuit__grip");
  grip.title = "Drag to make the canvas taller or shorter";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.setAttribute("aria-label", "Resize the canvas");
  viewport.append(svg, props, grip);
  const foot = html("div", "lh-circuit__foot");
  const status = html("div", "lh-circuit__status");
  status.setAttribute("aria-live", "polite");
  const tick = button("Tick", "Toggle the clock once", () => tickClock());
  const run = button("▶ Run", "Tick the clock continuously", () => toggleRun());
  const resetButton = button("Reset", "Reset memory and the clock (inputs keep their values)", () => resetSim());
  const tableToggle = button("Truth table", "Show the live truth table of this circuit", () => { tableOpen = !tableOpen; render(); }, "is-toggle");
  const simTools = html("div", "lh-circuit__group");
  simTools.append(tick, run, resetButton, tableToggle);
  foot.append(status, html("span", "lh-circuit__spacer"), simTools);
  const tablePanel = html("div", "lh-circuit__table");
  root.append(bar, palette, viewport, foot);
  container.append(root);

  const say = (text: string, warn = false) => { status.textContent = text; status.title = text; status.classList.toggle("is-warning", warn); };

  // ---- model helpers ----------------------------------------------------------
  const circuit = (): CircuitDoc => circuitOf(project, current) ?? project.circuits[0]!;
  const isMainPin = (c: Component) => current === project.main && c.type === "PIN";
  const topInputs = () => circuit().components.filter(c => c.type === "PIN" && c.attrs?.output !== true)
    .map(c => ({ id: c.id, width: resolveAttrs(CATALOG.get("PIN")!, c.attrs).width as number }));
  const stimulusFor = () => { let m = stimulus.get(current); if (!m) { m = new Map(); stimulus.set(current, m); } return m; };
  const isClockPin = (id: string) => current === project.main && id === options.clock;

  function rebuildSim(keepState: boolean): void {
    const saved = keepState && sim?.compiled.top === current ? sim.exportStates() : undefined;
    sim = new Simulation(compile(project, current));
    if (saved) sim.importStates(saved);
    sim.setClock(clockBit);
    const values = stimulusFor();
    for (const pin of topInputs()) {
      let v = values.get(pin.id);
      if (!v || v.length !== pin.width) { v = filled(pin.width, 0); values.set(pin.id, v); }
      if (isClockPin(pin.id)) v = [clockBit];
      sim.setInput(pin.id, v);
    }
    settle();
  }
  function settle(): void {
    const { stable } = sim.settle();
    if (!stable) say("Oscillation: a feedback loop keeps changing and never settles.", true);
    else if (status.classList.contains("is-warning") && status.textContent?.startsWith("Oscillation")) say("");
  }

  function commit(next: Project, message?: string): void {
    if (same(next, project)) return;
    undoStack.push(project);
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
    project = prune(next);
    afterChange();
    if (message) say(message);
  }
  function afterChange(): void {
    if (!circuitOf(project, current)) current = project.main;
    if (selection?.kind === "comp" && !circuit().components.some(c => c.id === (selection as { id: string }).id)) selection = null;
    if (selection?.kind === "wire" && selection.index >= circuit().wires.length) selection = null;
    rebuildSim(true);
    render();
    options.onChange?.(clone(project));
  }
  const mutate = (fn: (draft: Project, here: CircuitDoc) => string | void) => {
    const draft = clone(project);
    const message = fn(draft, circuitOf(draft, current)!);
    commit(draft, message ?? undefined);
  };
  function undo(): void {
    const previous = undoStack.pop();
    if (!previous || !editable) { if (previous) undoStack.push(previous); return; }
    redoStack.push(project);
    project = previous;
    pending = null;
    afterChange();
  }
  function redo(): void {
    const next = redoStack.pop();
    if (!next || !editable) { if (next) redoStack.push(next); return; }
    undoStack.push(project);
    project = next;
    afterChange();
  }

  const boundsOf = (c: Component, ctx: ReturnType<typeof layoutContext>) => {
    const l = layoutOf(c, ctx);
    return { x: c.x - 12, y: c.y - 18, w: l.w + 24, h: l.h + 36 };
  };
  function freeSpot(here: CircuitDoc, layout: Layout, ctx: ReturnType<typeof layoutContext>): { x: number; y: number } {
    const boxes = here.components.map(c => boundsOf(c, ctx));
    const cx = snap(panX + viewW / zoom / 2 - layout.w / 2), cy = snap(panY + viewH / zoom / 2 - layout.h / 2);
    const free = (x: number, y: number) => boxes.every(b => x + layout.w + 12 < b.x || x - 12 > b.x + b.w || y + layout.h + 18 < b.y || y - 18 > b.y + b.h);
    for (let r = 0; r < 30; r++) {
      for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) { const x = cx + dx * 20, y = cy + dy * 20; if (free(x, y)) return { x, y }; }
      for (let dy = -r + 1; dy < r; dy++) for (const dx of [-r, r]) { const x = cx + dx * 20, y = cy + dy * 20; if (free(x, y)) return { x, y }; }
    }
    return { x: cx, y: cy };
  }
  const nextId = (here: CircuitDoc) => `c${here.components.reduce((m, c) => Math.max(m, /^c(\d+)$/.test(c.id) ? Number(c.id.slice(1)) : 0), 0) + 1}`;

  function addComponent(type: string, attrs?: Attrs): void {
    if (!editable) return;
    let shift = { dx: 0, dy: 0 };
    mutate((draft, here) => {
      const comp: Component = { id: nextId(here), type, x: 0, y: 0, ...(attrs ? { attrs } : {}) };
      const ctx = layoutContext(draft);
      const spot = freeSpot(here, layoutOf(comp, ctx), ctx);
      here.components.push(comp);
      shift = placeAt(here, comp.id, spot.x, spot.y); // where the view is, even past the top-left edge
      selection = { kind: "comp", id: comp.id };
      const def = CATALOG.get(type)!;
      return type === "PIN" ? `Added pin ${comp.id}: the pins of a circuit become the ports of its block. Set Output pin in its properties for outputs.`
        : `Added ${type === "SUB" ? `block ${String(attrs?.circuit)}` : def.name} ${comp.id}. Drag it to move; drag from a port to wire it.`;
    });
    if (shift.dx || shift.dy) { followShift(shift); applyView(); }
  }

  function connect(a: string, b: string): void {
    if (a === b) return;
    const ctx = layoutContext(project);
    const spec = (ref: string) => { const [id, port] = splitRef(ref)!; const c = circuit().components.find(x => x.id === id); return c && layoutOf(c, ctx).ports.find(p => p.name === port); };
    const pa = spec(a), pb = spec(b);
    if (!pa || !pb) return;
    if (splitRef(a)![0] === splitRef(b)![0]) { say("A component cannot be wired to itself."); render(); return; }
    mutate((_draft, here) => {
      // An input takes one wire: rewiring it replaces the old one.
      here.wires = here.wires.filter(w => !((pa.dir === "in" && (w.a === a || w.b === a)) || (pb.dir === "in" && (w.a === b || w.b === b))));
      if (here.wires.some(w => (w.a === a && w.b === b) || (w.a === b && w.b === a))) return;
      here.wires.push({ a, b });
      selection = null;
      return pa.width !== pb.width ? `These ports have different widths (${pa.width} and ${pb.width} bits): the wire is broken until they match.` : undefined;
    });
  }

  function deleteSelection(): void {
    if (!editable || !selection) return;
    const sel = selection;
    if (sel.kind === "comp") {
      const comp = circuit().components.find(c => c.id === sel.id);
      if (!comp) return;
      if (isMainPin(comp)) { say("The question's pins cannot be deleted."); return; }
      selection = null;
      mutate((_d, here) => {
        here.components = here.components.filter(c => c.id !== sel.id);
        here.wires = here.wires.filter(w => splitRef(w.a)![0] !== sel.id && splitRef(w.b)![0] !== sel.id);
        return `Deleted ${sel.id}.`;
      });
    } else {
      selection = null;
      mutate((_d, here) => { here.wires.splice(sel.index, 1); return "Deleted wire."; });
    }
  }

  function setAttr(id: string, key: string, value: AttrValue): void {
    mutate((_d, here) => {
      const comp = here.components.find(c => c.id === id);
      if (!comp) return;
      const def = CATALOG.get(comp.type)!;
      const attrs: Attrs = { ...resolveAttrs(def, comp.attrs), [key]: value };
      if (comp.type === "SPLITTER") {
        if (key === "width") attrs.split = evenSplit(value as number, splitOf(attrs).length);
        if (key === "split") attrs.width = (value as number[]).reduce((s, n) => s + n, 0);
      }
      const defaults = defaultAttrs(def);
      const kept = Object.fromEntries(Object.entries(attrs).filter(([k, v]) => !same(defaults[k], v)));
      if (Object.keys(kept).length) comp.attrs = kept; else delete comp.attrs;
    });
  }

  // ---- circuits -----------------------------------------------------------------
  function switchTo(name: string): void {
    if (name === current || !circuitOf(project, name)) return;
    stopRun();
    current = name;
    selection = null;
    pending = null;
    rebuildSim(false);
    fitView(1);
    render();
    say(name === project.main ? "Main circuit: its pins are the question's inputs and outputs." : `Editing ${name}. Its pins are the ports of the ${name} block; place it from the Circuits category.`);
  }
  function addCircuit(): void {
    if (!editable) return;
    let n = 1;
    while (circuitOf(project, `circuit${n}`)) n++;
    const name = `circuit${n}`;
    mutate(draft => { draft.circuits.push({ name, components: [], wires: [] }); });
    switchTo(name);
    say(`New circuit ${name}. Add Pins from Wiring for its inputs and outputs; then use it as a block from the Circuits category. Double-click its tab to rename it.`);
  }
  function renameCircuit(from: string, to: string): void {
    if (from === to) return;
    if (!CIRCUIT_NAME_PATTERN.test(to)) { say("Circuit names start with a letter and use letters, digits and underscores (max 24).", true); return; }
    if (circuitOf(project, to)) { say(`There is already a circuit called ${to}.`, true); return; }
    const draft = clone(project);
    circuitOf(draft, from)!.name = to;
    for (const c of draft.circuits) for (const comp of c.components) if (comp.type === "SUB" && comp.attrs?.circuit === from) comp.attrs = { ...comp.attrs, circuit: to };
    if (stimulus.has(from)) { stimulus.set(to, stimulus.get(from)!); stimulus.delete(from); }
    if (current === from) current = to; // switch before committing, so the view stays on it
    commit(draft, `Renamed ${from} to ${to}.`);
  }
  function deleteCircuit(name: string): void {
    if (!editable || name === project.main) return;
    const users = project.circuits.filter(c => c.components.some(x => x.type === "SUB" && x.attrs?.circuit === name)).map(c => c.name);
    current = project.main;
    mutate(draft => {
      draft.circuits = draft.circuits.filter(c => c.name !== name);
      for (const c of draft.circuits) {
        const gone = new Set(c.components.filter(x => x.type === "SUB" && x.attrs?.circuit === name).map(x => x.id));
        c.components = c.components.filter(x => !gone.has(x.id));
        c.wires = c.wires.filter(w => !gone.has(splitRef(w.a)![0]) && !gone.has(splitRef(w.b)![0]));
      }
      return `Deleted circuit ${name}${users.length ? ` and its blocks in ${users.join(", ")}` : ""}. Undo brings it back.`;
    });
    stimulus.delete(name);
    rebuildSim(false);
    fitView(1);
    render();
  }

  // ---- simulation controls ------------------------------------------------------------
  const hasClock = () => sim.compiled.prims.some(p => p.def.type === "CLOCK") || (current === project.main && !!options.clock);
  function tickClock(): void {
    clockBit = clockBit === 1 ? 0 : 1;
    sim.setClock(clockBit);
    if (current === project.main && options.clock) { stimulusFor().set(options.clock, [clockBit]); sim.setInput(options.clock, [clockBit]); }
    settle();
    render();
  }
  function toggleRun(): void {
    if (runTimer !== undefined) { stopRun(); render(); return; }
    runTimer = setInterval(() => { if (!disposed) tickClock(); }, 400);
    render();
  }
  function stopRun(): void { if (runTimer !== undefined) { clearInterval(runTimer); runTimer = undefined; } }
  function resetSim(): void {
    stopRun();
    clockBit = 0;
    if (current === project.main && options.clock) stimulusFor().set(options.clock, [0]);
    sim.setClock(0);
    if (current === project.main && options.clock) sim.setInput(options.clock, [0]);
    sim.reset();
    settle();
    render();
    say("Reset: memory cleared, clock at 0.");
  }
  function poke(compId: string, action: string, down: boolean): void {
    const comp = circuit().components.find(c => c.id === compId);
    if (!comp) return;
    if (action.startsWith("bit:") && down) {
      const i = Number(action.slice(4));
      const values = stimulusFor();
      const v = [...(values.get(compId) ?? [])];
      v[i] = v[i] === 1 ? 0 : 1;
      values.set(compId, v);
      sim.setInput(compId, v);
      if (isClockPin(compId)) { clockBit = v[0] as Bit; sim.setClock(clockBit); }
      say(`${String(comp.attrs?.label || "") || compId} = ${shortValue(v)}`);
    } else if (action === "press") {
      const state = sim.stateOf(compId) as { pressed: boolean } | undefined;
      if (!state || state.pressed === down) return;
      state.pressed = down;
      sim.touch(compId);
    } else if (action.startsWith("switch:") && down) {
      const state = sim.stateOf(compId) as { bits: Value } | undefined;
      if (!state) return;
      const i = Number(action.slice(7));
      state.bits[i] = state.bits[i] === 1 ? 0 : 1;
      sim.touch(compId);
    } else return;
    settle();
    render();
  }

  // ---- view -------------------------------------------------------------------------
  function applyView(): void {
    svg.setAttribute("viewBox", `${panX} ${panY} ${viewW / zoom} ${viewH / zoom}`);
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }
  function zoomAround(next: number, wx: number, wy: number): void {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    panX = wx - (wx - panX) * (zoom / z);
    panY = wy - (wy - panY) * (zoom / z);
    zoom = z;
    applyView();
  }
  const centre = () => ({ x: panX + viewW / zoom / 2, y: panY + viewH / zoom / 2 });
  function zoomBy(factor: number): void { const c = centre(); zoomAround(zoom * factor, c.x, c.y); }
  function zoomTo(z: number): void { const c = centre(); zoomAround(z, c.x, c.y); }
  function fitView(maxZoom: number): void {
    const ctx = layoutContext(project);
    const boxes = circuit().components.map(c => boundsOf(c, ctx));
    if (!boxes.length) { zoom = 1; panX = -20; panY = -30; applyView(); return; }
    const x0 = Math.min(...boxes.map(b => b.x)) - 20, y0 = Math.min(...boxes.map(b => b.y)) - 20;
    const x1 = Math.max(...boxes.map(b => b.x + b.w)) + 20, y1 = Math.max(...boxes.map(b => b.y + b.h)) + 20;
    zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(viewW / (x1 - x0), viewH / (y1 - y0), maxZoom)));
    panX = x0 - (viewW / zoom - (x1 - x0)) / 2;
    panY = y0 - (viewH / zoom - (y1 - y0)) / 2;
    applyView();
  }
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    const w = svg.clientWidth, h = svg.clientHeight;
    if (!w || !h || (w === viewW && h === viewH && fitted)) return;
    viewW = w; viewH = h;
    if (!fitted) { fitted = true; fitView(1); } else applyView();
  });
  observer?.observe(svg);

  // ---- rendering ------------------------------------------------------------------------
  let tempWire: SVGPathElement | null = null;

  function render(): void {
    if (disposed) return;
    if (pendingEdit) { const flush = pendingEdit; pendingEdit = null; flush(); return; } // commit renders again
    const ctx = layoutContext(project);
    const here = circuit();
    renderBars();
    applyView();
    svg.classList.toggle("is-editable", editable);

    const defs = svgEl("defs");
    const pattern = svgEl("pattern", { id: gridId, width: 10, height: 10, patternUnits: "userSpaceOnUse" });
    pattern.append(svgEl("circle", { cx: 0, cy: 0, r: 0.8, class: "lh-grid-dot" }));
    defs.append(pattern);
    const grid = svgEl("rect", { x: -5000, y: -5000, width: 30000, height: 30000, fill: `url(#${gridId})`, class: "lh-grid" });

    const byId = new Map(here.components.map(c => [c.id, c]));
    const pointOf = (ref: string) => {
      const parts = splitRef(ref);
      const c = parts && byId.get(parts[0]);
      const p = c && layoutOf(c, ctx).ports.find(x => x.name === parts![1]);
      return c && p ? { x: c.x + p.x, y: c.y + p.y, side: p.side } : null;
    };
    const wires = svgEl("g", { class: "lh-wires" });
    here.wires.forEach((w, index) => {
      const a = pointOf(w.a), b = pointOf(w.b);
      if (!a || !b) return;
      const v = sim.port(w.a);
      const bad = sim.compiled.badWires.has(index);
      const d = wirePath(a, b);
      const g = svgEl("g", { class: `lh-wire ${bad ? "is-bad" : valueClass(v)}${selection?.kind === "wire" && selection.index === index ? " is-selected" : ""}`, "data-wire": index });
      g.append(svgEl("title", {}, bad ? "Width mismatch: the ports have different widths." : tooltip(v ?? [])), svgEl("path", { d, class: "lh-hit" }), svgEl("path", { d, class: "lh-wire-line" }));
      wires.append(g);
    });

    const parts = svgEl("g", { class: "lh-parts" });
    for (const c of here.components) {
      const def = CATALOG.get(c.type);
      if (!def) continue;
      const attrs = resolveAttrs(def, c.attrs);
      const layout = layoutOf(c, ctx);
      const g = svgEl("g", { class: `lh-comp${selection?.kind === "comp" && selection.id === c.id ? " is-selected" : ""}`, transform: `translate(${c.x} ${c.y})`, "data-comp": c.id });
      if (selection?.kind === "comp" && selection.id === c.id) g.append(svgEl("rect", { x: -6, y: -6, width: layout.w + 12, height: layout.h + 12, rx: 4, class: "lh-selection" }));
      // OR and XOR outlines have a curved back: their input stubs reach into it.
      const curvedBack = ["OR", "NOR", "XOR", "XNOR"].includes(def.type) ? Math.round((14 * layout.w) / 60) : 0;
      for (const p of layout.ports) {
        const edge = p.side === "left" ? { x: curvedBack, y: p.y } : p.side === "right" ? { x: layout.w, y: p.y } : p.side === "bottom" ? { x: p.x, y: layout.h } : { x: p.x, y: 0 };
        if (c.type !== "SPLITTER") g.append(svgEl("line", { x1: edge.x, y1: edge.y, x2: p.x, y2: p.y, class: `lh-stub ${p.width > 1 ? "is-wide" : ""}` }));
      }
      g.append(drawBody(c, def, attrs, layout, {
        el: svgEl, value: port => sim.port(`${c.id}.${port}`), state: sim.stateOf(c.id), interactive: true, clock: isClockPin(c.id),
      }));
      for (const p of layout.ports) {
        const ref = `${c.id}.${p.name}`;
        const v = sim.port(ref);
        const port = svgEl("g", { class: `lh-port ${valueClass(v)}${pending === ref ? " is-pending" : ""}`, "data-port": ref });
        port.append(svgEl("title", {}, `${p.label && c.type === "SUB" ? p.label : p.name} · ${p.width} bit${p.width === 1 ? "" : "s"} · ${p.dir === "in" ? "input" : p.dir === "out" ? "output" : "connector"}\n${tooltip(v ?? [])}`));
        port.append(svgEl("circle", { cx: p.x, cy: p.y, r: 9, class: "lh-hit" }), svgEl("circle", { cx: p.x, cy: p.y, r: p.width > 1 ? 4 : 3.2, class: "lh-port-dot" }));
        g.append(port);
      }
      if (editable && selection?.kind === "comp" && selection.id === c.id && sizeLimits(c, ctx)) {
        const handle = svgEl("g", { class: "lh-resize", "data-resize": c.id });
        handle.append(svgEl("title", {}, "Drag to resize"), svgEl("rect", { x: layout.w - 2, y: layout.h - 2, width: 10, height: 10, rx: 2 }));
        g.append(handle);
      }
      parts.append(g);
    }
    tempWire = svgEl("path", { class: "lh-temp" }) as SVGPathElement;
    svg.replaceChildren(defs, grid, wires, parts, tempWire);
    renderProps();
    renderFoot();
  }

  function renderBars(): void {
    // Circuit tabs.
    tabs.replaceChildren();
    for (const c of project.circuits) {
      const t = button(c.name, c.name === project.main ? "Main circuit (the question's pins)" : `Edit ${c.name}${editable ? " · double-click to rename" : ""}`, () => switchTo(c.name), `lh-circuit__tab${c.name === current ? " is-active" : ""}`);
      t.setAttribute("role", "tab");
      t.setAttribute("aria-selected", String(c.name === current));
      if (c.name === project.main) t.textContent = `${c.name} ★`;
      else if (editable) t.addEventListener("dblclick", () => startRename(t, c.name));
      tabs.append(t);
    }
    circuitTools.replaceChildren();
    if (editable) {
      circuitTools.append(button("+ Circuit", "New circuit, reusable as a block", () => addCircuit()));
      if (current !== project.main) circuitTools.append(button("Delete", `Delete the ${current} circuit and its blocks`, () => deleteCircuit(current), "is-danger"));
    }
    // Palette.
    palette.hidden = !editable;
    if (!editable) return;
    cats.replaceChildren();
    const offered = (type: string) => !options.allowed || options.allowed.has(type);
    const available: Tab[] = [...CATEGORIES.filter(cat => COMPONENTS.some(d => d.category === cat && d.type !== "SUB" && offered(d.type) && !(d.type === "PIN" && current === project.main))), "Circuits"];
    if (!available.includes(tab)) tab = available[0]!;
    for (const cat of available) {
      const b = button(TAB_LABEL[cat], `Show ${TAB_LABEL[cat]} components`, () => { tab = cat; render(); }, `lh-circuit__cat${cat === tab ? " is-active" : ""}`);
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(cat === tab));
      cats.append(b);
    }
    parts.replaceChildren();
    if (tab === "Circuits") {
      const blocks = project.circuits.filter(c => c.name !== project.main && canPlace(project, current, c.name));
      for (const c of blocks) parts.append(button(c.name, `Place the ${c.name} circuit as a block`, () => addComponent("SUB", { circuit: c.name }), "is-part is-block"));
      if (!blocks.length) parts.append(html("span", "lh-circuit__hint", current === project.main || project.circuits.length === 1 ? "Create a circuit with + Circuit, give it pins, then place it here as a block." : "No circuit can be placed here without a loop."));
    } else {
      for (const d of COMPONENTS.filter(x => x.category === tab && x.type !== "SUB" && offered(x.type) && !(x.type === "PIN" && current === project.main))) {
        parts.append(button(d.name, `Add ${d.name}`, () => addComponent(d.type), "is-part"));
      }
    }
    remove.disabled = !selection || (selection.kind === "comp" && (() => { const c = circuit().components.find(x => x.id === (selection as { id: string }).id); return !c || isMainPin(c); })());
    undoButton.disabled = undoStack.length === 0;
    redoButton.disabled = redoStack.length === 0;
  }

  function startRename(tabButton: HTMLButtonElement, name: string): void {
    const input = html("input", "lh-circuit__rename");
    input.value = name;
    input.maxLength = 24;
    input.setAttribute("aria-label", `Rename ${name}`);
    let done = false;
    const finish = (save: boolean) => { if (done) return; done = true; if (save) renameCircuit(name, input.value.trim()); render(); };
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); finish(true); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    tabButton.replaceWith(input);
    input.focus();
    input.select();
  }

  function renderProps(): void {
    props.replaceChildren();
    const comp = selection?.kind === "comp" ? circuit().components.find(c => c.id === (selection as { id: string }).id) : undefined;
    props.hidden = !editable || !comp;
    if (!comp || !editable) return;
    const def = CATALOG.get(comp.type)!;
    const attrs = resolveAttrs(def, comp.attrs);
    props.append(html("span", "lh-circuit__props-title", comp.type === "SUB" ? `${comp.id} · block ${String(attrs.circuit)}` : `${comp.id} · ${def.name}`));
    if (isMainPin(comp)) { props.append(html("span", "lh-circuit__hint", "Pin from the question: its name and width are fixed.")); return; }
    if (comp.w !== undefined || comp.h !== undefined) {
      const id = comp.id;
      props.append(button("Natural size", "Undo the resizing of this part", () => mutate((_d, here) => { const k = here.components.find(x => x.id === id); if (k) { delete k.w; delete k.h; } return `${id} is back to its natural size.`; })));
    }
    for (const spec of def.attrs) {
      if (spec.key === "circuit") continue;
      const field = html("label", "lh-circuit__field");
      field.append(html("span", "", spec.label));
      field.append(control(spec, attrs[spec.key]!, value => setAttr(comp.id, spec.key, value)));
      props.append(field);
    }
  }

  function control(spec: AttrSpec, value: AttrValue, onChange: (v: AttrValue) => void): HTMLElement {
    const stopEnter = (input: HTMLInputElement, commitValue: () => void) => {
      input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); input.blur(); } });
      // Typing is committed on change (Enter/blur), or before the panel re-renders.
      input.addEventListener("input", () => { pendingEdit = () => commitValue(); });
      input.addEventListener("change", () => { pendingEdit = null; commitValue(); });
    };
    switch (spec.kind) {
      case "bool": {
        const box = html("input");
        box.type = "checkbox";
        box.checked = value === true;
        box.addEventListener("change", () => onChange(box.checked));
        return box;
      }
      case "choice": {
        const select = html("select");
        for (const c of spec.choices) { const o = html("option", "", c.label); o.value = c.value; o.selected = c.value === value; select.append(o); }
        select.addEventListener("change", () => onChange(select.value));
        return select;
      }
      case "int": {
        const input = html("input");
        input.type = "number";
        input.min = String(spec.min); input.max = String(spec.max); input.step = "1";
        input.value = String(value);
        stopEnter(input, () => {
          const n = Number(input.value);
          if (Number.isInteger(n) && n >= spec.min && n <= spec.max) { if (n !== value) onChange(n); }
          else { say(`${spec.label} must be a whole number from ${spec.min} to ${spec.max}.`, true); input.value = String(value); }
        });
        return input;
      }
      case "text": {
        const input = html("input");
        input.type = "text";
        input.maxLength = spec.maxLength;
        input.value = String(value);
        stopEnter(input, () => { if (input.value !== value) onChange(input.value); });
        return input;
      }
      case "ints": {
        const input = html("input", "is-wide");
        input.type = "text";
        const list = value as number[];
        input.value = spec.key === "contents" ? list.map(n => `0x${n.toString(16)}`).join(" ") : list.join(",");
        input.placeholder = spec.key === "contents" ? "0x3f 0x06 12 …" : "e.g. 1,1,2";
        stopEnter(input, () => {
          const items = input.value.split(/[\s,]+/).filter(Boolean).map(s => Number(s));
          if (items.length <= spec.maxItems && items.every(n => Number.isInteger(n) && n >= spec.min && n <= spec.max) && (spec.key !== "split" || items.length > 0)) { if (!same(items, value)) onChange(items); }
          else { say(`${spec.label}: whole numbers from ${spec.min} to ${spec.max}, separated by spaces or commas.`, true); input.value = list.join(spec.key === "split" ? "," : " "); }
        });
        return input;
      }
    }
  }

  function renderFoot(): void {
    const clocked = hasClock();
    tick.hidden = run.hidden = !clocked;
    tick.textContent = `Tick (clock ${clockBit})`;
    run.textContent = runTimer !== undefined ? "⏸ Stop" : "▶ Run";
    resetButton.hidden = !sim.compiled.stateful && !clocked;
    tableToggle.classList.toggle("is-active", tableOpen);
    tableToggle.setAttribute("aria-expanded", String(tableOpen));
    if (tableOpen) { if (!tablePanel.isConnected) root.append(tablePanel); renderTable(); }
    else tablePanel.remove();
  }

  function renderTable(): void {
    tablePanel.replaceChildren();
    const ins = topInputs().filter(p => !isClockPin(p.id));
    const outs = circuit().components.filter(c => c.type === "PIN" && c.attrs?.output === true)
      .map(c => ({ id: c.id, label: String(c.attrs?.label || "") || c.id }));
    const bits = ins.reduce((n, p) => n + p.width, 0);
    if (!ins.length || !outs.length) { tablePanel.append(html("p", "", "Give this circuit input and output pins to see its truth table.")); return; }
    if (bits > 6) { tablePanel.append(html("p", "", `The live truth table is shown for up to 6 input bits (this circuit has ${bits}). Toggle inputs on the canvas to try values.`)); return; }
    const probe = new Simulation(sim.compiled);
    const table = html("table");
    const head = html("tr");
    const label = (id: string) => String(circuit().components.find(c => c.id === id)?.attrs?.label || "") || id;
    for (const p of ins) head.append(html("th", "is-input", label(p.id)));
    for (const o of outs) head.append(html("th", "is-output", o.label));
    table.createTHead().append(head);
    const body = table.createTBody();
    const now = stimulusFor();
    for (let row = 0; row < 2 ** bits; row++) {
      probe.reset();
      let shift = bits;
      const values: Value[] = [];
      for (const p of ins) {
        shift -= p.width;
        const v = Array.from({ length: p.width }, (_, i) => (((row >> (shift + i)) & 1) as Bit));
        values.push(v);
        probe.setInput(p.id, v);
      }
      const stable = probe.settle().stable;
      const tr = body.insertRow();
      if (ins.every((p, i) => same(now.get(p.id), values[i]))) tr.className = "is-current";
      values.forEach(v => { const td = tr.insertCell(); td.className = "is-input"; td.textContent = shortValue(v); });
      for (const o of outs) { const td = tr.insertCell(); td.className = "is-output"; td.textContent = stable ? shortValue(probe.port(`${o.id}.p`)) : "osc"; }
    }
    tablePanel.append(table);
    if (sim.compiled.stateful) tablePanel.append(html("p", "", "This circuit has memory: each row starts from reset."));
    if (ins.length !== topInputs().length) tablePanel.append(html("p", "", "The clock input is held at 0."));
  }

  // ---- pointer and keyboard -----------------------------------------------------------------
  type Drag =
    | { kind: "comp"; id: string; offset: { x: number; y: number }; start: Project; moved: boolean; pointer: number; poke?: string }
    | { kind: "wire"; from: string; origin: { x: number; y: number; side: Side }; moved: boolean; pointer: number }
    | { kind: "pan"; sx: number; sy: number; px: number; py: number; moved: boolean; pointer: number }
    | { kind: "poke"; comp: string; action: string; pointer: number }
    | { kind: "resize"; id: string; start: Project; moved: boolean; pointer: number };
  let drag: Drag | null = null;

  const toWorld = (event: { clientX: number; clientY: number }) => {
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const portAt = (target: Element | null) => {
    const node = target?.closest?.("[data-port]");
    return node && svg.contains(node) ? node.getAttribute("data-port") : null;
  };
  const portPoint = (ref: string) => {
    const [id, port] = splitRef(ref)!;
    const c = circuit().components.find(x => x.id === id);
    const p = c && layoutOf(c, layoutContext(project)).ports.find(x => x.name === port);
    return c && p ? { x: c.x + p.x, y: c.y + p.y, side: p.side } : null;
  };

  /**
   * Move a part anywhere. Saved positions can't be negative (older versions refuse
   * them), so past the top or left edge the whole circuit slides the other way
   * instead; followShift moves the view with it, so nothing jumps on screen.
   */
  function placeAt(here: CircuitDoc, id: string, x: number, y: number): { dx: number; dy: number } {
    const dx = Math.max(0, MIN_X - x), dy = Math.max(0, MIN_Y - y);
    for (const k of here.components) {
      if (k.id === id) { k.x = x + dx; k.y = y + dy; }
      else if (dx || dy) { k.x += dx; k.y += dy; }
    }
    return { dx, dy };
  }
  function followShift(shift: { dx: number; dy: number }): void {
    panX += shift.dx;
    panY += shift.dy;
  }

  const onPointerDown = (event: PointerEvent) => {
    if (disposed || event.button !== 0) return;
    const target = event.target as Element;
    const pokeNode = target.closest("[data-poke]");
    const compNode = target.closest("[data-comp]");
    if (pokeNode && compNode) {
      const comp = compNode.getAttribute("data-comp")!, action = pokeNode.getAttribute("data-poke")!;
      const c = circuit().components.find(x => x.id === comp);
      if (editable && c && action !== "press") {
        // Editing: a click toggles (and selects), a drag moves the part.
        const p = toWorld(event);
        selection = { kind: "comp", id: comp };
        pending = null;
        drag = { kind: "comp", id: comp, offset: { x: p.x - c.x, y: p.y - c.y }, start: project, moved: false, pointer: event.pointerId, poke: action };
        svg.setPointerCapture(event.pointerId);
        svg.focus({ preventScroll: true });
        render();
        event.preventDefault();
        return;
      }
      drag = { kind: "poke", comp, action, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      poke(comp, action, true);
      event.preventDefault();
      return;
    }
    svg.focus({ preventScroll: true });
    const resizeNode = editable ? target.closest("[data-resize]") : null;
    if (resizeNode) {
      drag = { kind: "resize", id: resizeNode.getAttribute("data-resize")!, start: project, moved: false, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    const ref = editable ? portAt(target) : null;
    if (ref) {
      if (pending) { const from = pending; pending = null; connect(from, ref); event.preventDefault(); return; }
      const origin = portPoint(ref);
      if (!origin) return;
      drag = { kind: "wire", from: ref, origin, moved: false, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (editable && compNode) {
      const c = circuit().components.find(x => x.id === compNode.getAttribute("data-comp"));
      if (!c) return;
      selection = { kind: "comp", id: c.id };
      pending = null;
      const p = toWorld(event);
      drag = { kind: "comp", id: c.id, offset: { x: p.x - c.x, y: p.y - c.y }, start: project, moved: false, pointer: event.pointerId };
      svg.setPointerCapture(event.pointerId);
      render();
      event.preventDefault();
      return;
    }
    const wireNode = editable ? target.closest("[data-wire]") : null;
    if (wireNode) { selection = { kind: "wire", index: Number(wireNode.getAttribute("data-wire")) }; pending = null; render(); return; }
    drag = { kind: "pan", sx: event.clientX, sy: event.clientY, px: panX, py: panY, moved: false, pointer: event.pointerId };
    svg.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.kind === "pan") {
      const dx = event.clientX - drag.sx, dy = event.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      const scale = viewW / zoom / Math.max(1, svg.clientWidth || viewW);
      panX = drag.px - dx * scale;
      panY = drag.py - dy * scale;
      applyView();
      return;
    }
    if (drag.kind === "poke") return;
    const p = toWorld(event);
    if (drag.kind === "wire") {
      if (!drag.moved && Math.hypot(p.x - drag.origin.x, p.y - drag.origin.y) > 4) drag.moved = true;
      if (drag.moved && tempWire) tempWire.setAttribute("d", wirePath(drag.origin, { ...p, side: OPPOSITE[drag.origin.side] }));
      return;
    }
    if (drag.kind === "resize") {
      const id = drag.id;
      const c = circuit().components.find(k => k.id === id);
      const limits = c && sizeLimits(c, layoutContext(project));
      if (!c || !limits) return;
      const w = Math.min(LIMITS.size, Math.max(limits.minW, snap(p.x - c.x)));
      const h = Math.min(LIMITS.size, Math.max(limits.minH, snap(p.y - c.y)));
      if ((c.w ?? limits.w) === w && (c.h ?? limits.h) === h) return;
      drag.moved = true;
      const draft = clone(project);
      const sized = circuitOf(draft, current)!.components.find(k => k.id === id)!;
      if (w === limits.w && h === limits.h) { delete sized.w; delete sized.h; }
      else { sized.w = w; sized.h = h; }
      project = draft;
      render();
      return;
    }
    const x = snap(p.x - drag.offset.x), y = snap(p.y - drag.offset.y);
    const id = drag.id;
    const c = circuit().components.find(k => k.id === id);
    if (!c || (c.x === x && c.y === y)) return;
    drag.moved = true;
    const draft = clone(project);
    const shift = placeAt(circuitOf(draft, current)!, id, x, y);
    project = draft;
    followShift(shift);
    render();
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    if (d.kind === "poke") { poke(d.comp, d.action, false); return; }
    if (d.kind === "pan") { if (!d.moved && (selection || pending)) { selection = null; pending = null; render(); } return; }
    if (d.kind === "resize") { if (d.moved) { const sized = project; project = d.start; commit(sized); } return; }
    if (d.kind === "comp") {
      if (d.moved) { const moved = project; project = d.start; commit(moved); }
      else if (d.poke) poke(d.id, d.poke, true);
      return;
    }
    tempWire?.removeAttribute("d");
    if (!d.moved) { pending = d.from; say("Now click the port to connect to (Escape cancels)."); render(); return; }
    const target = portAt(doc.elementFromPoint(event.clientX, event.clientY));
    if (target) connect(d.from, target);
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.kind === "comp" || drag.kind === "resize") project = drag.start;
    if (drag.kind === "poke") poke(drag.comp, drag.action, false);
    drag = null;
    render();
  };
  // The wheel over the canvas zooms it and never scrolls the page behind it.
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const delta = Math.max(-200, Math.min(200, event.deltaY * unit));
    if (!delta) return;
    const p = toWorld(event);
    zoomAround(zoom * Math.exp(-delta * 0.0015), p.x, p.y);
  };
  // The grip under the canvas changes its height.
  let gripDrag: { pointer: number; y: number; height: number } | null = null;
  const onGripDown = (event: PointerEvent) => {
    if (disposed || event.button !== 0) return;
    gripDrag = { pointer: event.pointerId, y: event.clientY, height: viewport.getBoundingClientRect().height };
    // Follow the pointer anywhere on the page until it is released.
    doc.addEventListener("pointermove", onGripMove);
    doc.addEventListener("pointerup", onGripUp);
    doc.addEventListener("pointercancel", onGripUp);
    event.preventDefault();
  };
  const onGripMove = (event: PointerEvent) => {
    if (!gripDrag || event.pointerId !== gripDrag.pointer) return;
    viewport.style.height = `${Math.round(Math.min(MAX_VIEW_HEIGHT, Math.max(MIN_VIEW_HEIGHT, gripDrag.height + event.clientY - gripDrag.y)))}px`;
  };
  const onGripUp = (event: PointerEvent) => {
    if (!gripDrag || event.pointerId !== gripDrag.pointer) return;
    if (event.type === "pointerup") onGripMove(event); // the final position, even if moves were coalesced
    gripDrag = null;
    doc.removeEventListener("pointermove", onGripMove);
    doc.removeEventListener("pointerup", onGripUp);
    doc.removeEventListener("pointercancel", onGripUp);
  };
  const onGripKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const height = viewport.getBoundingClientRect().height + (event.key === "ArrowDown" ? 40 : -40);
    viewport.style.height = `${Math.round(Math.min(MAX_VIEW_HEIGHT, Math.max(MIN_VIEW_HEIGHT, height)))}px`;
  };
  grip.tabIndex = 0;
  grip.addEventListener("pointerdown", onGripDown);
  grip.addEventListener("keydown", onGripKey);
  const onKeyDown = (event: KeyboardEvent) => {
    if (disposed || event.isComposing || event.target !== svg) return;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod && (event.key === "+" || event.key === "=")) { event.preventDefault(); zoomBy(1.25); return; }
    if (!mod && event.key === "-") { event.preventDefault(); zoomBy(1 / 1.25); return; }
    if (!mod && event.key === "0") { event.preventDefault(); fitView(2); return; }
    if (!editable) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selection) { event.preventDefault(); deleteSelection(); return; }
    if (mod && !event.altKey && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return; }
    if (mod && !event.altKey && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); return; }
    const step: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };
    const move = step[event.key];
    if (move && selection?.kind === "comp") {
      event.preventDefault();
      const id = selection.id;
      let shift = { dx: 0, dy: 0 };
      mutate((_d, here) => { const c = here.components.find(k => k.id === id); if (c) shift = placeAt(here, id, c.x + move[0], c.y + move[1]); });
      if (shift.dx || shift.dy) { followShift(shift); applyView(); }
    }
  };
  svg.addEventListener("pointerdown", onPointerDown);
  svg.addEventListener("pointermove", onPointerMove);
  svg.addEventListener("pointerup", onPointerUp);
  svg.addEventListener("pointercancel", onPointerCancel);
  svg.addEventListener("wheel", onWheel, { passive: false });
  svg.addEventListener("keydown", onKeyDown);

  rebuildSim(false);
  applyView();
  render();
  say(editable
    ? "Pick a category, add parts, drag from a port to wire. Click input bits to toggle them. The wheel zooms, drag the background to pan."
    : "Click input bits to toggle them and watch the signals. The wheel zooms, drag the background to pan.");

  const activeField = () => {
    const a = doc.activeElement;
    return a && root.contains(a) && (a.tagName === "INPUT" || a.tagName === "SELECT") ? a as HTMLElement : null;
  };

  return {
    root,
    setProject(next) {
      if (disposed || same(next, project)) return;
      project = clone(next);
      if (!circuitOf(project, current)) current = project.main;
      if (selection?.kind === "comp" && !circuit().components.some(c => c.id === (selection as { id: string }).id)) selection = null;
      if (selection?.kind === "wire" && selection.index >= circuit().wires.length) selection = null;
      pending = null;
      rebuildSim(true);
      render();
    },
    setEditable(next) {
      if (disposed || next === editable) return;
      editable = next;
      pending = null;
      if (!next && drag?.kind !== "pan") drag = null;
      render();
    },
    focus() { if (!disposed) svg.focus({ preventScroll: true }); },
    key(key) {
      if (disposed) return false;
      const field = activeField();
      if (field) { field.blur(); if (key === "Escape") svg.focus({ preventScroll: true }); return true; }
      if (key === "Escape" && (pending || selection)) { pending = null; selection = null; render(); return true; }
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopRun();
      observer?.disconnect();
      svg.removeEventListener("pointerdown", onPointerDown);
      svg.removeEventListener("pointermove", onPointerMove);
      svg.removeEventListener("pointerup", onPointerUp);
      svg.removeEventListener("pointercancel", onPointerCancel);
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("keydown", onKeyDown);
      grip.removeEventListener("pointerdown", onGripDown);
      grip.removeEventListener("keydown", onGripKey);
      doc.removeEventListener("pointermove", onGripMove);
      doc.removeEventListener("pointerup", onGripUp);
      doc.removeEventListener("pointercancel", onGripUp);
      root.remove();
    },
  };
}

type End = { x: number; y: number; side: Side };
const OPPOSITE: Record<Side, Side> = { left: "right", right: "left", top: "bottom", bottom: "top" };
/** A smooth curve leaving each port outward from its own side of the component. */
export function wirePath(a: End, b: End): string {
  const reach = Math.max(20, Math.min(120, Math.hypot(b.x - a.x, b.y - a.y) / 2));
  const out = (e: End) => ({ x: e.x + (e.side === "right" ? reach : e.side === "left" ? -reach : 0), y: e.y + (e.side === "bottom" ? reach : e.side === "top" ? -reach : 0) });
  const ca = out(a), cb = out(b);
  return `M${a.x} ${a.y} C${ca.x} ${ca.y} ${cb.x} ${cb.y} ${b.x} ${b.y}`;
}
