import { CATALOG, defaultAttrs, splitOf, type AttrSpec, type Attrs, type ComponentDef, type Layout, type LayoutContext, type PortSpec, type SubPorts } from "./catalog.ts";

/**
 * The saved answer (contract v2): a Logisim-style project of named circuits.
 * The main circuit holds one PIN component per payload pin, whose id is the pin
 * name. Other circuits are the learner's reusable blocks: their PIN components
 * become the block's ports when the circuit is placed as a SUB component.
 * Wires join two ports, written "<componentId>.<port>".
 */
/** w/h: the learner's size for a resizable component (absent = its natural size). */
export type Component = { id: string; type: string; x: number; y: number; w?: number; h?: number; attrs?: Attrs };
export type Wire = { a: string; b: string };
export type CircuitDoc = { name: string; components: Component[]; wires: Wire[] };
export type Project = { main: string; circuits: CircuitDoc[] };
export type PinDecl = { name: string; width: number };
export type Pins = { inputs: PinDecl[]; outputs: PinDecl[] };

export const MAIN = "main";
export const LIMITS = { circuits: 32, components: 400, wires: 1500, coordinate: 20000, depth: 12, size: 800 };
export const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,15}$/;
export const CIRCUIT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;
export const PIN_DECL_PATTERN = /^([A-Za-z_][A-Za-z0-9_]{0,15})(?:\[([1-9][0-9]?)\])?$/;

export function parsePinDecl(text: string): PinDecl {
  const m = PIN_DECL_PATTERN.exec(text);
  if (!m) throw new Error(`Pin "${text}" must be a name, optionally with a width such as "A[4]".`);
  const width = m[2] === undefined ? 1 : Number(m[2]);
  if (width > 32) throw new Error(`Pin "${text}" is wider than 32 bits.`);
  return { name: m[1]!, width };
}
export const pinText = (p: PinDecl) => (p.width === 1 ? p.name : `${p.name}[${p.width}]`);

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const circuitOf = (project: Project, name: string) => project.circuits.find(c => c.name === name);

/** Attributes with defaults filled in. Assumes they were validated. */
export function resolveAttrs(def: ComponentDef, attrs: Attrs | undefined): Attrs {
  return { ...defaultAttrs(def), ...(attrs ?? {}) };
}

/** Ports a circuit exposes as a block: input pins on the left, outputs on the right, top to bottom. */
export function subPortsOf(circuit: CircuitDoc): SubPorts {
  const pins = circuit.components.filter(c => c.type === "PIN").slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const entry = (c: Component) => {
    const attrs = resolveAttrs(CATALOG.get("PIN")!, c.attrs);
    return { id: c.id, label: String(attrs.label) || c.id, width: attrs.width as number };
  };
  return {
    inputs: pins.filter(c => c.attrs?.output !== true).map(entry),
    outputs: pins.filter(c => c.attrs?.output === true).map(entry),
  };
}

export function layoutContext(project: Project): LayoutContext {
  const cache = new Map<string, SubPorts | null>();
  return {
    subPorts(name) {
      if (!cache.has(name)) { const c = circuitOf(project, name); cache.set(name, c ? subPortsOf(c) : null); }
      return cache.get(name)!;
    },
  };
}

export function layoutOf(component: Component, ctx: LayoutContext): Layout {
  const def = CATALOG.get(component.type)!;
  const base = def.layout(resolveAttrs(def, component.attrs), ctx);
  if (component.w === undefined && component.h === undefined) return base;
  const limits = sizeLimits(component, ctx);
  if (!limits) return base;
  const clamp = (v: number | undefined, lo: number, natural: number) => Math.min(LIMITS.size, Math.max(lo, v ?? natural));
  return resized(base, clamp(component.w, limits.minW, base.w), clamp(component.h, limits.minH, base.h));
}

