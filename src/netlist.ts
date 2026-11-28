import { CATALOG, defaultAttrs, type PortSpec } from "./model/catalog.ts";
import { layoutContext, layoutOf, resolveAttrs, splitRef, type CircuitDoc, type Component, type Project } from "./model/project.ts";

/**
 * A compact, model-readable description of every circuit, e.g.
 *
 *   circuit main (in A[4], B[4], Cin · out S[4], Cout)
 *     c1 = FullAdder4(A=A, B=B, Cin=Cin)
 *     S = c1.S
 *
 * Each input lists what drives it: a pin, a component port, a splitter end,
 * or "unconnected". Wires and same-label tunnels form the nets.
 */
export function netlist(project: Project): string {
  const ctx = layoutContext(project);
  const order = [project.circuits.find(c => c.name === project.main)!, ...project.circuits.filter(c => c.name !== project.main)];
  return order.map(c => describeCircuit(c, ctx, c.name === project.main)).join("\n\n");
}

function describeCircuit(circuit: CircuitDoc, ctx: ReturnType<typeof layoutContext>, isMain: boolean): string {
  const byId = new Map(circuit.components.map(c => [c.id, c]));
  const portSpec = new Map<string, PortSpec>();
  for (const c of circuit.components) for (const p of layoutOf(c, ctx).ports) portSpec.set(`${c.id}.${p.name}`, p);

  // Nets of ports: wires plus tunnels sharing a label.
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  for (const w of circuit.wires) union(w.a, w.b);
  const tunnels = new Map<string, string>();
  for (const c of circuit.components.filter(x => x.type === "TUNNEL")) {
    const lbl = String(c.attrs?.label ?? "");
    if (!lbl) continue;
    const ref = `${c.id}.p`;
    if (tunnels.has(lbl)) union(tunnels.get(lbl)!, ref); else tunnels.set(lbl, ref);
  }
  const members = new Map<string, string[]>();
  for (const ref of portSpec.keys()) { const root = find(ref); members.set(root, [...(members.get(root) ?? []), ref]); }

  const name = (ref: string): string => {
    const [id, port] = splitRef(ref)!;
    const comp = byId.get(id)!;
    if (comp.type === "PIN") return String(comp.attrs?.label || "") || id;
    if (comp.type === "SUB") return `${id}.${portSpec.get(ref)?.label ?? port}`;
    if (comp.type === "SPLITTER") return port === "c" ? `${id}(bus)` : `${id}[${port.slice(1)}]`;
    return outputs(comp) === 1 ? id : `${id}.${port}`;
  };
  const outputs = (c: Component) => layoutOf(c, ctx).ports.filter(p => p.dir === "out").length;
  const source = (ref: string): string => {
    const others = (members.get(find(ref)) ?? []).filter(r => r !== ref);
    const drivers = others.filter(r => portSpec.get(r)?.dir === "out");
    const through = others.filter(r => portSpec.get(r)?.dir === "io" && byId.get(splitRef(r)![0])?.type !== "TUNNEL");
    const pick = drivers.length ? drivers : through;
    return pick.length ? pick.map(name).join(" & ") : "unconnected";
  };

  // Blocks list their pins in port order (top to bottom), like the block shows them.
  const pins = circuit.components.filter(c => c.type === "PIN");
  if (!isMain) pins.sort((a, b) => a.y - b.y || a.x - b.x);
  const pinText = (c: Component) => { const a = resolveAttrs(CATALOG.get("PIN")!, c.attrs); const n = String(a.label || "") || c.id; return a.width === 1 ? n : `${n}[${a.width}]`; };
  const lines = [`circuit ${circuit.name} (in ${pins.filter(p => p.attrs?.output !== true).map(pinText).join(", ") || "none"} · out ${pins.filter(p => p.attrs?.output === true).map(pinText).join(", ") || "none"})`];
  for (const c of circuit.components) {
    const def = CATALOG.get(c.type)!;
    if (def.role === "pin" || def.role === "text" || def.role === "tunnel") continue;
    const layout = layoutOf(c, ctx);
    const inputs = layout.ports.filter(p => p.dir === "in" || (p.dir === "io" && c.type === "SPLITTER" && p.name === "c"));
    const args = inputs.map(p => `${p.label && c.type === "SUB" ? p.label : p.name}=${source(`${c.id}.${p.name}`)}`);
    const kind = c.type === "SUB" ? String(c.attrs?.circuit) : c.type;
    lines.push(`  ${c.id} = ${kind}${attrText(c)}(${args.join(", ")})`);
  }
  for (const p of pins.filter(x => x.attrs?.output === true)) lines.push(`  ${String(p.attrs?.label || "") || p.id} = ${source(`${p.id}.p`)}`);
  return lines.join("\n");
}

function attrText(c: Component): string {
  if (c.type === "SUB") return c.attrs?.label ? `"${String(c.attrs.label)}"` : "";
  const def = CATALOG.get(c.type)!;
  const defaults = defaultAttrs(def);
  const parts = Object.entries(c.attrs ?? {})
    .filter(([k, v]) => JSON.stringify(defaults[k]) !== JSON.stringify(v))
    .map(([k, v]) => (k === "label" ? `"${String(v)}"` : `${k}=${Array.isArray(v) ? v.join("/") : String(v)}`));
  return parts.length ? `[${parts.join(" ")}]` : "";
}
