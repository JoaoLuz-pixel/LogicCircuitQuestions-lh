# Logic circuit questions

A LearnHarness plugin for **teaching questions and practice problems about logic circuits**.
The learner builds the circuit on a canvas from logic gates and wires. They can toggle the
inputs and read a live truth table while working. On submission the circuit is checked
against **every row of the truth table**. It works like the
[Coding questions](https://github.com/amosblomqvist/learnharness/tree/main/plugins/coding-questions)
plugin does for code.

- **Teaching:** the teacher gets a `circuit_question` tool (type `circuit`, label *Circuit question*).
- **Practice:** practice agents get a `circuit_problem` tool (type `circuit`, label *Circuit problem*).
  It allows repeated submissions, and only the native `conclude` tool closes the problem.
- **Gates:** AND, OR, NOT, NAND, NOR, XOR, XNOR, BUF. Multi-input gates take 2–8 inputs.
- **Checking is a pure in-process simulation.** Unlike Coding questions, nothing is
  executed on your machine: no files, processes, runtimes or network.

## Compatibility

| LearnHarness | Status |
| --- | --- |
| 0.6.0 and newer (original project and the JoaoLuz-pixel fork) | Supported |
| older than 0.6.0 | Not possible: these apps have no question/problem plugin API. The app refuses the package with "Requires LearnHarness 0.6.0 or newer". |

The plugin uses only API that shipped in LearnHarness **0.6.0**. The committed
type-only SDK in [`.sdk/`](.sdk/) is generated from that tag, so `npm run typecheck`
fails if newer API is used by mistake. `npm run typecheck:host -- <checkout>` also checks
against any newer checkout. Optional extras of newer apps (the fork's zip install,
updates and `repository` field) are ignored by older apps.

## Install

The plugin ID is **`logic-circuits`**, and the folder name must match it.

**From a release zip** (apps with *Install plugin from file…*, such as the fork ≥ 0.7.1):
Settings → Community plugins → *Install plugin from file…* → choose
`logic-circuits-<version>.zip`, then enable it. These apps also offer updates from this
repository's GitHub releases.

**Any version ≥ 0.6.0:** copy or extract the built files so that
`<plugins-directory>/logic-circuits/dist/manifest.json` exists. Find the plugins
directory in Settings → Community plugins. Then click Refresh and enable the plugin.
To build from source in place:

```sh
git clone https://github.com/JoaoLuz-pixel/LogicCircuitQuestions-lh "<plugins-directory>/logic-circuits"
cd "<plugins-directory>/logic-circuits"
npm ci
npm run build
```

Restart LearnHarness after updating code that is already loaded. Updates replace only `dist/`.

## Question and test contract

Teacher (`circuit_question`) payload; the host adds `question`, `type` and `nodeId`:

```jsonc
{
  "inputs": ["A", "B", "Cin"],          // truth-table order, first = most significant
  "outputs": ["S", "Cout"],
  "tests": {
    "expect": [                          // exactly one expression per output
      { "output": "S",    "expression": "A xor B xor Cin" },
      { "output": "Cout", "expression": "(A and B) or (Cin and (A xor B))" }
    ],
    "dontCare": "…"                      // optional: rows where this is true are skipped
  },
  "allowedGates": ["NAND"],              // optional palette; other gates fail the check
  "maxGates": 9,                         // optional limit
  "starterCircuit": { "gates": [], "wires": [] },   // optional, e.g. a broken circuit to fix
  "modelSolution": "Markdown, shown only after submission"
}
```

Practice (`circuit_problem`) uses the same payload without `modelSolution`. That field
is the host's common field there, revealed by `conclude`.

**Expressions** use the input names and `not`/`!`/`~`/`¬`/postfix `'`, `and`/`&`/`*`/`·`,
`nand`, `xor`/`^`/`⊕`, `xnor`, `or`/`|`/`+`, `nor`, constants `0`/`1`, and parentheses.
Precedence, tightest first: NOT, AND/NAND, XOR/XNOR, OR/NOR. Payloads are validated when
the question is posed. An unknown name, a bad expression or a missing output is reported
to the model with the reason, and no question is shown.

**The answer** is the circuit as JSON. Input and output pins come from the payload and
are addressed as `in:<name>` / `out:<name>`:

```json
{ "gates": [{ "id": "g1", "type": "XOR", "inputs": 2, "x": 160, "y": 30 }],
  "wires": [{ "from": "in:A", "to": "g1", "pin": 0 }, { "from": "g1", "to": "out:S", "pin": 0 }] }
```

**The check result** is saved with the answer and given to the model:

```ts
{
  status: "passed" | "failed" | "error";
  checkedRows: number; failedRows: number;
  failures: { inputs; expected; actual }[];  // first 8 failing rows
  problems: string[];   // unconnected pins, feedback loops, disallowed gates, too many gates
  warnings: string[];   // e.g. gates not connected to any output
  gateCount: number;
  netlist: string;      // "g1 = XOR(A, B)\nS = g1"
  message?: string;
}
```

- **passed:** every checked row matches and the constraints hold.
- **failed:** some rows differ, or the circuit breaks `allowedGates`/`maxGates`.
- **error:** the circuit can't be simulated (a floating input on a gate that feeds an
  output, an unconnected output, or a feedback loop: only combinational circuits are supported).

