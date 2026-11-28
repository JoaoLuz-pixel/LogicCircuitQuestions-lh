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
});

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const win = new BrowserWindow({ width: 800, height: 1400, show: false, webPreferences: { offscreen: true } });
  const page = win.webContents;
  const errors = [];
  page.on("console-message", (event) => { if (event.level === "error") errors.push(event.message); });
  await win.loadURL(`http://127.0.0.1:${server.address().port}/tests/browser/harness.html`);
  const js = (code) => page.executeJavaScript(code);
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  for (let i = 0; i < 100 && !(await js("window.__ready === true")); i++) await wait(50);
  assert.equal(await js("window.__ready === true"), true, "harness did not start");
  await js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");

  const center = async (selector, within = "#editor") => {
    const box = await js(`(() => { const el = document.querySelector(${JSON.stringify(`${within} ${selector}`)}); if (!el) return null; const r = (el.querySelector("circle:last-child") ?? el).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    assert.ok(box, `missing element ${selector}`);
    return box;
  };
  const mouse = (type, { x, y }) => page.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
  // Let the offscreen page process input and paint before the next step reads it.
  const settle = () => js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  const click = async (selector, within) => {
    const p = await center(selector, within);
    mouse("mouseMove", p);
    await settle();
    mouse("mouseDown", p);
    mouse("mouseUp", p);
    await settle();
  };
  const drag = async (from, to) => {
    const a = await center(from), b = await center(to);
    mouse("mouseMove", a);
    await settle();
    mouse("mouseDown", a);
    for (let i = 1; i <= 5; i++) { mouse("mouseMove", { x: Math.round(a.x + ((b.x - a.x) * i) / 5), y: Math.round(a.y + ((b.y - a.y) * i) / 5) }); await wait(10); }
    mouse("mouseUp", b);
    await settle();
  };
  const button = (label) => `.lh-circuit__button[title^="${label}"]`;
  const src = (id) => `[data-port="source"][data-node="${id}"]`;
  const sink = (id, pin = 0) => `[data-port="sink"][data-node="${id}"][data-pin="${pin}"]`;
  const last = () => js("window.__published.at(-1)");
  const shot = async (name) => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${name}.png`), (await page.capturePage()).toPNG()); };

  // Initial publication: an empty circuit is unready, not empty.
  assert.deepEqual(await last(), { status: "unready", value: { gates: [], wires: [] } });

  for (const type of ["XOR", "XOR", "AND", "AND", "OR"]) await click(button(`Add a ${type} gate`));
  assert.deepEqual((await last()).value.gates.map(g => `${g.id}:${g.type}`), ["g1:XOR", "g2:XOR", "g3:AND", "g4:AND", "g5:OR"]);

  // Move g5 to the right by dragging its body.
  const g5 = await center('[data-gate="g5"] .lh-circuit__body');
  mouse("mouseDown", g5);
  for (let i = 1; i <= 5; i++) { mouse("mouseMove", { x: g5.x + i * 25, y: g5.y - i * 20 }); await wait(10); }
  mouse("mouseUp", { x: g5.x + 125, y: g5.y - 100 });
  await wait(30);
  const moved = (await last()).value.gates.find(g => g.id === "g5");
  assert.ok(moved.x > 160 && moved.y < 270, `g5 should have moved: ${JSON.stringify(moved)}`);

  // Drag-to-wire (both directions) …
  await drag(src("in:A"), sink("g1", 0));
  await drag(sink("g1", 1), src("in:B"));
  await drag(src("g1"), sink("g2", 0));
  await drag(src("in:Cin"), sink("g2", 1));
  await drag(src("in:A"), sink("g3", 0));
  await drag(src("in:B"), sink("g3", 1));
  await drag(src("g1"), sink("g4", 0));
  // … and click-then-click wiring.
  await click(src("in:Cin"));
  assert.match(await js("document.querySelector('#editor .lh-circuit__status').textContent"), /click an input pin/);
  await click(sink("g4", 1));
  await drag(src("g3"), sink("g5", 0));
  await drag(src("g4"), sink("g5", 1));
  await drag(src("g2"), sink("out:S"));
  await drag(src("g5"), sink("out:Cout"));
  let state = await last();
  assert.equal(state.status, "ready");
  assert.equal(state.value.wires.length, 12);

  // Rewiring an already-driven pin replaces its wire instead of adding a second one.
  await drag(src("in:B"), sink("g4", 1));
  assert.equal((await last()).value.wires.filter(w => w.to === "g4" && w.pin === 1)[0].from, "in:B");
  // Undo restores it; Delete removes a selected wire; Ctrl+Z restores again.
  await click(button("Undo"));
  assert.equal((await last()).value.wires.find(w => w.to === "g4" && w.pin === 1).from, "in:Cin");
  const wireCount = (await last()).value.wires.length;
  await click('[data-wire="11"] path:last-child');
  page.sendInputEvent({ type: "keyDown", keyCode: "Delete" });
  page.sendInputEvent({ type: "keyUp", keyCode: "Delete" });
  await wait(30);
  assert.equal((await last()).value.wires.length, wireCount - 1);
  page.sendInputEvent({ type: "keyDown", keyCode: "Z", modifiers: ["control"] });
  page.sendInputEvent({ type: "keyUp", keyCode: "Z", modifiers: ["control"] });
  await wait(30);
  assert.equal((await last()).value.wires.length, wireCount);

  // Escape through the host key hook drops a selection first, then passes.
  await click('[data-gate="g1"] .lh-circuit__body');
  assert.equal(await js("window.__editor.handleKeyDown('Escape')"), "handled");
  assert.equal(await js("window.__editor.handleKeyDown('Escape')"), "pass");
  assert.equal(await js("window.__editor.handleKeyDown('Enter')"), "pass");

  // Live simulation: A=1, B=1, Cin=0 → S=0, Cout=1.
  const before = (await js("window.__published.length"));
  await click('[data-toggle="A"]');
  await click('[data-toggle="B"]');
  assert.equal(await js("window.__published.length"), before, "toggling inputs must not change the answer");
  const outs = await js("[...document.querySelectorAll('#editor .lh-circuit__pin.is-output text')].map(t => t.textContent)");
  assert.deepEqual(outs, ["S 0", "Cout 1"]);
  await click(button("Show the live truth table"));
  const table = await js("[...document.querySelectorAll('#editor .lh-circuit__table tbody tr')].map(tr => tr.textContent)");
  assert.deepEqual(table, ["00000", "00110", "01010", "01101", "10010", "10101", "11001", "11111"]);
  assert.equal(await js("document.querySelector('#editor tr.is-current').textContent"), "11001");
  await shot("1-editor");

  // Grade exactly what the editor published, with the built backend.
  state = await last();
  const signal = new AbortController().signal;
  const payload = await js("window.__editor && JSON.parse(JSON.stringify((() => ({ inputs: ['A','B','Cin'], outputs: ['S','Cout'], tests: { expect: [{ output: 'S', expression: 'A xor B xor Cin' }, { output: 'Cout', expression: '(A and B) or (Cin and (A xor B))' }] }, modelSolution: 'x' }))()))");
  const result = await grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: { type: "check", nodeId: "n", question: "?", payload }, answer: state.value, signal });
  assert.equal(result.status, "passed", JSON.stringify(result));
  assert.equal(result.checkedRows, 8);

  // Answered view: read-only canvas, header badge, closed disclosures.
  await js(`window.__mountAnswered(${JSON.stringify(state.value)}, { result: ${JSON.stringify(result)} })`);
  await wait(50);
  assert.equal(await js("document.querySelector('#answered-header .mock-badge').textContent"), "Tests passed · 8/8 rows");
  assert.equal(await js("[...document.querySelectorAll('#answered .lh-circuit__button.is-gate')].filter(b => b.offsetParent !== null).length"), 0, 'no visible editing tools in the answered view');
  assert.equal(await js("document.querySelector('#answered .lh-circuit__canvas').classList.contains('is-editable')"), false);
  assert.deepEqual(await js("[...document.querySelectorAll('#answered-footer .lh-circuit-disclosure > button')].map(b => b.textContent)"), ["Check details", "Model solution"]);
  await click('[data-toggle="Cin"]', "#answered");
  assert.deepEqual(await js("[...document.querySelectorAll('#answered .lh-circuit__pin.is-output text')].map(t => t.textContent)"), ["S 1", "Cout 0"]);

  // A failing answer: wire Cout to g3 only.
  const wrong = { ...state.value, wires: state.value.wires.map(w => w.to === "out:Cout" ? { ...w, from: "g3" } : w) };
  const failed = await grade({ chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input: { type: "check", nodeId: "n", question: "?", payload }, answer: wrong, signal });
  await js(`window.__mountAnswered(${JSON.stringify(wrong)}, { result: ${JSON.stringify(failed)} })`);
  await wait(50);
  assert.equal(await js("document.querySelector('#answered-header .mock-badge').textContent"), "Tests failed · 6/8 rows");
  assert.equal(await js("document.querySelectorAll('#answered-header .mock-badge').length"), 1, "remount must replace, not stack, the badge");
  await click(".lh-circuit-check-details > button", "#answered-footer");
  await click(".lh-circuit-model-solution > button", "#answered-footer");
  assert.equal(await js("document.querySelectorAll('#answered-footer .lh-circuit-result__rows tbody tr').length"), 2);
  await shot("2-answered-failed");

  const leftovers = await js("window.__teardown(), [...document.querySelectorAll('.lh-circuit, .mock-badge, .lh-circuit-disclosure, .lh-circuit-prompt, .lh-circuit-result')].map(n => (n.parentElement?.id ?? '') + '>' + n.className)");
  assert.deepEqual(leftovers, [], 'cleanup must remove every plugin node');
  assert.deepEqual(errors, []);
  console.log(`browser: all checks passed${shots ? `; screenshots in ${shots}` : ""}`);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
