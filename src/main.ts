import type { PluginFrontendContext, PluginProblemRenderer, PluginQuestionRenderer } from "learnharness-plugin-api";
import { PROBLEM_TYPE_ID, QUESTION_TYPE_ID, SUPPORTED_RENDER_VERSIONS } from "./contract.ts";
import { mountAnswerEditor, mountCircuitView, mountSubmissionEditor } from "./editor.ts";
import { readTestResult, type CircuitTestResult } from "./grader.ts";
import { mountSavedQuestion } from "./question-view.ts";
import { mountTestResult } from "./result-view.ts";
import { mountModelSolution } from "./solution-view.ts";
import { mountReleaseSettings } from "./ui/settings.ts";

function mountRecordedCheck(container: HTMLElement, ctx: PluginFrontendContext, outcome: { result: unknown } | { error: string }, signal: AbortSignal, headerContainer?: HTMLElement): () => void {
  const result = "result" in outcome ? readTestResult(outcome.result) : null;
  const failure: CircuitTestResult = {
    status: "error", checkedRows: 0, failedRows: 0, failures: [], problems: [], warnings: [], gateCount: 0, netlist: "",
    message: "error" in outcome ? outcome.error : "Saved check result is unavailable.",
  };
  return mountTestResult(container, ctx.ui, result ?? failure, signal, headerContainer);
}

/** Every slot used here exists since LearnHarness 0.6.0; header/footer slots are optional there too. */
export function activate(ctx: PluginFrontendContext): () => void {
  const unregisterQuestion = ctx.registerQuestionRenderer({
    id: QUESTION_TYPE_ID,
    supportedContractVersions: SUPPORTED_RENDER_VERSIONS,
    mountAnswerEditor,
    mountAnswered(container, props) {
      if (props.signal.aborted) return;
      const cleanups: (() => void)[] = [];
      const dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) { try { cleanup(); } catch { /* keep releasing */ } } };
      try {
        cleanups.push(mountSavedQuestion(container, ctx.ui, props.input.question, props.signal));
        if (props.signal.aborted) return dispose;
        cleanups.push(mountCircuitView(container, { input: props.input, answer: props.answer, signal: props.signal }));
        if (props.grading !== undefined) cleanups.push(mountRecordedCheck(props.footerContainer ?? container, ctx, props.grading, props.signal, props.headerContainer));
        const payload = props.input.payload as { modelSolution?: unknown } | null;
        cleanups.push(mountModelSolution(props.footerContainer ?? container, ctx.ui, payload?.modelSolution, props.signal));
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginQuestionRenderer);
  const unregisterProblem = ctx.registerProblemRenderer({
    id: PROBLEM_TYPE_ID,
    supportedContractVersions: SUPPORTED_RENDER_VERSIONS,
    mountSubmissionEditor,
    mountSubmitted(container, props) {
      if (props.signal.aborted) return;
      const cleanups: (() => void)[] = [];
      const dispose = () => { for (const cleanup of cleanups.splice(0).reverse()) { try { cleanup(); } catch { /* keep releasing */ } } };
      try {
        cleanups.push(mountCircuitView(container, { input: props.input, answer: props.submission, signal: props.signal }));
        if (props.processing !== undefined) cleanups.push(mountRecordedCheck(props.footerContainer ?? container, ctx, props.processing, props.signal, props.headerContainer));
        return dispose;
      } catch (error) { dispose(); throw error; }
    },
  } satisfies PluginProblemRenderer);
  // Settings → this plugin: check for, update to, or go back to a release.
  const unregisterSettings = typeof ctx.registerSettings === "function"
    ? ctx.registerSettings((container: HTMLElement, signal: AbortSignal) => mountReleaseSettings(container, signal, (op, input) => ctx.call(op, input), ctx.manifest.version, ctx.ui))
    : () => {};
  return () => { try { unregisterSettings(); unregisterProblem(); } finally { unregisterQuestion(); } };
}