Like Coding questions, these are observations for the teacher, not a grade.

The answered card shows: the saved question → the read-only circuit (inputs still
toggle) → Your thinking → *Check details* (failing rows, problems, netlist) → *Model solution*.
The badge (`Tests passed · 8/8 rows`) goes in the host heading.

## Editor

- **Add a gate:** click its toolbar button. **Move it:** drag its body.
- **Wire:** drag from one pin to another (either direction), or click a pin and then the
  other. Wiring an input that is already driven replaces its wire.
- **Delete** (button or Delete/Backspace) removes the selected gate or wire. **Undo**
  (button or Ctrl/Cmd+Z) is also available. `−`/`+` change a selected gate's input count.
- **Toggle an input:** click it. Wires light up green for 1. *Truth table* shows the live
  table of your circuit for up to 6 inputs. It never shows the expected values.
- **Keyboard:** Escape drops an in-progress wire or the selection. A second Escape moves
  to *Your thinking*. Enter and Cmd/Ctrl+Enter keep their host meaning (submit).

Drafts are host in-memory drafts, like every plugin question. The plugin has no
backend RPCs, settings or stored data of its own.

## Development

```sh
npm ci
npm run typecheck                 # against the committed v0.6.0 SDK (oldest supported API)
npm run typecheck:host -- ../learnharness   # against any newer checkout
npm test                          # expression parser, simulator, grader, contract, backend hooks
npm run build                     # → dist/
npm run test:browser              # built plugin in Electron with real mouse input
npm run package                   # → release/logic-circuits-<version>.zip
npm run install:local -- "<plugins-directory>"
```

`test:browser` uses `$ELECTRON` or the Electron in a sibling `../learnharness` checkout.
It drives a mock host page: it builds a full adder by dragging, checks wiring, undo, delete,
Escape, live values and the truth table, grades the result with the built backend, and
checks the answered view and its cleanup. Pass a directory to save screenshots.
It does not exercise the real host's submission flow. For that, install the plugin in an
app profile you can throw away.

`npm run sdk -- <checkout>` regenerates `.sdk/`. Run it from a checkout of tag
`v0.6.0` to keep the compatibility floor.

### Source map

- [`src/contract.ts`](src/contract.ts): tool definitions, schemas, model instructions and payload validation.
- [`src/expression.ts`](src/expression.ts), [`src/circuit.ts`](src/circuit.ts) and
  [`src/grader.ts`](src/grader.ts): the expression parser, circuit model/simulator and truth-table check.
- [`src/backend.ts`](src/backend.ts): registers types, `gradeAnswer`/`processSubmission` and instructions.
- [`src/main.ts`](src/main.ts), [`src/editor.ts`](src/editor.ts), [`src/canvas.ts`](src/canvas.ts)
  and [`src/geometry.ts`](src/geometry.ts): renderers, host adapters, the SVG editor and gate drawing.
- [`src/result-view.ts`](src/result-view.ts), [`src/solution-view.ts`](src/solution-view.ts),
  [`src/question-view.ts`](src/question-view.ts) and [`src/disclosure.ts`](src/disclosure.ts):
  the answered/submitted presentation.

## License

AGPL-3.0-only, like LearnHarness. `scripts/install-local.mjs` and the disclosure,
saved-question and model-solution views are adapted from LearnHarness by Amos Blomqvist.
