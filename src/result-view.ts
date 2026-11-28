import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import type { CircuitTestResult } from "./grader.ts";

export function badgeText(result: CircuitTestResult): string {
  if (result.status === "error") return "Could not check circuit";
  const rows = `${result.checkedRows - result.failedRows}/${result.checkedRows} rows`;
  return result.status === "passed" ? `Tests passed · ${rows}` : `Tests failed · ${rows}`;
}

/** The badge goes in the host heading slot when offered; details stay in the footer/body. */
export function mountTestResult(container: HTMLElement, ui: Pick<PluginFrontendContext["ui"], "mountBadge">, result: CircuitTestResult, signal: AbortSignal, headerContainer?: HTMLElement): () => void {
  if (signal.aborted) return () => {};
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-circuit-result";
  root.dataset.testStatus = result.status;
  const badgeRoot = doc.createElement("span");
  badgeRoot.className = "lh-circuit-result__badge";
  (headerContainer ?? root).append(badgeRoot);
  container.append(root);
  let badge: ReturnType<PluginFrontendContext["ui"]["mountBadge"]> | undefined;
  let detailsCleanup: (() => void) | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    try { detailsCleanup?.(); }
    finally { try { badge?.dispose(); } finally { badgeRoot.remove(); root.remove(); } }
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    badge = ui.mountBadge(badgeRoot, {
      text: badgeText(result),
      ...(result.status === "passed" ? { color: "var(--color-green-500, #22c55e)" } : result.status === "failed" ? { color: "var(--color-red-500, #ef4444)" } : {}),
    }, { signal });
    if (disposed) { badge.dispose(); return dispose; }
    detailsCleanup = mountDisclosure(root, "check-details", "Check details", signal, body => renderDetails(body, result));
    if (disposed) detailsCleanup();
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function renderDetails(body: HTMLElement, result: CircuitTestResult) {
  const doc = body.ownerDocument;
  const p = (text: string) => { const node = doc.createElement("p"); node.textContent = text; body.append(node); };
  if (result.message) p(result.message);
  if (result.status !== "error") {
    const parts = result.componentCount === undefined ? `${result.gateCount} gate${result.gateCount === 1 ? "" : "s"}` : `${result.componentCount} component${result.componentCount === 1 ? "" : "s"}, ${result.gateCount} gate${result.gateCount === 1 ? "" : "s"}`;
    p(`${result.checkedRows - result.failedRows} of ${result.checkedRows} checks match${result.mode ? ` (${result.mode})` : ""} · ${parts}.`);
  }
  if (result.problems.length) {
    const list = doc.createElement("ul");
    for (const text of result.problems) { const li = doc.createElement("li"); li.textContent = text; list.append(li); }
    body.append(list);
  }
  if (result.failures.length) {
    const first = result.failures[0]!;
    const inputs = Object.keys(first.inputs), outputs = [...new Set(result.failures.flatMap(f => Object.keys(f.expected)))];
    const table = doc.createElement("table");
    table.className = "lh-circuit-result__rows";
    const head = doc.createElement("tr");
    const th = (text: string, className = "") => { const c = doc.createElement("th"); c.textContent = text; if (className) c.className = className; head.append(c); };
    const rows = result.failures.some(f => f.row !== undefined);
    if (rows) th("Row");
    for (const name of inputs) th(name);
    for (const name of outputs) th(`${name} expected`, "is-output");
    for (const name of outputs) th(`${name} got`, "is-output");
    table.createTHead().append(head);
    const tbody = table.createTBody();
    for (const row of result.failures) {
      const tr = tbody.insertRow();
      const td = (text: string, className = "") => { const c = tr.insertCell(); c.textContent = text; if (className) c.className = className; };
      if (rows) td(String(row.row ?? ""));
      for (const name of inputs) td(String(row.inputs[name] ?? ""));
      for (const name of outputs) td(String(row.expected[name] ?? ""), "is-output");
      for (const name of outputs) {
        const got = row.actual[name];
        td(got === null || got === undefined ? "–" : String(got), got === row.expected[name] ? "is-output" : "is-output is-wrong");
      }
    }
    body.append(table);
    if (result.failedRows > result.failures.length) p(`…and ${result.failedRows - result.failures.length} more failing row${result.failedRows - result.failures.length === 1 ? "" : "s"}.`);
  }
  for (const text of result.warnings) p(text);
  if (result.netlist) {
    const pre = doc.createElement("pre");
    pre.textContent = result.netlist;
    body.append(pre);
  }
}
