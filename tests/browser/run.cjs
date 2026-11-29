/* Drives the BUILT plugin (dist/) in Electron with real mouse/keyboard input and a
 * mock host page. Usage, after `npm run build`:
 *   <electron> tests/browser/run.cjs [screenshot-dir]
 * Any Electron works (e.g. a LearnHarness checkout's node_modules/electron). */
const { app, BrowserWindow } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..", "..");
const shots = process.argv.find((arg, i) => i > 1 && !arg.startsWith("-") && !arg.endsWith(".cjs"));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
});

// The built backend, through the same public hook the host calls.
let grade;
require(path.join(root, "dist", "backend.cjs")).activate({
  registerQuestionType(d) { grade = d.gradeAnswer; return () => {}; },
  registerProblemType() { return () => {}; },
  registerInstructions() { return () => {}; },
  handle() { return () => {}; },
  manifest: { id: "logic-circuits", version: "0.0.0" },
  directory: path.join(root, "dist"),
});

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const win = new BrowserWindow({ width: 800, height: 1900, show: false, webPreferences: { offscreen: true } });
  const page = win.webContents;
  const errors = [];
  page.on("console-message", (event) => { if (event.level === "error") errors.push(event.message); });
  await win.loadURL(`http://127.0.0.1:${server.address().port}/tests/browser/harness.html`);
  const js = (code) => page.executeJavaScript(code);
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 100 && !(await js("window.__ready === true")); i++) await wait(50);
  assert.equal(await js("window.__ready === true"), true, "harness did not start");
  // Let the offscreen page process input and paint before the next step reads it.
  const settle = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await settle();

  const center = async (selector, within = "#editor") => {
    const box = await js(`(() => { const el = document.querySelector(${JSON.stringify(`${within} ${selector}`)}); if (!el) return null; const t = el.querySelector(".lh-port-dot") ?? el; const r = t.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    assert.ok(box, `missing element ${within} ${selector}`);
    return box;
  };
  const mouse = (type, { x, y }, extra = {}) => page.sendInputEvent({ type, x, y, button: "left", clickCount: 1, ...extra });
  const click = async (selector, within, clickCount = 1) => {
    const p = await center(selector, within);
    mouse("mouseMove", p);
    await settle();
    if (clickCount === 2) { mouse("mouseDown", p); mouse("mouseUp", p); }
    mouse("mouseDown", p, { clickCount });
    mouse("mouseUp", p, { clickCount });
    await settle();
  };
  const drag = async (from, to, within = "#editor") => {
    const a = await center(from, within), b = await center(to, within);
    mouse("mouseMove", a);
    await settle();
    mouse("mouseDown", a);
    for (let i = 1; i <= 6; i++) { mouse("mouseMove", { x: Math.round(a.x + ((b.x - a.x) * i) / 6), y: Math.round(a.y + ((b.y - a.y) * i) / 6) }); await wait(8); }
    mouse("mouseUp", b);
    await settle();
  };
  const key = async (keyCode, modifiers = []) => { page.sendInputEvent({ type: "keyDown", keyCode, modifiers }); page.sendInputEvent({ type: "keyUp", keyCode, modifiers }); await settle(); };
  const type = async (text) => { await page.insertText(text); await settle(); };
  // Tag buttons by their text so selectors stay simple.
  const tagButtons = () => js(`document.querySelectorAll("button").forEach(b => b.dataset.test = b.textContent.trim())`);
  const press = async (text, within = "#editor") => { await tagButtons(); await click(`button[data-test="${text}"]`, within); };
  const last = () => js("window.__published.at(-1)");
  const main = async () => (await last()).value.circuits.find(c => c.name === "main");
  const status = () => js("document.querySelector('#editor .lh-circuit__status').textContent");
  const port = (ref) => `[data-port="${ref}"]`;
  const field = async (label) => {
    await js(`[...document.querySelectorAll("#editor .lh-circuit__field")].forEach(f => f.dataset.test = f.querySelector("span").textContent)`);
    return `.lh-circuit__field[data-test="${label}"] :is(input, select)`;
  };
  const setField = async (label, text) => {
    await click(await field(label));
    await key("A", ["control"]);
    await type(text);
    await key("Enter");
  };
  const shot = async (name) => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), (await page.capturePage()).toPNG()); };
  const visibleParts = () => js(`[...document.querySelectorAll("#editor .lh-circuit__parts button")].map(b => b.textContent)`);

  // ---- initial state: the question's pins, nothing to submit yet ----
  let state = await last();
  assert.equal(state.status, "unready");
  assert.deepEqual(state.value.circuits.map(c => c.name), ["main"]);
  assert.deepEqual(state.value.circuits[0].components.map(c => c.id), ["A", "B", "Cin", "S", "Cout"]);

  // ---- categories: only the chosen category's components are shown ----
  assert.deepEqual(await js(`[...document.querySelectorAll("#editor .lh-circuit__cat")].map(b => b.textContent)`), ["Wiring", "Gates", "Plexers", "Arithmetic", "Memory", "Input/Output", "Circuits"]);
  assert.deepEqual(await visibleParts(), ["NOT", "Buffer", "AND", "OR", "NAND", "NOR", "XOR", "XNOR", "Odd parity", "Even parity", "Controlled buffer", "Controlled inverter"]);
  await press("Arithmetic");
  assert.deepEqual(await visibleParts(), ["Adder", "Subtractor", "Multiplier", "Divider", "Negator", "Comparator", "Shifter", "Bit adder", "Bit finder"]);
  await press("Wiring");
  assert.ok(!(await visibleParts()).includes("Pin"), "the main circuit's pins come from the question");

  // ---- a 4-bit adder: add, set its width in the properties panel, wire it ----
  await press("Arithmetic");
  await press("Adder");
  assert.equal(await js(`document.querySelector("#editor .lh-circuit__props-title").textContent`), "c1 · Adder");
  await setField("Data bits", "4");
  assert.deepEqual((await main()).components.find(c => c.id === "c1").attrs, { width: 4 });
  await drag(port("A.p"), port("c1.a"));
  await drag(port("c1.b"), port("B.p"));
  await click(port("Cin.p"));
  assert.match(await status(), /click the port to connect/);
  await click(port("c1.cin"));
  await drag(port("c1.sum"), port("S.p"));
  await drag(port("c1.cout"), port("Cout.p"));
  state = await last();
  assert.equal(state.status, "ready");
  assert.equal((await main()).wires.length, 5);

  // ---- toolbar rows: one line each, Delete/Undo/Redo beside the categories ----
  assert.equal(await js(`!!document.querySelector("#editor .lh-circuit__cats-row button[data-test='Undo']")`), true, "Undo sits on the categories row");
  await press("Gates");
  // One line: no button starts below the bottom of another one in its row.
  const rowLines = await js(`[...document.querySelectorAll("#editor .lh-circuit__bar, #editor .lh-circuit__cats-row, #editor .lh-circuit__parts-row")].map(r => { const b = [...r.querySelectorAll("button")].map(x => x.getBoundingClientRect()); return Math.max(...b.map(x => x.top)) < Math.min(...b.map(x => x.bottom)); })`);
  assert.deepEqual(rowLines, [true, true, true], "every toolbar row stays one line");
  assert.equal(await js(`(() => { const s = document.querySelector("#editor .lh-circuit__parts-row .lh-circuit__scroll"); return s.scrollWidth > s.clientWidth; })()`), true, "the Gates parts scroll sideways in a 760px card");
  await press("Arithmetic");

  // ---- the properties bar floats over the canvas: the card keeps its height ----
  const cardHeight = () => js(`Math.round(document.querySelector("#editor .lh-circuit").getBoundingClientRect().height)`);
  const withProps = await cardHeight();
  await click(`[data-comp="c1"] .lh-body`);
  assert.equal(await js(`document.querySelector("#editor .lh-circuit__props").hidden`), false);
  await js("window.__editor.handleKeyDown('Escape')"); await settle();
  assert.equal(await js(`document.querySelector("#editor .lh-circuit__props").hidden`), true);
  assert.equal(await cardHeight(), withProps, "selecting a part does not change the card's height");

  // ---- resize a part with its corner handle; boxes keep a readable minimum ----
  await click(`[data-comp="c1"] .lh-body`);
  const handle = await center(`[data-resize="c1"]`);
  const dragBy = async (from, dx, dy) => {
    mouse("mouseMove", from); await settle(); mouse("mouseDown", from);
    for (let i = 1; i <= 6; i++) { mouse("mouseMove", { x: Math.round(from.x + (dx * i) / 6), y: Math.round(from.y + (dy * i) / 6) }); await wait(8); }
    mouse("mouseUp", { x: from.x + dx, y: from.y + dy }); await settle();
  };
  const zoomNow = await js(`(() => { const r = document.querySelector("#editor svg").getBoundingClientRect(); return r.width / Number(document.querySelector("#editor svg").getAttribute("viewBox").split(" ")[2]); })()`);
  await dragBy(handle, Math.round(60 * zoomNow), Math.round(40 * zoomNow));
  const sized = (await main()).components.find(c => c.id === "c1");
  assert.ok(sized.w === 120 && sized.h === 80, `c1 grew: ${sized.w}×${sized.h}`);
  await dragBy(await center(`[data-resize="c1"]`), -Math.round(90 * zoomNow), -Math.round(60 * zoomNow));
  const shrunk = (await main()).components.find(c => c.id === "c1");
  assert.equal(shrunk.w, undefined, "an adder never shrinks below its natural size");
  await dragBy(await center(`[data-resize="c1"]`), Math.round(40 * zoomNow), 0);
  assert.ok((await main()).components.find(c => c.id === "c1").w > 60);
  await press("Natural size");
  assert.equal((await main()).components.find(c => c.id === "c1").w, undefined);
  await js("window.__editor.handleKeyDown('Escape')"); await settle();

  // ---- the canvas height follows its grip ----
  const viewportHeight = () => js(`Math.round(document.querySelector("#editor .lh-circuit__viewport").getBoundingClientRect().height)`);
  const tall = await viewportHeight();
  await dragBy(await center(".lh-circuit__grip"), 0, 120);
  const grown = await viewportHeight();
  assert.ok(Math.abs(grown - (tall + 120)) <= 2, `dragging the grip makes the canvas taller: ${tall} → ${grown}; at grip: ${await js(`(() => { const r = document.querySelector("#editor .lh-circuit__grip").getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.className; })()`)}`);

  // ---- live simulation: poke bits of the 4-bit inputs ----
  for (const bit of [0, 2]) await click(`[data-comp="A"] [data-poke="bit:${bit}"]`); // A = 5
  for (const bit of [1, 2]) await click(`[data-comp="B"] [data-poke="bit:${bit}"]`); // B = 6
  await click(`[data-comp="Cin"] [data-poke="bit:0"]`); // Cin = 1
  assert.equal(await js(`[...document.querySelectorAll('#editor [data-comp="S"] .lh-bit-text')].map(t => t.textContent).reverse().join("")`), "1100", "5 + 6 + 1 = 12, shown MSB first");
  assert.equal(await js(`document.querySelector('#editor [data-comp="Cout"] .lh-bit-text').textContent`), "0");
  assert.equal(await js(`document.querySelector('#editor [data-wire="0"]').classList.contains("is-bus")`), true, "multi-bit wires are drawn as buses");

  // ---- grade exactly what the editor published, with the built backend ----
  const signal = new AbortController().signal;
  const payload = await js("window.__payload");
  const gradeNow = (answer) => grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input: { type: "check", nodeId: "n", question: "?", payload }, answer, signal });
  let result = await gradeNow((await last()).value);
  assert.equal(result.status, "passed", JSON.stringify(result));
  assert.equal(result.checkedRows, 512);

  // ---- zoom within the card ----
  const viewBox = () => js(`document.querySelector("#editor svg").getAttribute("viewBox")`);
  const zoomText = () => js(`document.querySelector("#editor .lh-circuit__zoom button:nth-child(2)").textContent`);
  const before = await zoomText();
  await press("+");
  assert.notEqual(await zoomText(), before);
  const vb = await viewBox();
  const centerPoint = await center("svg");
  page.sendInputEvent({ type: "mouseWheel", x: centerPoint.x, y: centerPoint.y, deltaX: 0, deltaY: -240, modifiers: ["control"], canScroll: true });
  await settle();
  assert.notEqual(await viewBox(), vb, "Ctrl + wheel zooms");
  // The plain wheel zooms too, and never scrolls the page behind the card.
  await js(`document.body.style.paddingBottom = "3000px"; window.scrollTo(0, 200)`);
  await settle();
  const scrolled = await js("window.scrollY");
  const vb2 = await viewBox();
  const inside = await center("svg");
  for (const deltaY of [-120, 120, 120]) { page.sendInputEvent({ type: "mouseWheel", x: inside.x, y: inside.y, deltaX: 0, deltaY, canScroll: true }); await wait(30); }
  await settle();
  assert.notEqual(await viewBox(), vb2, "the wheel zooms the canvas");
  assert.equal(await js("window.scrollY"), scrolled, "the page did not scroll");
  await js(`window.scrollTo(0, 0); document.body.style.paddingBottom = ""`);
  await settle();
  await press(await zoomText());
  assert.equal(await zoomText(), "100%");
  await press("Fit");

  // ---- a reusable circuit: create, rename, give it pins and gates ----
  await press("+ Circuit");
  assert.deepEqual((await last()).value.circuits.map(c => c.name), ["main", "circuit1"]);
  await tagButtons();
  await click(`button[data-test="circuit1"]`, "#editor", 2);
  await key("A", ["control"]);
  await type("HA");
  await key("Enter");
  assert.deepEqual((await last()).value.circuits.map(c => c.name), ["main", "HA"]);
  await press("Wiring");
  assert.ok((await visibleParts()).includes("Pin"), "other circuits get pins for their ports");
  for (let i = 0; i < 4; i++) await press("Pin");
  for (const [id, lbl, output] of [["c1", "x", false], ["c2", "y", false], ["c3", "sum", true], ["c4", "carry", true]]) {
    await click(`[data-comp="${id}"] [data-poke="bit:0"]`); // click selects the pin (and toggles its bit)
    assert.equal(await js(`document.querySelector("#editor .lh-circuit__props-title").textContent`), `${id} · Pin`);
    await setField("Label", lbl);
    if (output) await click(await field("Output pin"));
    const pin = (await last()).value.circuits.find(c => c.name === "HA").components.find(c => c.id === id);
    assert.deepEqual(pin.attrs, { label: lbl, ...(output ? { output: true } : {}) }, `pin ${id} properties`);
  }
  await press("Gates");
  await press("XOR");
  await press("AND");
  await drag(port("c1.p"), port("c5.in0"));
  await drag(port("c2.p"), port("c5.in1"));
  await drag(port("c1.p"), port("c6.in0"));
  await drag(port("c2.p"), port("c6.in1"));
  await drag(port("c5.out"), port("c3.p"));
  await drag(port("c6.out"), port("c4.p"));
  const ha = (await last()).value.circuits.find(c => c.name === "HA");
  assert.equal(ha.wires.length, 6);
  // Its own live view: x and y were toggled to 1 when they were selected above.
  assert.deepEqual(await js(`["c1", "c2"].map(id => document.querySelector('#editor [data-comp="' + id + '"] .lh-bit-text').textContent)`), ["1", "1"]);
  assert.deepEqual(await js(`["c3", "c4"].map(id => document.querySelector('#editor [data-comp="' + id + '"] .lh-bit-text').textContent)`), ["0", "1"]);
  await press("Truth table");
  assert.deepEqual(await js(`[...document.querySelectorAll("#editor .lh-circuit__table tbody tr")].map(tr => tr.textContent)`), ["0000", "0110", "1010", "1101"]);
  assert.equal(await js(`document.querySelector("#editor .lh-circuit__table tr.is-current").textContent`), "1101");
  // Dragging a pin by its bit moves it instead of toggling.
  const moveFrom = (await last()).value.circuits.find(c => c.name === "HA").components.find(c => c.id === "c1");
  const at = await center(`[data-comp="c1"] [data-poke="bit:0"]`);
  mouse("mouseMove", at); await settle(); mouse("mouseDown", at);
  for (let i = 1; i <= 4; i++) { mouse("mouseMove", { x: at.x - 10 * i, y: at.y + 10 * i }); await wait(8); }
  mouse("mouseUp", { x: at.x - 40, y: at.y + 40 }); await settle();
  const moved = (await last()).value.circuits.find(c => c.name === "HA").components.find(c => c.id === "c1");
  assert.ok(moved.x < moveFrom.x && moved.y > moveFrom.y, "pin moved");
  assert.equal(await js(`document.querySelector('#editor [data-comp="c1"] .lh-bit-text').textContent`), "1", "dragging does not toggle");
  await shot("2-subcircuit");

  // ---- place it as a block in main ----
  await press("main ★");
  await press("Circuits");
  assert.deepEqual(await visibleParts(), ["HA"]);
  await press("HA", "#editor .lh-circuit__parts");
  const block = (await main()).components.find(c => c.type === "SUB");
  assert.deepEqual(block.attrs, { circuit: "HA" });
  for (const p of ["c1", "c2", "c3", "c4"]) await center(port(`${block.id}.${p}`));
  // Block ports follow the inner pins' top-to-bottom order, inputs left and outputs right (like Logisim).
  assert.deepEqual((await js(`[...document.querySelectorAll('#editor [data-comp="${block.id}"] .lh-port-text')].map(t => t.textContent)`)).sort(), ["carry", "sum", "x", "y"]);
  // A circuit can't place a block of itself.
  await press("HA");
  await press("Circuits");
  assert.deepEqual(await visibleParts(), [], "HA cannot place itself");
  await press("main ★");

  // ---- delete, undo, redo ----
  const count = (await main()).components.length;
  await click(`[data-comp="${block.id}"] .lh-sub`);
  await key("Delete");
  assert.equal((await main()).components.length, count - 1);
  await key("Z", ["control"]);
  assert.equal((await main()).components.length, count);
  await key("Z", ["control", "shift"]);
  assert.equal((await main()).components.length, count - 1);
  await key("Z", ["control"]);
  assert.equal((await main()).components.length, count);

  // ---- clocked parts: the Tick control appears with a Clock ----
  await tagButtons();
  assert.equal(await js(`document.querySelector('#editor button[data-test^="Tick"]').hidden`), true);
  await press("Wiring");
  await press("Clock");
  await tagButtons();
  assert.equal(await js(`document.querySelector('#editor button[data-test^="Tick"]').hidden`), false);
  await press("Tick (clock 0)");
  await tagButtons();
  assert.ok(await js(`!!document.querySelector('#editor button[data-test="Tick (clock 1)"]')`));
  await press("Delete", "#editor .lh-circuit__cats-row");

  // ---- a NOT gate is small (30 × 20) and resizable ----
  await press("Gates");
  await press("NOT");
  const notId = await js(`document.querySelector("#editor .lh-circuit__props-title").textContent.split(" ")[0]`);
  const notBody = () => js(`(() => { const svg = document.querySelector("#editor svg"); const r = document.querySelector('#editor [data-comp="${notId}"] .lh-body').getBoundingClientRect(); const k = svg.getBoundingClientRect().width / Number(svg.getAttribute("viewBox").split(" ")[2]); return [Math.round(r.width / k), Math.round(r.height / k)]; })()`);
  assert.deepEqual(await notBody(), [21, 20], "a NOT gate is 30 × 20: a 21-wide triangle and its bubble");
  const k = await js(`(() => { const svg = document.querySelector("#editor svg"); return svg.getBoundingClientRect().width / Number(svg.getAttribute("viewBox").split(" ")[2]); })()`);
  await dragBy(await center(`[data-resize="${notId}"]`), Math.round(30 * k), Math.round(20 * k));
  const grownNot = (await main()).components.find(c => c.id === notId);
  assert.deepEqual([grownNot.w, grownNot.h], [60, 40], "the NOT gate can be resized");
  await shot("5-not-gate");

  // ---- zoomed out, a part follows the pointer past the top and left edges ----
  await press("Fit");
  for (let i = 0; i < 4; i++) await press("−");
  const notTop = () => js(`(() => { const r = document.querySelector('#editor [data-comp="${notId}"] .lh-body').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; })()`);
  const svgTop = await js(`Math.round(document.querySelector("#editor svg").getBoundingClientRect().top)`);
  const others = () => js(`[...document.querySelectorAll('#editor [data-comp]')].filter(n => n.getAttribute("data-comp") !== "${notId}").map(n => { const r = n.getBoundingClientRect(); return n.getAttribute("data-comp") + "@" + Math.round(r.x) + "," + Math.round(r.y); })`);
  const othersBefore = await others();
  const startTop = await notTop();
  const target = { x: Math.max(40, startTop.x - 200), y: svgTop + 15 };
  await dragBy(await center(`[data-comp="${notId}"] .lh-body`), target.x - startTop.x, target.y - startTop.y);
  const endTop = await notTop();
  assert.deepEqual(await others(), othersBefore, "the rest of the circuit stays where it is on screen");
  // The host sends the saved (shifted) answer back: still nothing moves.
  const notAfterDrag = await notTop();
  await js(`window.__editor.update({ answer: JSON.parse(JSON.stringify(window.__published.at(-1))), active: true })`);
  await settle();
  assert.deepEqual(await others(), othersBefore, "echoing the saved answer moves nothing");
  assert.deepEqual(await notTop(), notAfterDrag);
  assert.ok(Math.abs(endTop.y - target.y) <= 8 && Math.abs(endTop.x - target.x) <= 8, `the gate went where it was dragged: ${JSON.stringify({ startTop, target, endTop })}`);
  const placed = (await main()).components;
  assert.ok(placed.every(c => c.x >= 0 && c.y >= 10), "saved positions stay in range (the saved copy is moved as one block)");
  await press("Fit");
  await press("Delete", "#editor .lh-circuit__cats-row");

  // ---- host keys: Escape drops the selection, then passes ----
  await click(`[data-comp="c1"] .lh-body`);
  assert.equal(await js("window.__editor.handleKeyDown('Escape')"), "handled");
  assert.equal(await js("window.__editor.handleKeyDown('Escape')"), "pass");
  assert.equal(await js("window.__editor.handleKeyDown('Enter')"), "pass");
  await shot("1-editor");

  // ---- the final answer still passes; the netlist shows the block ----
  state = await last();
  result = await gradeNow(state.value);
  assert.equal(result.status, "passed", JSON.stringify(result.problems));
  assert.match(result.netlist, /c2 = HA\(y=unconnected, x=unconnected\)/);
  assert.match(result.netlist, /circuit HA \(in y, x · out carry, sum\)/);
  assert.ok(result.warnings.some(w => /main: not connected/.test(w)));

  // ---- answered view: read-only, circuit tabs, badge, disclosures ----
  await js(`window.__mountAnswered(${JSON.stringify(state.value)}, { result: ${JSON.stringify(result)} })`);
  await settle();
  assert.equal(await js("document.querySelector('#answered-header .mock-badge').textContent"), "Tests passed · 512/512 rows");
  assert.equal(await js("document.querySelector('#answered .lh-circuit__palette').hidden"), true);
  assert.deepEqual(await js(`[...document.querySelectorAll("#answered .lh-circuit__tab")].map(b => b.textContent)`), ["main ★", "HA"]);
  await press("HA", "#answered");
  assert.equal(await js(`document.querySelector("#answered .lh-circuit__tab.is-active").textContent`), "HA");
  const wrong = structuredClone(state.value);
  wrong.circuits[0].wires = wrong.circuits[0].wires.filter(w => w.a !== "c1.cout" && w.b !== "c1.cout");
  const failed = await gradeNow(wrong);
  await js(`window.__mountAnswered(${JSON.stringify(wrong)}, { result: ${JSON.stringify(failed)} })`);
  await settle();
  assert.match(await js("document.querySelector('#answered-header .mock-badge').textContent"), /^Tests failed · \d+\/512 rows$/);
  assert.equal(await js("document.querySelectorAll('#answered-header .mock-badge').length"), 1, "remount replaces the badge");
  await press("Check details", "#answered-footer");
  await press("Model solution", "#answered-footer");
  assert.equal(await js("document.querySelectorAll('#answered-footer .lh-circuit-result__rows tbody tr').length"), 8);
  await shot("3-answered-failed");

  // ---- 0.1.0 history renders through the v1 path ----
  const v1Answer = { gates: [{ id: "g1", type: "XOR", inputs: 3, x: 160, y: 60 }], wires: [{ from: "in:A", to: "g1", pin: 0 }, { from: "in:B", to: "g1", pin: 1 }, { from: "in:Cin", to: "g1", pin: 2 }, { from: "g1", to: "out:S", pin: 0 }] };
  await js(`window.__mountV1(${JSON.stringify(v1Answer)}, undefined)`);
  await settle();
  for (const pin of ["A", "B", "Cin"]) await click(`[data-comp="${pin}"] [data-poke="bit:0"]`, "#answered");
  assert.equal(await js(`document.querySelector('#answered [data-comp="S"] .lh-bit-text').textContent`), "1", "0.1.0 XOR with 3 inputs keeps odd parity");
  await shot("4-v1-history");

  // ---- settings: versions from GitHub (through a mock backend call) ----
  await js("window.__mountSettings()");
  for (let i = 0; i < 40 && !(await js(`!!document.querySelector("#settings .lh-circuit-settings__release")`)); i++) await wait(25);
  assert.deepEqual(await js(`[...document.querySelectorAll("#settings .lh-circuit-settings__version")].map(e => e.textContent)`), ["v0.4.0", "v0.3.0"]);
  assert.match(await js(`document.querySelector("#settings .lh-circuit-settings__summary").textContent`), /Installed: v0\.3\.0.*v0\.4\.0 is available/);
  await press("Update to v0.4.0", "#settings");
  for (let i = 0; i < 40 && !(await js(`/Restart LearnHarness/.test(document.querySelector("#settings").textContent)`)); i++) await wait(25);
  assert.deepEqual(await js("window.__installs"), ["0.4.0"]);
  assert.deepEqual(await js(`[...document.querySelectorAll("#settings .lh-circuit-settings__button")].map(b => b.textContent)`), ["Check for updates"], "nothing else installs before the restart");
  assert.equal(await js(`document.querySelectorAll("#settings .lh-circuit-settings__notes .mock-markdown").length`), 2, "release notes go through the app's Markdown widget");
  assert.equal(await js(`(() => { const a = document.querySelector("#settings .lh-circuit-settings__summary").getBoundingClientRect(), b = document.querySelector("#settings .lh-circuit-settings__actions").getBoundingClientRect(); return b.top < a.bottom && a.top < b.bottom && b.left > a.right; })()`), true, "the version buttons sit on the right of the status line");
  await js(`window.scrollTo(0, 0); document.querySelectorAll(".slot").forEach(s => { if (!s.contains(document.getElementById("settings"))) s.style.display = "none"; })`); await settle();
  await shot("settings");
  await js(`document.querySelectorAll(".slot").forEach(s => s.style.display = "")`);
  await js("window.__mountSettings({ current: '0.4.0' })");
  for (let i = 0; i < 40 && !(await js(`!!document.querySelector("#settings .lh-circuit-settings__release")`)); i++) await wait(25);
  await press("Downgrade", "#settings");
  assert.match(await js(`document.querySelector("#settings").textContent`), /Go back to this older version\?/, "a downgrade asks first");

  const leftovers = await js("window.__teardown(), [...document.querySelectorAll('.lh-circuit, .mock-badge, .lh-circuit-disclosure, .lh-circuit-prompt, .lh-circuit-result, .lh-circuit-settings')].map(n => (n.parentElement?.id ?? '') + '>' + n.className)");
  assert.deepEqual(leftovers, [], "cleanup must remove every plugin node");
  assert.deepEqual(errors, []);
  console.log(`browser: all checks passed${shots ? `; screenshots in ${shots}` : ""}`);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
