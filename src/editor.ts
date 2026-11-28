import type { PluginProblemEditorHandle, PluginProblemEditorProps, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorProps } from "learnharness-plugin-api";
import { allowedTypes, pinsOf, readAnswer, readPayload, type CircuitPayload } from "./contract.ts";
import { ensureMainPins, newProject, type Project } from "./model/project.ts";
import { createCircuitCanvas } from "./ui/canvas.ts";

/** Something to check: any wire anywhere. An incomplete design can still be submitted. */
export const isReady = (project: Project) => project.circuits.some(c => c.wires.length > 0);

const starting = (payload: CircuitPayload): Project => ensureMainPins(payload.starterProject ?? newProject(pinsOf(payload)), pinsOf(payload));

/** A draft the host hands back may come from an older build; never trust its shape. */
function projectFromAnswer(answer: PluginQuestionAnswerState, payload: CircuitPayload): Project {
  if (answer.status === "empty") return starting(payload);
  try { return ensureMainPins(readAnswer(answer.value, payload), pinsOf(payload)); }
  catch { return starting(payload); }
}

type EditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & { readonly input: { payload: unknown } };

function mountProjectEditor(container: HTMLElement, props: EditorProps): PluginQuestionEditorHandle {
  const payload = readPayload(props.input.payload);
  let disposed = false;
  let active = props.active;
  const publish = (project: Project) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(project) ? "ready" : "unready", value: project });
  };
  const initial = projectFromAnswer(props.answer, payload);
  const canvas = createCircuitCanvas(container, {
    pins: pinsOf(payload), project: initial, editable: active,
    allowed: allowedTypes(payload.allowedComponents),
    ...(payload.clock ? { clock: payload.clock } : {}),
    label: "Circuit answer",
    onChange(project) { if (active) publish(project); },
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
      if (next.answer.status !== "empty") canvas.setProject(projectFromAnswer(next.answer, payload));
    },
    focus() { if (!disposed && active) canvas.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      // Enter in a property field commits it instead of submitting; Escape first
      // leaves a field / drops a pending wire or selection. Otherwise the host decides.
      if ((key === "Enter" || key === "Escape") && canvas.key(key)) return "handled";
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(container: HTMLElement, props: PluginQuestionEditorProps): PluginQuestionEditorHandle {
  return mountProjectEditor(container, props);
}

export function mountSubmissionEditor(container: HTMLElement, props: PluginProblemEditorProps): PluginProblemEditorHandle {
  const handle = mountProjectEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  });
  return { ...handle, update(next) { handle.update({ answer: next.submission, active: next.active }); } };
}

/** Read-only project (any contract version); pokes and circuit tabs still work for exploring. */
export function mountCircuitView(container: HTMLElement, props: { readonly input: { payload: unknown }; readonly answer: unknown; readonly signal: AbortSignal }): () => void {
  const payload = readPayload(props.input.payload);
  const canvas = createCircuitCanvas(container, {
    pins: pinsOf(payload), project: readAnswer(props.answer, payload), editable: false, allowed: null,
    ...(payload.clock ? { clock: payload.clock } : {}),
    label: "Submitted circuit",
  });
  const dispose = () => { props.signal.removeEventListener("abort", dispose); canvas.dispose(); };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
