// Mock host: just enough of PluginFrontendContext for the renderers, never a real host.
const renderers = {};
let settingsMount = null;
let release = { current: "0.3.0" };
window.__installs = [];
const ctx = {
  manifest: { id: "logic-circuits", version: "0.3.0" },
  registerSettings(mount) { settingsMount = mount; return () => { settingsMount = null; }; },
  async call(op, input) {
    await new Promise(r => setTimeout(r, 10));
    if (op === "releases") return {
      current: release.current, repository: "JoaoLuz-pixel/LogicCircuitQuestions-lh", checkedAt: new Date().toISOString(),
      releases: [
        { version: "0.4.0", name: "0.4.0", prerelease: false, publishedAt: "2026-12-01T10:00:00Z", notes: "Newer things.", url: "https://github.com/JoaoLuz-pixel/LogicCircuitQuestions-lh/releases/tag/v0.4.0" },
        { version: "0.3.0", name: "0.3.0", prerelease: false, publishedAt: "2026-11-29T10:00:00Z", notes: "Polish." },
      ],
    };
    if (op === "install-release") { window.__installs.push(input.version); return { installed: input.version, from: release.current, direction: input.version > release.current ? "update" : "downgrade" }; }
    throw new Error(`unknown operation ${op}`);
  },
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
  inputs: ["A[4]", "B[4]", "Cin"],
  outputs: ["S[4]", "Cout"],
  tests: { expect: [{ output: "S", value: "A + B + Cin" }, { output: "Cout", value: "(A + B + Cin) >> 4" }] },
  modelSolution: "Use one 4-bit adder: `S = A + B + Cin`, `Cout` is the carry.",
};
window.__payload = payload;
const input = { type: "check", nodeId: "n1", question: "Build a **4-bit adder**.", payload };

const { activate } = await import("/dist/main.js");
const deactivate = activate(ctx);
window.__published = [];
const editorAbort = new AbortController();
window.__editor = await renderers.question.mountAnswerEditor(document.getElementById("editor"), {
  chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input, signal: editorAbort.signal,
  active: true, answer: { status: "empty" },
  onChange(state) { window.__published.push(JSON.parse(JSON.stringify(state))); },
});

let answeredAbort;
window.__mountAnswered = async (answer, grading) => {
  answeredAbort?.abort();
  answeredAbort = new AbortController();
  await renderers.question.mountAnswered(document.getElementById("answered"), {
    chatId: "c", questionId: "q", variant: "teach", contractVersion: 2, input, signal: answeredAbort.signal,
    answer, grading,
    headerContainer: document.getElementById("answered-header"),
    footerContainer: document.getElementById("answered-footer"),
  });
};
window.__mountV1 = async (answer, grading) => {
  answeredAbort?.abort();
  answeredAbort = new AbortController();
  const v1 = { inputs: ["A", "B", "Cin"], outputs: ["S", "Cout"], tests: { expect: [{ output: "S", expression: "A xor B xor Cin" }, { output: "Cout", expression: "A and B" }] }, allowedGates: ["XOR", "AND", "OR"], modelSolution: "S = A ⊕ B ⊕ Cin" };
  await renderers.question.mountAnswered(document.getElementById("answered"), {
    chatId: "c", questionId: "q1", variant: "teach", contractVersion: 1, input: { ...input, payload: v1 }, signal: answeredAbort.signal,
    answer, grading, headerContainer: document.getElementById("answered-header"), footerContainer: document.getElementById("answered-footer"),
  });
};
let settingsAbort;
window.__mountSettings = (options = {}) => {
  settingsAbort?.abort();
  settingsAbort = new AbortController();
  release = { current: options.current ?? "0.3.0" };
  const host = document.getElementById("settings");
  host.replaceChildren();
  settingsMount(host, settingsAbort.signal);
};
window.__teardown = () => { editorAbort.abort(); answeredAbort?.abort(); settingsAbort?.abort(); deactivate(); return document.querySelectorAll(".lh-circuit, .mock-badge, .lh-circuit-disclosure").length; };
window.__ready = true;
