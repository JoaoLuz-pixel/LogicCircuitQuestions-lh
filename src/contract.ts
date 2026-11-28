import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { CATALOG, CATEGORIES, COMPONENTS, COMPONENT_TYPES, type Category } from "./model/catalog.ts";
import { fromV1, isV1Circuit, parsePinDecl, readProject, type PinDecl, type Pins, type Project } from "./model/project.ts";
import { parseExpression, RESERVED_WORDS } from "./expression.ts";
import { parseIntExpr } from "./valueexpr.ts";

export const QUESTION_TYPE_ID = "circuit";
export const PROBLEM_TYPE_ID = "circuit";
/** v2: projects with several circuits, multi-bit pins, the full component library. */
export const CONTRACT_VERSION = 2;
export const SUPPORTED_RENDER_VERSIONS = [1, 2];
export const MAX_PINS = 16;
export const MAX_VECTOR_ROWS = 512;

export type ExpectEntry = { output: string; expression?: string; value?: string };
export type CircuitTests = {
  expect?: ExpectEntry[];
  dontCare?: string;
  dontCareValue?: string;
  vectors?: { columns: string[]; rows: string[] };
};
export type CircuitPayload = {
  inputs: PinDecl[];
  outputs: PinDecl[];
  clock?: string;
  allowedComponents?: string[];
  maxGates?: number;
  starterProject?: Project;
  tests: CircuitTests;
};

// ---- schemas ----------------------------------------------------------------
const int = (description?: string) => ({ type: "integer", ...(description ? { description } : {}) });
const attrsSchema = {
  type: "object",
  description: "Only the attributes that differ from the defaults. See the instructions for which attributes each type has.",
  properties: {
    width: int("Data bits, 1–32."), inputs: int("Number of inputs for gates, 2–16."), select: int("Select bits for plexers, 1–4."),
    enable: { type: "boolean" }, label: { type: "string" }, output: { type: "boolean", description: "PIN only: true for an output pin." },
    value: int("CONST value."), trigger: { type: "string", description: "rising, falling, high or low." }, mode: { type: "string" },
    split: { type: "array", items: { type: "integer" }, description: "SPLITTER: bits per fan-out end, lowest bits first." },
    widthOut: int(), stages: int(), addrWidth: int(), contents: { type: "array", items: { type: "integer" } }, seed: int(),
    circuit: { type: "string", description: "SUB: name of the circuit placed as a block." },
  },
  additionalProperties: false,
};
export const projectSchema = {
  type: "object",
  properties: {
    main: { type: "string", description: "Name of the main circuit, normally \"main\"." },
    circuits: {
      type: "array", minItems: 1, maxItems: 32,
      items: {
        type: "object",
        properties: {
          name: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,23}$" },
          components: {
            type: "array", maxItems: 400,
            items: {
              type: "object",
              properties: {
                id: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,15}$", description: "Unique in its circuit. Main-circuit pins use the pin name as id." },
                type: { type: "string", enum: COMPONENT_TYPES },
                x: { type: "number" }, y: { type: "number" },
                w: { type: "integer", minimum: 10, maximum: 800, description: "Optional width of a resized gate, box or block." },
                h: { type: "integer", minimum: 10, maximum: 800, description: "Optional height of a resized gate, box or block." },
                attrs: attrsSchema,
              },
              required: ["id", "type", "x", "y"],
              additionalProperties: false,
            },
          },
          wires: {
            type: "array", maxItems: 1500,
            items: {
              type: "object",
              properties: { a: { type: "string", description: "Port \"<componentId>.<port>\", e.g. \"A.p\" or \"c1.in0\"." }, b: { type: "string" } },
              required: ["a", "b"], additionalProperties: false,
            },
          },
        },
        required: ["name", "components", "wires"],
        additionalProperties: false,
      },
    },
  },
  required: ["main", "circuits"],
  additionalProperties: false,
};

const pinList = (what: string) => ({
  type: "array", minItems: 1, maxItems: MAX_PINS,
  items: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,15}(\\[[1-9][0-9]?\\])?$" },
  description: `${what} pin names, optionally with a width: ["A[4]", "B[4]", "Cin"]. 1–${MAX_PINS} unique names, up to 32 bits each.`,
});

