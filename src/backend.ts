import type { PluginBackendContext } from "learnharness-plugin-api";
import { definition, instructions, practiceInstructions, problemDefinition } from "./contract.ts";
import { gradeCircuit } from "./grader.ts";
import { OP_INSTALL, OP_RELEASES } from "./update/shared.ts";
import { createUpdater, DEFAULT_REPOSITORY, githubRepository, readAppVersion } from "./update/updater.ts";

/**
 * Uses only API present since LearnHarness 0.6.0: question and problem types,
 * their grading/processing hooks, additive agent instructions and the frontend
 * call bridge. Grading is a pure in-process simulation: no files, processes or
 * network. The only network and file access is the version switcher in the
 * plugin's settings, and only when the learner asks for it there.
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
  const updater = createUpdater({
    directory: ctx.directory,
    currentVersion: ctx.manifest.version,
    repository: githubRepository((ctx.manifest as { repository?: unknown }).repository) ?? DEFAULT_REPOSITORY,
    appVersion: readAppVersion(),
  });
  const unregisterReleases = ctx.handle(OP_RELEASES, input => updater.list((input as { force?: unknown } | null)?.force === true));
  const unregisterInstall = ctx.handle(OP_INSTALL, input => updater.install(input));
  return () => {
    unregisterInstall();
    unregisterReleases();
    unregisterInstructions();
    unregisterPracticeInstructions();
    unregisterProblem();
    unregisterQuestion();
  };
}