/** Components drawn as a gate outline whose width and height may change. */
const RESIZABLE_GATES = new Set(["AND", "OR", "NAND", "NOR", "XOR", "XNOR", "NOT", "BUF", "CTRLBUF", "CTRLINV"]);
const ONE_INPUT_GATES = new Set(["NOT", "BUF", "CTRLBUF", "CTRLINV"]);
const RESIZABLE_CATEGORIES = new Set(["Plexers", "Arithmetic", "Memory"]);
const RESIZABLE_TYPES = new Set(["SUB", "EXTENDER", "ODDPARITY", "EVENPARITY"]);
export function isResizable(type: string): boolean {
  const def = CATALOG.get(type);
  return !!def && (RESIZABLE_GATES.has(type) || RESIZABLE_TYPES.has(type) || RESIZABLE_CATEGORIES.has(def.category));
}

/**
 * Natural and smallest sizes. Boxes with labelled ports and blocks never shrink
 * below their natural size, so every label stays readable; plain gates may shrink
 * down to 10 units between inputs, and one-input gates to 20 × 10.
 */
export function sizeLimits(component: Component, ctx: LayoutContext): { w: number; h: number; minW: number; minH: number } | null {
  if (!isResizable(component.type)) return null;
  const def = CATALOG.get(component.type)!;
  const base = def.layout(resolveAttrs(def, component.attrs), ctx);
  if (!RESIZABLE_GATES.has(component.type)) return { w: base.w, h: base.h, minW: base.w, minH: base.h };
  if (ONE_INPUT_GATES.has(component.type)) return { w: base.w, h: base.h, minW: 20, minH: 10 };
  const inputs = base.ports.filter(p => p.side === "left").length;
  return { w: base.w, h: base.h, minW: 40, minH: Math.max(20, inputs * 10) };
}

/** Stretch a layout: ports keep their side, spread along it in proportion. */
export function resized(base: Layout, w: number, h: number): Layout {
  if (w === base.w && h === base.h) return base;
  const along = (v: number, from: number, to: number) => (from > 0 ? Math.round((v * to) / from) : v);
  return {
    w, h,
    ports: base.ports.map(p => {
      switch (p.side) {
        case "left": return { ...p, y: along(p.y, base.h, h) };
        case "right": return { ...p, x: p.x - base.w + w, y: along(p.y, base.h, h) };
        case "top": return { ...p, x: along(p.x, base.w, w) };
        case "bottom": return { ...p, x: along(p.x, base.w, w), y: p.y - base.h + h };
      }
    }),
  };
}

export function portOf(component: Component, name: string, ctx: LayoutContext): PortSpec | undefined {
  return layoutOf(component, ctx).ports.find(p => p.name === name);
}

export function splitRef(ref: string): [string, string] | null {
  const dot = ref.indexOf(".");
  return dot <= 0 || dot === ref.length - 1 ? null : [ref.slice(0, dot), ref.slice(dot + 1)];
}

/** Circuits each circuit places as blocks. */
export function dependencies(project: Project): Map<string, Set<string>> {
  return new Map(project.circuits.map(c => [c.name, new Set(c.components.filter(x => x.type === "SUB").map(x => String(x.attrs?.circuit ?? "")))]));
}

/** Can `host` place `block` without creating a cycle? */
export function canPlace(project: Project, host: string, block: string): boolean {
  if (host === block) return false;
  const deps = dependencies(project);
  const seen = new Set<string>();
  const reaches = (from: string): boolean => {
    if (from === host) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(deps.get(from) ?? [])].some(reaches);
  };
  return !reaches(block);
}

