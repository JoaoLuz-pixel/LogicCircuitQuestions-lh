<p align="center">
  <img src="https://raw.githubusercontent.com/JoaoLuz-pixel/LogicCircuitQuestions-lh/main/docs/logo.png" alt="Logic circuit questions logo: an AND gate whose inputs and output light up green" width="160">
</p>

<p align="center">
  <a href="#components">Components</a> ·
  <a href="#editor">Editor</a> ·
  <a href="#question-and-test-contract-contract-version-2">Question contract</a> ·
  <a href="#compatibility">Compatibility</a> ·
  <a href="#install">Install</a> ·
  <a href="#updating-and-going-back-to-an-older-version">Updating</a> ·
  <a href="#development">Development</a> ·
  <a href="#license">License</a>
</p>

# Logic circuit questions

A LearnHarness plugin for **teaching questions and practice problems about digital circuits**,
with a Logisim-style editor. The learner builds a *project* of circuits on a zoomable canvas
from Logisim's component library. Any of their own circuits can be reused as a block inside
another. They can toggle inputs, press buttons, tick the clock and watch every wire live.
On submission the design is simulated and checked against the teacher's tests. It works like
the [Coding questions](https://github.com/amosblomqvist/learnharness/tree/main/plugins/coding-questions)
plugin does for code.

![The circuit editor: a 4-bit ripple-carry adder built from four full-adder blocks, with A = 5, B = 6 and Cin = 1 lighting up the wires](https://raw.githubusercontent.com/JoaoLuz-pixel/LogicCircuitQuestions-lh/main/docs/editor.png)

- **Teaching:** the teacher gets a `circuit_question` tool (type `circuit`, label *Circuit question*).
- **Practice:** practice agents get a `circuit_problem` tool (type `circuit`, label *Circuit problem*).
  It allows repeated submissions, and only the native `conclude` tool closes the problem.
- **Checking is a pure in-process simulation.** Nothing is executed on your machine: no
  files, processes, runtimes or network. The only network and file access is the *Version*
  settings page, when you open it or choose a release there (see below).

## Components

Grouped like Logisim's explorer. The editor shows one category at a time, with tabs to
switch between them:

| Category | Components |
| --- | --- |
| Wiring | Pin (in your own circuits), Splitter, Probe, Tunnel, Pull resistor, Clock, Constant, Power, Ground, Bit extender, Text |
| Gates | NOT, Buffer, AND, OR, NAND, NOR, XOR, XNOR, Odd parity, Even parity, Controlled buffer, Controlled inverter |
| Plexers | Multiplexer, Demultiplexer, Decoder, Priority encoder, Bit selector |
| Arithmetic | Adder, Subtractor, Multiplier, Divider, Negator, Comparator, Shifter, Bit adder, Bit finder |
| Memory | D, T, J-K and S-R flip-flops, Register, Counter, Shift register, Random generator, RAM, ROM |
| Input/Output | Button, DIP switch, LED, RGB LED, 7-segment display, Hex digit display |
| Circuits | The project's other circuits, placed as blocks |

The simulation follows Logisim's behaviour:
- **Values.** Signals have four values: 0, 1, floating and error. Buses are up to 32 bits.
- **Gates.** Gates take 1–32 data bits and 2–16 inputs, and unconnected gate inputs are
  ignored. Multi-input XOR means "exactly one input is 1"; choose *Odd number of 1s* for parity.
- **Wiring.** Splitters and same-label tunnels join wires. Pull resistors resolve floating
  wires. Conflicting drivers give an error.
- **Memory.** Flip-flops have asynchronous set/reset and rising, falling, high or low triggers.
- **Timing.** Propagation runs in delay waves. That lets latches built from gates work, keeps
  a shared clock from racing a shift register, and recognises a loop that never settles as
  oscillation.

Not included from Logisim: transistors and transmission gates (switch-level CMOS),
keyboard, joystick, TTY, LED matrix, PLA, and the evolution-only libraries (floating point,
TTL chips, HDL, SoC). Components always face east.

## Editor

- **Circuits:** tabs across the top. `+ Circuit` creates a circuit; double-click its tab to
  rename it. Its **Pins** (Wiring) become the ports of its block, inputs on the left and outputs
  on the right, ordered top to bottom. Place it from the *Circuits* category. A circuit can't
  contain itself, directly or indirectly. The main circuit's pins are the question's and are fixed.
- **Building:** pick a category and click a component to add it. Drag a part to move it, or
  use the arrow keys. To wire, drag from one port to another, or click one port and then the
  other. Wiring an input that already has a wire replaces it.
- **Properties:** a bar floating over the bottom of the canvas edits the selected part's
  attributes: data bits, inputs, select bits, trigger, label, splitter ends, ROM contents, and so
  on. It never changes the height of the answer card.
- **Resizing:** a selected gate, plexer, arithmetic or memory box, or circuit block shows a
  handle on its bottom-right corner; drag it to resize the part, and its ports spread out along
  the new edges. Boxes with labelled ports and blocks never get smaller than their natural size,
  so every label stays readable; AND/OR/NAND/NOR/XOR/XNOR gates can also shrink a little.
  **Natural size** in the properties bar undoes it.
- **Canvas height:** drag the thin grip on the canvas's bottom edge (or focus it and use ↑/↓).
- **Toolbars:** circuits and zoom on the first row; categories plus **Delete / Undo / Redo** on
  the second; the category's components on the third. A row that doesn't fit scrolls sideways
  instead of wrapping.
- **Deleting and undo:** **Delete** removes the selection. **Undo/Redo** buttons work, as do
  Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z.
- **Zoom:** the mouse wheel (or pinch) over the canvas zooms around the pointer and never scrolls
  the page. Also `−` / `100%` / `+` / `Fit`, and `+`, `−`, `0` on the canvas. Drag the
  background to pan.
- **Simulating:** click an input pin's bits to toggle them, hold a Button, flip DIP switches.
  **Tick** / **Run** drive the clock, and **Reset** clears memory. Wires are green for 1, dark
  green for 0, blue when floating and red on error. Buses are thick, and a width mismatch shows
  as orange dashes. Hover a wire or port for its value. **Truth table** shows the live table of
  the circuit being viewed, for up to 6 input bits.
- **Keys:** Escape leaves a property field, then drops a pending wire or the selection, then
  moves to *Your thinking*. Enter in a property field commits it, and otherwise submits as
  usual through the host.

The answered and submitted views are read-only, but you can still switch circuits, zoom
and poke.

## Question and test contract (contract version 2)

Teacher (`circuit_question`) payload; the host adds `question`, `type` and `nodeId`:

```jsonc
{
  "inputs": ["A[4]", "B[4]", "Cin"],      // name[width]; first = most significant in the truth table
  "outputs": ["S[4]", "Cout"],
  "clock": "CLK",                         // optional: a 1-bit input that is the clock
  "allowedComponents": ["Gates", "MUX"],  // optional: types and/or categories
  "maxGates": 40,                         // optional, counted inside every block instance
  "starterProject": { "main": "main", "circuits": [ … ] },  // optional: a design to fix, or blocks to reuse
  "tests": {
    "expect": [                           // every input combination, each row from reset
      { "output": "S",    "value": "A + B + Cin" },          // integer expression, truncated to the width
      { "output": "Cout", "value": "(A + B + Cin) >> 4" }
      // 1-bit outputs over 1-bit inputs may use Boolean algebra instead: { "expression": "A xor B" }
    ],
    "dontCare": "…", "dontCareValue": "…",                  // optional rows to skip
    "vectors": {                          // ordered rows, memory kept: for sequential circuits
      "columns": ["CLK", "EN", "Q"],
      "rows": ["0 1 0", "1 1 1", "0 1 1", "1 1 2"]          // decimal, 0x.., 0b.., x = keep / don't check
    }
  },
  "modelSolution": "Markdown, shown only after submission"
}
```

- **Expressions.** *Boolean* expressions use `not ! ~ ' and & * nand xor ^ xnor or | + nor`.
  *Integer* expressions use C operators, plus `signed(x, bits)`, `popcount`, `min`, `max` and `bit(x, i)`.
- **Coverage.** Every output must be checked by `expect` or by a vector column.
- **Sampling.** Inputs totalling more than 12 bits are checked on 2048 deterministic samples
  (all-zero, all-one and pseudo-random) instead of every combination.
- **Clocks in tests.** During tests, Clock components follow the `clock` input.
- **Always allowed.** Pins, probes, tunnels, splitters, text, displays and blocks are allowed
  whatever `allowedComponents` says.
- **Sizes.** A resized component carries `w` and `h` (whole numbers, 10–800). Both are optional;
  a size below the part's readable minimum is drawn at the minimum.

Practice (`circuit_problem`) takes the same payload without `modelSolution`. There it is the
host's common field, revealed by `conclude`.

**The answer** is a project. In the main circuit, each payload pin is a `PIN` component whose
id is the pin name. Wires join ports written `<componentId>.<port>`:

```json
{ "main": "main", "circuits": [
  { "name": "main",
    "components": [{ "id": "A", "type": "PIN", "x": 20, "y": 30, "attrs": { "width": 4 } },
                   { "id": "c1", "type": "ADDER", "x": 300, "y": 60, "attrs": { "width": 4 } }],
    "wires": [{ "a": "A.p", "b": "c1.a" }] },
  { "name": "FA", "components": [ … ], "wires": [ … ] } ] }
```

**The check result** is saved with the answer and given to the model:

```ts
{
  status: "passed" | "failed" | "error";
  checkedRows: number; failedRows: number;
  failures: { row?; inputs; expected; actual }[]; // first 8; values are numbers, or bit strings with x / E
  problems: string[];   // width mismatches, oscillation, components not allowed, too many gates
  warnings: string[];   // unconnected inputs/outputs per circuit, unused circuits
  gateCount: number; componentCount: number;
  netlist: string;      // per circuit, e.g. "u1 = FA(A=sA[1], B=sB[1], Cin=u0.Cout)"
  mode: string;         // "every input combination", "2048 sampled …", "+ 10 ordered test vectors"
  message?: string;
}
```

- **passed:** every checked row matches and the constraints hold.
- **failed:** some rows differ, or a constraint is broken.
- **error:** the design can't be simulated (unreadable project, width mismatch, or oscillation).

These are observations for the teacher, not a grade.

The answered card shows: the saved question → the circuits (read-only, still zoomable and
pokeable) → Your thinking → *Check details* (failing rows, problems, warnings, netlist) →
*Model solution*. The badge (`Tests passed · 512/512 rows`) goes in the host heading.

### Upgrading from 0.1.0

Contract version 2 replaces 0.1.0's single gates-only circuit. History stays readable: saved
0.1.0 questions, answers and their check results still render, through a converter. One caveat:
a 0.1.0 question that was **still open** when you upgrade becomes unavailable, and the host
offers to dismiss it, because its answer format differs. Answer or dismiss open circuit
questions before upgrading.

## Compatibility

| LearnHarness | Status |
| --- | --- |
| 0.6.0 and newer (original project and the JoaoLuz-pixel fork) | Supported |
| older than 0.6.0 | Not possible: these apps have no question/problem plugin API. The app refuses the package with "Requires LearnHarness 0.6.0 or newer". |

The plugin uses only API that shipped in LearnHarness **0.6.0**. The committed type-only
SDK in [`.sdk/`](.sdk/) is generated from that tag, so `npm run typecheck` fails if newer API
is used by mistake. `npm run typecheck:host -- <checkout>` also checks against any newer
checkout.

## Install

The plugin ID is **`logic-circuits`**, and the folder name must match it.

**From a release zip** (apps with *Install plugin from file…*, such as the fork ≥ 0.7.1):
Settings → Community plugins → *Install plugin from file…* → choose
`logic-circuits-<version>.zip`, then enable it.

**Any version ≥ 0.6.0:** extract the zip so that
`<plugins-directory>/logic-circuits/dist/manifest.json` exists. Find the plugins directory in
Settings → Community plugins. Then click Refresh and enable the plugin. To build from source
in place:

```sh
git clone https://github.com/JoaoLuz-pixel/LogicCircuitQuestions-lh "<plugins-directory>/logic-circuits"
cd "<plugins-directory>/logic-circuits"
npm ci
npm run build
```

Restart LearnHarness after updating code that is already loaded. Updates replace only `dist/`.

## Updating and going back to an older version

Settings → Community plugins → **Logic circuit questions** shows the plugin's own *Version*
page, on every app version from 0.6.0 on:

- the installed version, and whether a newer release is out (checked when the page opens;
  **Check for updates** asks again);
- **Update to vX** for the newest release;
- every release from **0.3.0** on, with its notes, each with **Update** or **Downgrade**
  (a downgrade asks first).

Releases come from this repository's published GitHub releases; drafts are never offered.
Releases before 0.3.0 are not listed: they have no version page, so after going back to one you
could not return from inside the app.

Installing downloads the release's `logic-circuits-<version>.zip` from github.com and checks it:
the right plugin and version, safe file names, all four files present, and the minimum app
version when the app's version can be read. It then swaps the `dist/` folder, keeping `data/`.
If anything fails, the installed version stays as it was. **Restart LearnHarness** to load the
new version. Development installs (a source checkout or a linked `dist/`) can't switch from
here: use git and `npm run build`. The fork's own *Update* button keeps working too, and only
ever goes forward.

## Development

```sh
npm ci
npm run typecheck                 # against the committed v0.6.0 SDK (oldest supported API)
npm run typecheck:host -- ../learnharness   # against any newer checkout
npm test                          # simulator, components, expressions, grading, contract, backend hooks
npm run build                     # → dist/
npm run test:browser              # built plugin in Electron with real mouse/keyboard input
npm run package                   # → release/logic-circuits-<version>.zip
npm run install:local -- "<plugins-directory>"
```

`test:browser` uses `$ELECTRON` or the Electron in a sibling `../learnharness` checkout. It
drives a mock host page through the editor, using real mouse and keyboard input:
- categories, a 4-bit adder with its width set in the properties panel, and wiring;
- one-line toolbar rows that scroll sideways, the properties bar that doesn't grow the card,
  resizing a part with its handle and its readable minimum, and the canvas grip;
- poking bus bits, zoom, the wheel zooming without scrolling the page, and Fit;
- creating and renaming a circuit, giving it pins and gates, its truth table, dragging a pin,
  placing it as a block, and the loop guard;
- delete, undo and redo, the clock Tick, and host Escape/Enter;
- grading with the built backend, the answered and failed views, and 0.1.0 history;
- the Version settings page (with a mock backend: the real download and swap are covered by
  `tests/update.test.ts` against a fake GitHub and a temporary plugin folder);
- cleanup.

Pass a directory to save screenshots. It does not exercise the real host's submission flow.
For that, install the plugin in an app profile you can throw away.

### Source map

- [`src/model/catalog.ts`](src/model/catalog.ts): every component (attributes, port layout, behaviour).
- [`src/model/project.ts`](src/model/project.ts): projects, validation, block ports, 0.1.0 conversion.
- [`src/sim/engine.ts`](src/sim/engine.ts) and [`src/sim/value.ts`](src/sim/value.ts): flattening
  into nets, wave propagation, 4-valued bits.
- [`src/contract.ts`](src/contract.ts), [`src/grader.ts`](src/grader.ts),
  [`src/netlist.ts`](src/netlist.ts), [`src/expression.ts`](src/expression.ts) and
  [`src/valueexpr.ts`](src/valueexpr.ts): tool schemas, payload validation, the check and the netlist.
- [`src/ui/canvas.ts`](src/ui/canvas.ts) and [`src/ui/draw.ts`](src/ui/draw.ts): the editor and
  the component drawings. [`src/editor.ts`](src/editor.ts) and [`src/main.ts`](src/main.ts)
  adapt them to the host.
- [`src/update/`](src/update/) and [`src/ui/settings.ts`](src/ui/settings.ts): the Version
  settings page and the release switcher (GitHub releases, zip reader, `dist/` swap).
- [`src/result-view.ts`](src/result-view.ts), [`src/solution-view.ts`](src/solution-view.ts),
  [`src/question-view.ts`](src/question-view.ts) and [`src/disclosure.ts`](src/disclosure.ts):
  the answered/submitted presentation.

## License

AGPL-3.0-only, like LearnHarness. `scripts/install-local.mjs` and the disclosure,
saved-question and model-solution views are adapted from LearnHarness by Amos Blomqvist.
Component behaviour follows Logisim's documentation; no Logisim code is included.
