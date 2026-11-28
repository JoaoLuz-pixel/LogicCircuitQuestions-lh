import type { PluginProblemEditorHandle, PluginProblemEditorProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps } from "learnharness-plugin-api";
import { createCircuitCanvas } from "./canvas.ts";
import { emptyCircuit, readCircuit, type Circuit } from "./circuit.ts";
import { isReady, readPayload, type CircuitPayload } from "./contract.ts";

/** A draft the host hands back may be from an older build; never trust its shape. */
function circuitFromAnswer(answer: PluginQuestionAnswerState, payload: CircuitPayload): Circuit {
  if (answer.status === "empty") return payload.starterCircuit ?? emptyCircuit();
  try { return readCircuit(answer.value, payload); }
  catch { return payload.starterCircuit ?? emptyCircuit(); }
}

type EditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & {
  readonly input: { payload: unknown };
};

function mountCircuitEditor(container: HTMLElement, props: EditorProps): PluginQuestionEditorHandle {
  const payload = readPayload(props.input.payload);
  let disposed = false;
  let active = props.active;
  const publish = (circuit: Circuit) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(circuit) ? "ready" : "unready", value: circuit });
  };
  const initial = circuitFromAnswer(props.answer, payload);
  const canvas = createCircuitCanvas(container, {
    inputs: payload.inputs,
    outputs: payload.outputs,
    circuit: initial,
    editable: active,
    ...(payload.allowedGates ? { palette: payload.allowedGates } : {}),
    label: "Circuit answer",
    onChange(circuit) { if (active) publish(circuit); },
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    canvas.dispose();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(initial);
  }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      canvas.setEditable(active);
      if (next.answer.status !== "empty") canvas.setCircuit(circuitFromAnswer(next.answer, payload));
    },
    focus() { if (!disposed && active) canvas.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      // Escape first drops an in-progress wire or selection; a second Escape
      // goes to the host (moves to Your thinking). Tab/Enter keep host behaviour.
      if (key === "Escape" && canvas.cancel()) return "handled";
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps): PluginQuestionEditorHandle {
  return mountCircuitEditor(container, props);
}

/** Adapt only the public controlled-state vocabulary. */
export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps): PluginProblemEditorHandle {
  const handle = mountCircuitEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  });
  return { ...handle, update(next) { handle.update({ answer: next.submission, active: next.active }); } };
}

/** Read-only circuit; input toggles still work so the learner can explore it. */
export function mountCircuitView(container: HTMLElement, props: { readonly input: { payload: unknown }; readonly answer: unknown; readonly signal: AbortSignal }): () => void {
  const payload = readPayload(props.input.payload);
  const canvas = createCircuitCanvas(container, {
    inputs: payload.inputs, outputs: payload.outputs,
    circuit: readCircuit(props.answer, payload),
    editable: false, label: "Submitted circuit",
  });
  const dispose = () => { props.signal.removeEventListener("abort", dispose); canvas.dispose(); };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