// ---- validation -------------------------------------------------------------
function validateAttrs(def: ComponentDef, raw: unknown, where: string): Attrs {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${where}: attrs must be an object.`);
  const specs = new Map<string, AttrSpec>(def.attrs.map(s => [s.key, s]));
  const out: Attrs = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const spec = specs.get(key);
    if (!spec) throw new Error(`${where}: ${def.name} has no attribute "${key}" (has ${def.attrs.map(s => s.key).join(", ") || "none"}).`);
    const bad = () => new Error(`${where}: invalid ${spec.label.toLowerCase()} (${key}).`);
    switch (spec.kind) {
      case "int": if (typeof value !== "number" || !Number.isInteger(value) || value < spec.min || value > spec.max) throw bad(); break;
      case "bool": if (typeof value !== "boolean") throw bad(); break;
      case "choice": if (typeof value !== "string" || !spec.choices.some(c => c.value === value)) throw bad(); break;
      case "text": if (typeof value !== "string" || value.length > spec.maxLength) throw bad(); break;
      case "ints": if (!Array.isArray(value) || value.length > spec.maxItems || !value.every(v => typeof v === "number" && Number.isInteger(v) && v >= spec.min && v <= spec.max)) throw bad(); break;
    }
    out[key] = Array.isArray(value) ? [...value] : value as Attrs[string];
  }
  const attrs = resolveAttrs(def, out);
  if (def.type === "SPLITTER") {
    const total = splitOf(attrs).reduce((a, b) => a + b, 0);
    if (total !== attrs.width) throw new Error(`${where}: splitter ends carry ${total} bits but its width is ${attrs.width}.`);
  }
  if ((def.type === "ROM" || def.type === "RAM") && (attrs.contents as number[]).length > 2 ** (attrs.addrWidth as number)) {
    throw new Error(`${where}: more contents than addresses.`);
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Structural read of a saved or incoming project. Throws a readable error for
 * malformed data; it does not judge whether the design is complete or correct.
 */
export function readProject(value: unknown, pins: Pins): Project {
  if (!isObject(value)) throw new Error("The answer must be a project object with main and circuits.");
  if (typeof value.main !== "string" || !Array.isArray(value.circuits)) throw new Error("The project needs a main circuit name and a circuits list.");
  if (value.circuits.length === 0 || value.circuits.length > LIMITS.circuits) throw new Error(`A project has 1–${LIMITS.circuits} circuits.`);
  const circuits: CircuitDoc[] = [];
  for (const [i, raw] of value.circuits.entries()) {
    if (!isObject(raw) || typeof raw.name !== "string" || !Array.isArray(raw.components) || !Array.isArray(raw.wires)) throw new Error(`Circuit ${i + 1} needs a name, components and wires.`);
    if (!CIRCUIT_NAME_PATTERN.test(raw.name)) throw new Error(`Circuit name "${raw.name}" must start with a letter and use letters, digits and underscores (max 24).`);
    if (circuits.some(c => c.name === raw.name)) throw new Error(`Two circuits are named "${raw.name}".`);
    if (raw.components.length > LIMITS.components) throw new Error(`Circuit ${raw.name} has more than ${LIMITS.components} components.`);
    if (raw.wires.length > LIMITS.wires) throw new Error(`Circuit ${raw.name} has more than ${LIMITS.wires} wires.`);
    const components: Component[] = [];
    for (const [j, c] of raw.components.entries()) {
      const where = `${raw.name}: component ${isObject(c) && typeof c.id === "string" ? c.id : j + 1}`;
      if (!isObject(c) || typeof c.id !== "string" || !ID_PATTERN.test(c.id)) throw new Error(`${where} has an invalid id.`);
      if (components.some(x => x.id === c.id)) throw new Error(`${raw.name}: component id ${c.id} is used twice.`);
      const def = typeof c.type === "string" ? CATALOG.get(c.type) : undefined;
      if (!def) throw new Error(`${where} has an unknown type ${String(c.type)}.`);
      if (typeof c.x !== "number" || typeof c.y !== "number" || !Number.isFinite(c.x) || !Number.isFinite(c.y) || c.x < 0 || c.y < 0 || c.x > LIMITS.coordinate || c.y > LIMITS.coordinate) throw new Error(`${where} has an invalid position.`);
      const attrs = validateAttrs(def, c.attrs, where);
      for (const key of ["w", "h"] as const) {
        const v = c[key];
        if (v !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 10 || v > LIMITS.size)) throw new Error(`${where} has an invalid size.`);
      }
      const size = isResizable(def.type) ? { ...(typeof c.w === "number" ? { w: c.w } : {}), ...(typeof c.h === "number" ? { h: c.h } : {}) } : {};
      components.push({ id: c.id, type: def.type, x: c.x, y: c.y, ...size, ...(Object.keys(attrs).length ? { attrs } : {}) });
    }
    circuits.push({ name: raw.name, components, wires: [] });
    const wires = raw.wires;
    (circuits.at(-1)!).wires = wires.map((w, j) => {
      if (!isObject(w) || typeof w.a !== "string" || typeof w.b !== "string") throw new Error(`${raw.name}: wire ${j + 1} needs a and b port references.`);
      return { a: w.a, b: w.b };
    });
  }
  const project: Project = { main: value.main, circuits };
  const main = circuitOf(project, project.main);
  if (!main) throw new Error(`The main circuit "${project.main}" is missing.`);

  // Subcircuit references and cycles.
  for (const circuit of circuits) {
    for (const c of circuit.components.filter(x => x.type === "SUB")) {
      const target = String(c.attrs?.circuit ?? "");
      if (!circuitOf(project, target)) throw new Error(`${circuit.name}: block ${c.id} uses missing circuit "${target}".`);
      if (target === project.main) throw new Error(`${circuit.name}: the main circuit cannot be used as a block.`);
    }
  }
  const deps = dependencies(project);
  const visiting = new Set<string>(), done = new Set<string>();
  const visit = (name: string, path: string[]) => {
    if (done.has(name)) return;
    if (visiting.has(name)) throw new Error(`Circuits use each other in a loop: ${[...path.slice(path.indexOf(name)), name].join(" → ")}.`);
    if (path.length > LIMITS.depth) throw new Error(`Blocks are nested more than ${LIMITS.depth} levels deep.`);
    visiting.add(name);
    for (const d of deps.get(name) ?? []) visit(d, [...path, name]);
    visiting.delete(name);
    done.add(name);
  };
  for (const c of circuits) visit(c.name, []);

  // Main pins are exactly the payload pins.
  const pinsInMain = main.components.filter(c => c.type === "PIN");
  const expected = [...pins.inputs.map(p => ({ ...p, output: false })), ...pins.outputs.map(p => ({ ...p, output: true }))];
  for (const p of expected) {
    const c = pinsInMain.find(x => x.id === p.name);
    if (!c) throw new Error(`The main circuit is missing pin ${p.name}.`);
    const attrs = resolveAttrs(CATALOG.get("PIN")!, c.attrs);
    if (attrs.width !== p.width || attrs.output !== p.output) throw new Error(`Pin ${p.name} must be a ${p.width}-bit ${p.output ? "output" : "input"}.`);
  }
  for (const c of pinsInMain) if (!expected.some(p => p.name === c.id)) throw new Error(`The main circuit's pins are fixed by the question; ${c.id} is not one of them.`);

  // Wires reference existing ports.
  const ctx = layoutContext(project);
  for (const circuit of circuits) {
    const byId = new Map(circuit.components.map(c => [c.id, c]));
    for (const [j, w] of circuit.wires.entries()) {
      for (const ref of [w.a, w.b]) {
        const parts = splitRef(ref);
        const comp = parts && byId.get(parts[0]);
        if (!parts || !comp || !portOf(comp, parts[1], ctx)) throw new Error(`${circuit.name}: wire ${j + 1} ends at unknown port "${ref}".`);
      }
      if (w.a === w.b) throw new Error(`${circuit.name}: wire ${j + 1} connects a port to itself.`);
    }
  }
  return project;
}

