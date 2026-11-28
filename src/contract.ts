import type { PluginProblemTypeDefinition, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { GATE_TYPES, MAX_FAN_IN, MAX_GATES, MAX_WIRES, PIN_NAME_PATTERN, isGateType, readCircuit, type Circuit, type GateType } from "./circuit.ts";
import { parseExpression, RESERVED_WORDS } from "./expression.ts";

export const QUESTION_TYPE_ID = "circuit";
export const PROBLEM_TYPE_ID = "circuit";
export const MAX_INPUTS = 10;
export const MAX_OUTPUTS = 8;

export type CircuitTests = {
  expect: { output: string; expression: string }[];
  dontCare?: string;
};
export type CircuitPayload = {
  inputs: string[];
  outputs: string[];
  allowedGates?: GateType[];
  maxGates?: number;
  starterCircuit?: Circuit;
  tests: CircuitTests;
};
export type CircuitQuestionPayload = CircuitPayload & { modelSolution: string };

const pinName = { type: "string", pattern: PIN_NAME_PATTERN.source };
const gateSchema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^g[1-9][0-9]{0,3}$", description: "Unique gate id: g1, g2, …" },
    type: { type: "string", enum: [...GATE_TYPES] },
    inputs: { type: "integer", minimum: 1, maximum: MAX_FAN_IN, description: "Number of input pins: 1 for NOT/BUF, 2 or more for the others." },
    x: { type: "number", description: "Canvas position of the gate's left edge (canvas is 720 wide)." },
    y: { type: "number", description: "Canvas position of the gate's top edge." },
  },
  required: ["id", "type", "inputs", "x", "y"],
  additionalProperties: false,
};
const wireSchema = {
  type: "object",
  properties: {
    from: { type: "string", description: "Signal source: a gate id such as g1, or an input pin as in:<name>." },
    to: { type: "string", description: "Signal sink: a gate id, or an output pin as out:<name>." },
    pin: { type: "integer", minimum: 0, maximum: MAX_FAN_IN - 1, description: "Input pin index on the sink gate, from 0 at the top. Always 0 for outputs." },
  },
  required: ["from", "to", "pin"],
  additionalProperties: false,
};
export const circuitSchema = {
  type: "object",
  properties: {
    gates: { type: "array", maxItems: MAX_GATES, items: gateSchema },
    wires: { type: "array", maxItems: MAX_WIRES, items: wireSchema },
  },
  required: ["gates", "wires"],
  additionalProperties: false,
};

const payloadProperties = {
  inputs: {
    type: "array", minItems: 1, maxItems: MAX_INPUTS, items: pinName,
    description: `Input pin names in truth-table order (first is the most significant bit), e.g. ["A","B","Cin"]. 1–${MAX_INPUTS} unique names; letters, digits, underscore; not a keyword such as AND.`,
  },
  outputs: {
    type: "array", minItems: 1, maxItems: MAX_OUTPUTS, items: pinName,
    description: `Output pin names, e.g. ["S","Cout"]. 1–${MAX_OUTPUTS} unique names, distinct from the inputs.`,
  },
  allowedGates: {
    type: "array", minItems: 1, items: { type: "string", enum: [...GATE_TYPES] },
    description: "Optional gate palette offered to the learner, e.g. [\"NAND\"] for a NAND-only exercise. Omit to offer every gate. Using another gate fails the tests.",
  },
  maxGates: {
    type: "integer", minimum: 1, maximum: MAX_GATES,
    description: "Optional limit on the number of gates; exceeding it fails the tests.",
  },
  starterCircuit: {
    ...circuitSchema,
    description: "Optional circuit the learner starts from, e.g. a broken circuit to fix. Omit to start from an empty canvas with only the input and output pins.",
  },
  tests: {
    type: "object",
    description: "Required behaviour check. On submission, every row of the truth table is simulated and each output compared with its expression.",
    properties: {
      expect: {
        type: "array", minItems: 1, maxItems: MAX_OUTPUTS,
        description: "Exactly one entry per output.",
        items: {
          type: "object",
          properties: {
            output: { type: "string", description: "An output pin name." },
            expression: { type: "string", pattern: "\\S", description: "Boolean expression over the input names giving the correct value, e.g. \"A xor B xor Cin\" or \"(A and B) or (Cin and (A xor B))\". Operators: not/!/~/', and/&/*, nand, xor/^, xnor, or/|/+, nor; constants 0 and 1; parentheses." },
          },
          required: ["output", "expression"],
          additionalProperties: false,
        },
      },
      dontCare: { type: "string", pattern: "\\S", description: "Optional expression over the inputs; rows where it is true are not checked (e.g. unused BCD codes)." },
    },
    required: ["expect"],
    additionalProperties: false,
  },
};

