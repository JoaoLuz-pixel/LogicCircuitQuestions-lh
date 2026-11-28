import type { PluginBackendContext } from "learnharness-plugin-api";
import { definition, instructions, practiceInstructions, problemDefinition } from "./contract.ts";
import { gradeCircuit } from "./grader.ts";

/**
 * Uses only API present since LearnHarness 0.6.0: question and problem types,
 * their grading/processing hooks, and additive agent instructions. Grading is a
 * pure in-process simulation: no files, processes or network.
 */
export function activate(ctx: PluginBackendContext): () => void {
  const unregisterQuestion = ctx.registerQuestionType({
    ...definition,
    gradeAnswer(context) { return gradeCircuit(context.input.payload, context.answer, context.signal); },
  });
  const unregisterProblem = ctx.registerProblemType({
    ...problemDefinition,
    processSubmission(context) { return gradeCircuit(context.input.payload, context.submission, context.signal); },
  });
  const unregisterPracticeInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions });
  const unregisterInstructions = ctx.registerInstructions({ agents: ["teacher"], text: instructions });
  return () => {
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
  };
}