// ---- construction helpers used by the editor ------------------------------------
export function mainPin(p: PinDecl, output: boolean, x: number, y: number): Component {
  const attrs: Attrs = {};
  if (p.width !== 1) attrs.width = p.width;
  if (output) attrs.output = true;
  return { id: p.name, type: "PIN", x, y, ...(Object.keys(attrs).length ? { attrs } : {}) };
}

export function newProject(pins: Pins): Project {
  const rows = Math.max(pins.inputs.length, pins.outputs.length);
  const step = rows > 6 ? 50 : 60;
  return {
    main: MAIN,
    circuits: [{
      name: MAIN,
      components: [
        ...pins.inputs.map((p, i) => mainPin(p, false, 20, 30 + i * step)),
        ...pins.outputs.map((p, i) => mainPin(p, true, 640, 30 + i * step)),
      ],
      wires: [],
    }],
  };
}

/** Pins in main always match the payload, whatever an older draft contained. */
export function ensureMainPins(project: Project, pins: Pins): Project {
  const next = clone(project);
  let main = circuitOf(next, next.main);
  if (!main) { main = { name: next.main, components: [], wires: [] }; next.circuits.unshift(main); }
  const fresh = newProject(pins).circuits[0]!.components;
  const wanted = new Set(fresh.map(c => c.id));
  main.components = main.components.filter(c => c.type !== "PIN" || wanted.has(c.id));
  for (const pin of fresh) {
    const existing = main.components.find(c => c.id === pin.id);
    if (!existing) main.components.push(pin);
    else { existing.type = "PIN"; if (pin.attrs) existing.attrs = { ...pin.attrs, ...(existing.attrs?.label ? { label: existing.attrs.label } : {}) }; else delete existing.attrs; }
  }
  return prune(next);
}