const checkingInstructions = "The learner builds the circuit on a canvas from the payload's input and output pins and the gates you allow (AND, OR, NOT, NAND, NOR, XOR, XNOR, BUF; multi-input gates take 2–8 inputs). They can toggle inputs to watch signals and a live truth table while building. On submission the plugin simulates every row of the truth table (combinational circuits only; feedback loops are reported as errors) and compares each output with tests.expect, skipping rows where tests.dontCare is true. It also enforces allowedGates and maxGates. You then receive the circuit as JSON plus a grading result with status passed/failed/error, the number of failing rows with examples, any structural problems (unconnected pins, loops, disallowed gates) and a readable netlist such as \"g1 = XOR(A, B)\". Write the expressions carefully: they are the specification. Passing means the circuit matches your expressions on every checked row; review the netlist and the learner's thinking for how they reasoned, not just the status. Keep inputs to what the task needs (at most 10).";

export const instructions = "When a teaching prediction or understanding check is best answered by designing, completing or fixing a logic-gate circuit, you may use circuit_question. Supply inputs, outputs, tests:{expect:[{output,expression}],dontCare?}, an optional allowedGates palette, maxGates and starterCircuit, and always a modelSolution. Write modelSolution as Markdown, for example the Boolean equations, a netlist in a code block and a short explanation; author it with the question, not after seeing the answer. It is shown only after submission. " + checkingInstructions;

export const practiceInstructions = "When a practice problem is best solved by designing or fixing a logic-gate circuit, use circuit_problem. Supply the host's statement, mode, optional target and committed modelSolution, plus payload:{inputs,outputs,tests:{expect,dontCare?},allowedGates?,maxGates?,starterCircuit?}. Commit modelSolution (Markdown equations, netlist and explanation) when posing, not after seeing submissions. " + checkingInstructions + " A practice problem accepts repeated submissions. Each result is an observation on that attempt, not the final assessment and not an automatic conclusion. Review and allow revisions; only the existing conclude tool records your assessment and closes the problem, and the host then reveals the committed modelSolution. Do not reveal it before conclusion.";

export const definition = {
  id: QUESTION_TYPE_ID,
  label: "Circuit question",
  contractVersion: 1,
  showThinking: true,
  questionSchema: {
    type: "object",
    properties: {
      ...payloadProperties,
      modelSolution: {
        type: "string", pattern: "\\S",
        description: "Required model solution, authored with the question: Markdown with the equations and/or a netlist and a short explanation. Shown only after submission.",
      },
    },
    required: ["inputs", "outputs", "tests", "modelSolution"],
    additionalProperties: false,
  },
  answerSchema: circuitSchema,
  validateQuestion(context) { return validatePayload(context.input.payload); },
  validateAnswer(context) { return validateCircuitFor(context.input.payload, context.answer); },
  teach: {
    toolName: "circuit_question",
    description: "Ask the learner to build or fix a logic-gate circuit on a canvas. Supply input/output pin names, required tests.expect (one Boolean expression per output, checked on every truth-table row), optional allowedGates/maxGates/starterCircuit, and a required Markdown modelSolution. After submission you receive the circuit, the learner's thinking and the check result with a netlist. Passing tests reflects your expressions, not a full assessment.",
  },
} satisfies PluginQuestionTypeDefinition;

export const problemDefinition = {
  id: PROBLEM_TYPE_ID,
  label: "Circuit problem",
  contractVersion: 1,
  tool: {
    toolName: "circuit_problem",
    description: "Pose a logic-circuit practice problem. In payload supply input/output pin names, required tests.expect (one Boolean expression per output, checked on every truth-table row), and optional allowedGates/maxGates/starterCircuit. Commit the Markdown modelSolution in the host's common field. Each submission is simulated and returns observations, not a final assessment; use the existing conclude tool to assess and close the problem.",
  },
  problemSchema: {
    type: "object",
    properties: payloadProperties,
    required: ["inputs", "outputs", "tests"],
    additionalProperties: false,
  },
  submissionSchema: circuitSchema,
  validateProblem(context) { return validatePayload(context.input.payload); },
  validateSubmission(context) { return validateCircuitFor(context.input.payload, context.submission); },
} satisfies PluginProblemTypeDefinition;

/**
 * Narrow and check a payload. Throws with every problem found; the plain-schema
 * validation the host performs first covers types and shapes only.
 */
