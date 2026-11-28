// Mock host: just enough of PluginFrontendContext for the renderers, never a real host.
const renderers = {};
const ctx = {
  registerQuestionRenderer(r) { renderers.question = r; return () => { delete renderers.question; }; },
  registerProblemRenderer(r) { renderers.problem = r; return () => { delete renderers.problem; }; },
  ui: {
    mountBadge(el, props) {
      const span = document.createElement("span");
      span.className = "mock-badge";
      span.textContent = props.text;
      if (props.color) span.style.color = props.color;
      el.append(span);
      return { update() {}, dispose() { span.remove(); } };
    },
    mountMarkdown(el, props) {
      const div = document.createElement("div");
      div.className = "mock-markdown";
      div.style.whiteSpace = "pre-wrap";
      div.textContent = props.text;
      el.append(div);
      return { update() {}, dispose() { div.remove(); } };
    },
  },
};

const payload = {
  inputs: ["A", "B", "Cin"],
  outputs: ["S", "Cout"],
  tests: { expect: [{ output: "S", expression: "A xor B xor Cin" }, { output: "Cout", expression: "(A and B) or (Cin and (A xor B))" }] },
  modelSolution: "S = A ⊕ B ⊕ Cin\nCout = A·B + Cin·(A ⊕ B)",
};
const input = { type: "check", nodeId: "n1", question: "Build a **full adder**.", payload };

const { activate } = await import("/dist/main.js");
const deactivate = activate(ctx);
window.__published = [];
const editorAbort = new AbortController();
window.__editor = await renderers.question.mountAnswerEditor(document.getElementById("editor"), {
  chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, signal: editorAbort.signal,
  active: true, answer: { status: "empty" },
  onChange(state) { window.__published.push(JSON.parse(JSON.stringify(state))); },
});

let answeredAbort;
window.__mountAnswered = async (answer, grading) => {
  answeredAbort?.abort();
  answeredAbort = new AbortController();
  await renderers.question.mountAnswered(document.getElementById("answered"), {
    chatId: "c", questionId: "q", variant: "teach", contractVersion: 1, input, signal: answeredAbort.signal,
    answer, grading,
    headerContainer: document.getElementById("answered-header"),
    footerContainer: document.getElementById("answered-footer"),
  });
};
window.__teardown = () => { editorAbort.abort(); answeredAbort?.abort(); deactivate(); return document.querySelectorAll(".lh-circuit, .mock-badge, .lh-circuit-disclosure").length; };
window.__ready = true;