/** Drop wires whose ports no longer exist (after deleting a pin, changing a width…). */
export function prune(project: Project): Project {
  const ctx = layoutContext(project);
  for (const circuit of project.circuits) {
    const byId = new Map(circuit.components.map(c => [c.id, c]));
    circuit.wires = circuit.wires.filter(w => [w.a, w.b].every(ref => {
      const parts = splitRef(ref);
      const comp = parts && byId.get(parts[0]);
      return !!parts && !!comp && !!portOf(comp, parts[1], ctx);
    }));
  }
  return project;
}

// ---- contract v1 (0.1.0) answers --------------------------------------------------
type V1Gate = { id: string; type: string; inputs: number; x: number; y: number };
type V1Wire = { from: string; to: string; pin: number };

export function isV1Circuit(value: unknown): value is { gates: V1Gate[]; wires: V1Wire[] } {
  return isObject(value) && Array.isArray(value.gates) && Array.isArray(value.wires) && !("circuits" in value);
}

/** 0.1.0 single-circuit answers: 1-bit pins and gates with point-to-point wires. */
export function fromV1(value: { gates: V1Gate[]; wires: V1Wire[] }, pins: Pins): Project {
  const project = newProject(pins);
  const main = project.circuits[0]!;
  // 0.1.0 laid pins out evenly over the canvas height.
  const height = Math.max(300, 56 * (Math.max(pins.inputs.length, pins.outputs.length) + 1), ...value.gates.map(g => g.y + Math.max(40, g.inputs * 20) + 40));
  const place = (list: PinDecl[], x: number) => list.forEach((p, i) => {
    const c = main.components.find(x => x.id === p.name)!;
    c.x = x; c.y = Math.round((height / (list.length + 1)) * (i + 1)) - 10;
  });
  place(pins.inputs, 20);
  place(pins.outputs, 660);
  for (const g of value.gates) {
    const single = g.type === "NOT" || g.type === "BUF";
    const attrs: Attrs = {};
    if (!single && g.inputs !== 2) attrs.inputs = g.inputs;
    if ((g.type === "XOR" || g.type === "XNOR") && g.inputs > 2) attrs.mode = "odd"; // 0.1.0 used odd parity
    main.components.push({ id: g.id, type: g.type, x: Math.max(0, g.x), y: Math.max(0, g.y), ...(Object.keys(attrs).length ? { attrs } : {}) });
  }
  const source = (from: string) => (from.startsWith("in:") ? `${from.slice(3)}.p` : `${from}.out`);
  const sink = (to: string, pin: number) => {
    if (to.startsWith("out:")) return `${to.slice(4)}.p`;
    const g = value.gates.find(x => x.id === to);
    return g && (g.type === "NOT" || g.type === "BUF") ? `${to}.in` : `${to}.in${pin}`;
  };
  main.wires = value.wires.map(w => ({ a: source(w.from), b: sink(w.to, w.pin) }));
  return project;
}