export function readPayload(value: unknown): CircuitPayload {
  const problems = payloadProblems(value);
  if (problems.length) throw new Error(problems.join(" "));
  const p = value as Record<string, unknown>;
  const tests = p.tests as Record<string, unknown>;
  return {
    inputs: [...(p.inputs as string[])],
    outputs: [...(p.outputs as string[])],
    ...(p.allowedGates !== undefined ? { allowedGates: [...(p.allowedGates as GateType[])] } : {}),
    ...(p.maxGates !== undefined ? { maxGates: p.maxGates as number } : {}),
    ...(p.starterCircuit !== undefined ? { starterCircuit: readCircuit(p.starterCircuit, { inputs: p.inputs as string[], outputs: p.outputs as string[] }) } : {}),
    tests: {
      expect: (tests.expect as { output: string; expression: string }[]).map(e => ({ output: e.output, expression: e.expression })),
      ...(tests.dontCare !== undefined ? { dontCare: tests.dontCare as string } : {}),
    },
  };
}

function validatePayload(value: unknown): string[] | undefined {
  const problems = payloadProblems(value);
  return problems.length ? problems : undefined;
}

function validateCircuitFor(payload: unknown, circuit: unknown): string[] | undefined {
  try {
    const p = readPayload(payload);
    readCircuit(circuit, p);
    return undefined;
  } catch (error) { return [error instanceof Error ? error.message : String(error)]; }
}

export function payloadProblems(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return ["Payload must be an object."];
  const p = value as Record<string, unknown>;
  const problems: string[] = [];
  const names = (key: "inputs" | "outputs", max: number): string[] => {
    const list = p[key];
    if (!Array.isArray(list) || list.length === 0 || list.length > max || !list.every(item => typeof item === "string")) {
      problems.push(`${key} must list 1–${max} pin names.`);
      return [];
    }
    const seen = new Set<string>();
    for (const name of list as string[]) {
      if (!PIN_NAME_PATTERN.test(name)) problems.push(`Pin name "${name}" must start with a letter or underscore and use only letters, digits and underscores (max 16).`);
      else if (RESERVED_WORDS.has(name.toLowerCase())) problems.push(`Pin name "${name}" is an operator keyword; choose another name.`);
      if (seen.has(name)) problems.push(`Pin name "${name}" is listed twice in ${key}.`);
      seen.add(name);
    }
    return list as string[];
  };
  const inputs = names("inputs", MAX_INPUTS);
  const outputs = names("outputs", MAX_OUTPUTS);
  for (const name of outputs) if (inputs.includes(name)) problems.push(`"${name}" cannot be both an input and an output.`);

  if (p.allowedGates !== undefined) {
    if (!Array.isArray(p.allowedGates) || p.allowedGates.length === 0 || !p.allowedGates.every(isGateType)) problems.push(`allowedGates must list gate types from ${GATE_TYPES.join(", ")}.`);
  }
  if (p.maxGates !== undefined && (typeof p.maxGates !== "number" || !Number.isInteger(p.maxGates) || p.maxGates < 1 || p.maxGates > MAX_GATES)) problems.push(`maxGates must be an integer from 1 to ${MAX_GATES}.`);

  const tests = p.tests;
  if (tests === null || typeof tests !== "object" || Array.isArray(tests)) problems.push("tests must be an object with an expect list.");
  else {
    const t = tests as Record<string, unknown>;
    if (!Array.isArray(t.expect) || t.expect.length === 0) problems.push("tests.expect must give one expression per output.");
    else {
      const covered = new Set<string>();
      for (const [i, entry] of t.expect.entries()) {
        if (entry === null || typeof entry !== "object" || typeof (entry as Record<string, unknown>).output !== "string" || typeof (entry as Record<string, unknown>).expression !== "string") {
          problems.push(`tests.expect[${i}] must have output and expression strings.`);
          continue;
        }
        const { output, expression } = entry as { output: string; expression: string };
        if (!outputs.includes(output)) problems.push(`tests.expect[${i}] names unknown output "${output}".`);
        if (covered.has(output)) problems.push(`Output "${output}" has more than one expected expression.`);
        covered.add(output);
        try { parseExpression(expression, inputs); }
        catch (error) { problems.push(`Expression for ${output}: ${(error as Error).message}`); }
      }
      for (const name of outputs) if (!covered.has(name)) problems.push(`Output "${name}" needs an expected expression in tests.expect.`);
    }
    if (t.dontCare !== undefined) {
      if (typeof t.dontCare !== "string") problems.push("tests.dontCare must be an expression string.");
      else try { parseExpression(t.dontCare, inputs); }
      catch (error) { problems.push(`dontCare expression: ${(error as Error).message}`); }
    }
  }

  if (p.starterCircuit !== undefined && !problems.length) {
    try { readCircuit(p.starterCircuit, { inputs, outputs }); }
    catch (error) { problems.push(`starterCircuit: ${(error as Error).message}`); }
  }
  return problems;
}

/** Ready means there is something to check; an incomplete circuit can still be submitted. */
export function isReady(circuit: Circuit): boolean {
  return circuit.wires.length > 0;
}