const payloadProperties = {
  inputs: { ...pinList("Input"), description: `Input pin names in truth-table order (first is most significant), optionally with a width: ["A[4]", "B[4]", "Cin"]. 1–${MAX_PINS} unique names, up to 32 bits each.` },
  outputs: pinList("Output"),
  clock: { type: "string", description: "Optional: the name of a 1-bit input that is the clock. The learner gets a Tick control for it, and Clock components follow it during tests." },
  allowedComponents: {
    type: "array", minItems: 1, items: { type: "string" },
    description: `Optional component palette: component types and/or whole categories (${CATEGORIES.join(", ")}), e.g. ["NAND"] or ["Gates", "Plexers"]. Pins, probes, tunnels, splitters, text, displays and subcircuits are always allowed. Using anything else fails the tests.`,
  },
  maxGates: { type: "integer", minimum: 1, maximum: 10000, description: "Optional limit on Gates-category components, counted inside every block instance." },
  starterProject: { ...projectSchema, description: "Optional project the learner starts from: a circuit to fix or complete, or ready-made blocks to reuse. The main circuit must contain exactly one PIN per payload pin (id = pin name). Omit to start from the pins only." },
  tests: {
    type: "object",
    description: "Required. At least one of expect or vectors; every output must be checked by one of them.",
    properties: {
      expect: {
        type: "array", maxItems: MAX_PINS,
        description: "Combinational check over every input combination (sampled when inputs total more than 12 bits), each row starting from reset. At most one entry per output.",
        items: {
          type: "object",
          properties: {
            output: { type: "string" },
            expression: { type: "string", description: "Boolean algebra for a 1-bit output over 1-bit inputs: not/!/~/', and/&/*, nand, xor/^, xnor, or/|/+, nor, 0, 1, parentheses. Example: \"A xor B xor Cin\"." },
            value: { type: "string", description: "Integer expression for any output (truncated to its width): C operators + - * / % << >> & | ^ ~ ! == != < <= > >= && || ?:, literals 12/0x1F/0b101, signed(x,bits), popcount(x), min, max, bit(x,i). Example: \"A + B + Cin\"." },
          },
          required: ["output"],
          additionalProperties: false,
        },
      },
      dontCare: { type: "string", description: "Optional Boolean-algebra condition over 1-bit inputs; expect rows where it holds are skipped." },
      dontCareValue: { type: "string", description: "Optional integer condition over any inputs; expect rows where it is nonzero are skipped." },
      vectors: {
        type: "object",
        description: "Ordered test vectors for sequential (clocked) or specific cases, applied in order from reset with memory kept between rows.",
        properties: {
          columns: { type: "array", minItems: 1, items: { type: "string" }, description: "Pin names, inputs and outputs, e.g. [\"CLK\", \"D\", \"Q\"]." },
          rows: { type: "array", minItems: 1, maxItems: MAX_VECTOR_ROWS, items: { type: "string" }, description: "One string per row with one cell per column, space-separated: decimal, 0x.., 0b.., or x (input: keep previous value; output: don't check). A clock pulse is two rows: CLK 1 then CLK 0." },
        },
        required: ["columns", "rows"],
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
};

const catalogSummary = CATEGORIES.map(cat => `${cat}: ${COMPONENTS.filter(d => d.category === cat && d.type !== "SUB").map(d => d.type).join(" ")}`).join("; ");

const checkingInstructions = `The learner works like in Logisim: a project of circuits on a zoomable canvas. The main circuit has the payload pins. The learner can create more circuits and place them in others as blocks (SUB). Components by category: ${catalogSummary}. Gates take 1–32 data bits and 2–16 inputs; unconnected gate inputs are ignored (like Logisim); multi-input XOR means exactly one input is 1 unless mode "odd". Signals have Logisim's four states (0, 1, floating, error); multi-bit buses up to 32 bits connect through splitters, tunnels join same-label wires. The learner can toggle inputs, press buttons, tick the clock and watch values live. On submission the plugin simulates the whole design: tests.expect checks outputs over every input combination (each row from reset; integer "value" expressions for multi-bit outputs, Boolean "expression" for 1-bit ones), and tests.vectors checks an ordered sequence keeping state (use them for flip-flops, counters, registers, FSMs, with the clock as an input pin named in clock). It also enforces allowedComponents and maxGates. You then receive the project JSON plus a result with status passed/failed/error, rows checked and failed with examples, problems (width mismatches, oscillation, constraint violations), warnings (unconnected inputs/outputs) and a readable netlist per circuit. Write tests carefully: they are the specification. Passing means the design matches them; read the netlist and the learner's thinking to see how they reasoned, e.g. whether they built reusable blocks.`;

export const instructions = "When a teaching prediction or understanding check is best answered by designing, completing or fixing a digital circuit, you may use circuit_question. Supply input/output pins (with widths for buses), tests, optional clock, allowedComponents, maxGates and starterProject, and always a modelSolution: Markdown with the equations or a netlist and a short explanation, authored with the question and shown only after submission. " + checkingInstructions;

export const practiceInstructions = "When a practice problem is best solved by designing or fixing a digital circuit, use circuit_problem. Supply the host's statement, mode, optional target and committed modelSolution, plus payload:{inputs,outputs,tests,clock?,allowedComponents?,maxGates?,starterProject?}. Commit modelSolution when posing, not after seeing submissions. " + checkingInstructions + " A practice problem accepts repeated submissions; each result is an observation on that attempt, not the final assessment. Only the existing conclude tool records your assessment and closes the problem; the host then reveals the committed modelSolution. Do not reveal it before conclusion.";

export const definition = {
  id: QUESTION_TYPE_ID,
  label: "Circuit question",
  contractVersion: CONTRACT_VERSION,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      ...payloadProperties,
      modelSolution: { type: "string", pattern: "\\S", description: "Required Markdown model solution authored with the question: equations and/or a netlist and a short explanation. Shown only after submission." },
    },
    required: ["inputs", "outputs", "tests", "modelSolution"],
    additionalProperties: false,
  },
  answerSchema: projectSchema,
  validateQuestion(context) { return validatePayload(context.input.payload); },
  validateAnswer(context) { return validateProjectFor(context.input.payload, context.answer); },
  teach: {
    toolName: "circuit_question",
    description: "Ask the learner to build or fix a digital circuit in a Logisim-like editor: gates, plexers, arithmetic, flip-flops and memory, I/O, buses, and their own reusable subcircuits. Supply pins (e.g. \"A[4]\" for a 4-bit bus), tests (expect: expressions checked on every input combination; vectors: ordered steps for sequential circuits), optional clock/allowedComponents/maxGates/starterProject, and a required Markdown modelSolution. You then receive the project, the learner's thinking and the check result with a netlist.",
  },
} satisfies PluginQuestionTypeDefinition;

export const problemDefinition = {
  id: PROBLEM_TYPE_ID,
  label: "Circuit problem",
  contractVersion: CONTRACT_VERSION,
  tool: {
    toolName: "circuit_problem",
    description: "Pose a digital-circuit practice problem in a Logisim-like editor. In payload supply pins (e.g. \"A[4]\"), tests (expect expressions and/or ordered vectors), and optional clock/allowedComponents/maxGates/starterProject. Commit the Markdown modelSolution in the host's common field. Each submission is simulated and returns observations; use the existing conclude tool to assess and close.",
  },
  problemSchema: {
    type: "object",
    properties: payloadProperties,
    required: ["inputs", "outputs", "tests"],
    additionalProperties: false,
  },
  submissionSchema: projectSchema,
  validateProblem(context) { return validatePayload(context.input.payload); },
  validateSubmission(context) { return validateProjectFor(context.input.payload, context.submission); },
} satisfies PluginProblemTypeDefinition;

// ---- reading and validation -------------------------------------------------------
export const pinsOf = (p: CircuitPayload): Pins => ({ inputs: p.inputs, outputs: p.outputs });

/** Narrow and check a payload, also accepting contract v1 (0.1.0) payloads for history. */
export function readPayload(value: unknown): CircuitPayload {
  const { payload, problems } = check(value);
  if (problems.length || !payload) throw new Error(problems.join(" "));
  return payload;
}

export function payloadProblems(value: unknown): string[] {
  return check(value).problems;
}

function validatePayload(value: unknown): string[] | undefined {
  const problems = payloadProblems(value);
  return problems.length ? problems : undefined;
}

function validateProjectFor(payload: unknown, project: unknown): string[] | undefined {
  try { readProject(project, pinsOf(readPayload(payload))); return undefined; }
  catch (error) { return [error instanceof Error ? error.message : String(error)]; }
}

/** The editor's and grader's view of an answer: v1 circuits convert, v2 projects are read. */
export function readAnswer(value: unknown, payload: CircuitPayload): Project {
  return isV1Circuit(value) ? fromV1(value, pinsOf(payload)) : readProject(value, pinsOf(payload));
}

export function parseCell(cell: string, width: number): bigint | "x" {
  if (/^[xX-]$/.test(cell)) return "x";
  if (!/^(0x[0-9a-fA-F]+|0b[01]+|[0-9]+)$/.test(cell)) throw new Error(`"${cell}" is not a number (decimal, 0x.., 0b..) or x.`);
  const v = BigInt(cell);
  if (v >= 1n << BigInt(width)) throw new Error(`${cell} does not fit in ${width} bit${width === 1 ? "" : "s"}.`);
  return v;
}

export function allowedTypes(allowed: readonly string[] | undefined): Set<string> | null {
  if (!allowed) return null;
  const set = new Set<string>();
  for (const item of allowed) {
    if ((CATEGORIES as readonly string[]).includes(item)) for (const d of COMPONENTS) { if (d.category === item as Category) set.add(d.type); }
    else set.add(item);
  }
  for (const d of COMPONENTS) if (d.free) set.add(d.type);
  return set;
}

function check(value: unknown): { payload?: CircuitPayload; problems: string[] } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { problems: ["Payload must be an object."] };
  const p = value as Record<string, unknown>;
  const problems: string[] = [];

  const pins = (key: "inputs" | "outputs"): PinDecl[] => {
    const list = p[key];
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PINS || !list.every(x => typeof x === "string")) {
      problems.push(`${key} must list 1–${MAX_PINS} pin names.`);
      return [];
    }
    const out: PinDecl[] = [];
    for (const text of list as string[]) {
      try {
        const decl = parsePinDecl(text);
        if (RESERVED_WORDS.has(decl.name.toLowerCase())) problems.push(`Pin name "${decl.name}" is an operator keyword; choose another name.`);
        else if (/^c[0-9]+$/.test(decl.name)) problems.push(`Pin name "${decl.name}" looks like a component id (c1, c2…); choose another name.`);
        if (out.some(x => x.name === decl.name)) problems.push(`Pin "${decl.name}" is listed twice in ${key}.`);
        out.push(decl);
      } catch (error) { problems.push((error as Error).message); }
    }
    return out;
  };
  const inputs = pins("inputs"), outputs = pins("outputs");
  for (const o of outputs) if (inputs.some(i => i.name === o.name)) problems.push(`"${o.name}" cannot be both an input and an output.`);
  const width = (name: string) => [...inputs, ...outputs].find(x => x.name === name)?.width;
  const oneBitInputs = inputs.filter(i => i.width === 1).map(i => i.name);
  const allInputs = inputs.map(i => i.name);

  if (p.clock !== undefined) {
    if (typeof p.clock !== "string" || !inputs.some(i => i.name === p.clock && i.width === 1)) problems.push("clock must name a 1-bit input pin.");
  }
  if (p.allowedComponents !== undefined) {
    if (!Array.isArray(p.allowedComponents) || p.allowedComponents.length === 0) problems.push("allowedComponents must list component types or categories.");
    else for (const item of p.allowedComponents) {
      if (typeof item !== "string" || (!CATALOG.has(item) && !(CATEGORIES as readonly string[]).includes(item))) problems.push(`allowedComponents: unknown "${String(item)}". Use types (${COMPONENT_TYPES.join(", ")}) or categories (${CATEGORIES.join(", ")}).`);
    }
  }
  if (p.maxGates !== undefined && (typeof p.maxGates !== "number" || !Number.isInteger(p.maxGates) || p.maxGates < 1 || p.maxGates > 10000)) problems.push("maxGates must be an integer from 1 to 10000.");

  const checked = new Set<string>();
  const tests = p.tests;
  let readTests: CircuitTests = {};
  if (tests === null || typeof tests !== "object" || Array.isArray(tests)) problems.push("tests must be an object with expect and/or vectors.");
  else {
    const t = tests as Record<string, unknown>;
    readTests = {};
    if (t.expect === undefined && t.vectors === undefined) problems.push("tests needs expect and/or vectors.");
    if (t.expect !== undefined) {
      if (!Array.isArray(t.expect) || t.expect.length === 0) problems.push("tests.expect must be a non-empty list.");
      else {
        readTests.expect = [];
        for (const [i, raw] of t.expect.entries()) {
          const e = raw as Record<string, unknown> | null;
          if (!e || typeof e !== "object" || typeof e.output !== "string") { problems.push(`tests.expect[${i}] needs an output.`); continue; }
          const out = outputs.find(o => o.name === e.output);
          if (!out) { problems.push(`tests.expect[${i}] names unknown output "${e.output}".`); continue; }
          if (checked.has(out.name)) problems.push(`Output "${out.name}" has more than one expect entry.`);
          checked.add(out.name);
          const hasExpr = typeof e.expression === "string", hasValue = typeof e.value === "string";
          if (hasExpr === hasValue) { problems.push(`tests.expect for ${out.name} needs exactly one of expression or value.`); continue; }
          if (hasExpr) {
            if (out.width !== 1) problems.push(`Output ${out.name} is ${out.width} bits: use "value" (an integer expression), not a Boolean "expression".`);
            try { parseExpression(e.expression as string, oneBitInputs); }
            catch (error) { problems.push(`Expression for ${out.name}: ${(error as Error).message}${inputs.some(x => x.width > 1) ? " (Boolean expressions only use 1-bit inputs; use value for buses)" : ""}`); }
            readTests.expect.push({ output: out.name, expression: e.expression as string });
          } else {
            try { parseIntExpr(e.value as string, allInputs); }
            catch (error) { problems.push(`Value for ${out.name}: ${(error as Error).message}`); }
            readTests.expect.push({ output: out.name, value: e.value as string });
          }
        }
      }
    }
    if (t.dontCare !== undefined) {
      if (typeof t.dontCare !== "string") problems.push("tests.dontCare must be a Boolean expression string.");
      else { try { parseExpression(t.dontCare, oneBitInputs); readTests.dontCare = t.dontCare; } catch (error) { problems.push(`dontCare: ${(error as Error).message}`); } }
    }
    if (t.dontCareValue !== undefined) {
      if (typeof t.dontCareValue !== "string") problems.push("tests.dontCareValue must be an integer expression string.");
      else { try { parseIntExpr(t.dontCareValue, allInputs); readTests.dontCareValue = t.dontCareValue; } catch (error) { problems.push(`dontCareValue: ${(error as Error).message}`); } }
    }
    if (t.vectors !== undefined) {
      const v = t.vectors as Record<string, unknown> | null;
      if (!v || typeof v !== "object" || !Array.isArray(v.columns) || !Array.isArray(v.rows) || !v.columns.every(c => typeof c === "string") || !v.rows.every(r => typeof r === "string")) problems.push("tests.vectors needs columns and rows string lists.");
      else {
        const columns = v.columns as string[], rows = v.rows as string[];
        for (const c of columns) {
          if (width(c) === undefined) problems.push(`tests.vectors column "${c}" is not a pin.`);
          if (columns.filter(x => x === c).length > 1) problems.push(`tests.vectors column "${c}" appears twice.`);
        }
        if (!columns.some(c => outputs.some(o => o.name === c))) problems.push("tests.vectors must have at least one output column.");
        if (rows.length === 0 || rows.length > MAX_VECTOR_ROWS) problems.push(`tests.vectors needs 1–${MAX_VECTOR_ROWS} rows.`);
        rows.forEach((row, r) => {
          const cells = row.trim().split(/\s+/);
          if (cells.length !== columns.length) { problems.push(`tests.vectors row ${r + 1} has ${cells.length} cells; expected ${columns.length}.`); return; }
          cells.forEach((cell, i) => { const w = width(columns[i]!); if (w !== undefined) try { parseCell(cell, w); } catch (error) { problems.push(`tests.vectors row ${r + 1}, ${columns[i]}: ${(error as Error).message}`); } });
        });
        for (const c of columns) if (outputs.some(o => o.name === c)) checked.add(c);
        readTests.vectors = { columns: [...columns], rows: [...rows] };
      }
    }
    for (const o of outputs) if (!checked.has(o.name)) problems.push(`Output "${o.name}" is not checked: add it to tests.expect or to tests.vectors columns.`);
  }

  let starterProject: Project | undefined;
  if (!problems.length) {
    const pinSet = { inputs, outputs };
    try {
      if (p.starterProject !== undefined) starterProject = readProject(p.starterProject, pinSet);
      else if (p.starterCircuit !== undefined && isV1Circuit(p.starterCircuit)) starterProject = fromV1(p.starterCircuit, pinSet); // contract v1
    } catch (error) { problems.push(`starterProject: ${(error as Error).message}`); }
  }
  if (problems.length) return { problems };
  return {
    problems,
    payload: {
      inputs, outputs, tests: readTests,
      ...(typeof p.clock === "string" ? { clock: p.clock } : {}),
      ...(Array.isArray(p.allowedComponents) ? { allowedComponents: [...p.allowedComponents as string[]] } : {}),
      ...(typeof p.maxGates === "number" ? { maxGates: p.maxGates } : {}),
      ...(starterProject ? { starterProject } : {}),
    },
  };
}
