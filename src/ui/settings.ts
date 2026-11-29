import type { PluginFrontendContext } from "learnharness-plugin-api";
import { compareVersions, FIRST_SWITCHABLE_VERSION, OP_INSTALL, OP_RELEASES, type InstallResult, type ReleaseInfo, type ReleaseList } from "../update/shared.ts";

type Call = <T>(operation: string, input?: unknown) => Promise<T>;
type Ui = Pick<PluginFrontendContext["ui"], "mountMarkdown">;

/**
 * The plugin's settings page: which version is installed, whether a newer one
 * is out, and every release from FIRST_SWITCHABLE_VERSION on to update or go
 * back to. The backend downloads and swaps the files; the app picks them up on
 * its next start.
 */
export function mountReleaseSettings(container: HTMLElement, signal: AbortSignal, call: Call, installedVersion: string, ui?: Ui): () => void {
  const doc = container.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const root = el("section", "lh-circuit-settings");
  root.append(el("h3", "lh-circuit-settings__title", "Version"));
  const summary = el("p", "lh-circuit-settings__summary");
  summary.setAttribute("aria-live", "polite");
  const actions = el("div", "lh-circuit-settings__actions");
  // Status on the left, Update / Check for updates on the right of the same line.
  const head = el("div", "lh-circuit-settings__head");
  head.append(summary, actions);
  const notices = el("div", "lh-circuit-settings__notices");
  const list = el("ul", "lh-circuit-settings__list");
  const foot = el("p", "lh-circuit-settings__hint");
  root.append(head, notices, list, foot);
  container.append(root);

  let state: ReleaseList | null = null;
  /** Release notes rendered by the app's own Markdown widget, remounted on each render. */
  let notesMounts: { dispose(): void }[] = [];
  const releaseNotes = () => { for (const m of notesMounts.splice(0)) { try { m.dispose(); } catch { /* already gone */ } } };
  let busy = false;
  let confirming: string | null = null;
  let message: { text: string; kind: "ok" | "error" } | null = null;

  const button = (label: string, onClick: () => void, primary = false) => {
    const b = el("button", `lh-circuit-settings__button${primary ? " is-primary" : ""}`, label);
    b.type = "button";
    b.disabled = busy || !!state?.blocked || !!state?.pendingRestart;
    b.addEventListener("click", () => { if (!signal.aborted) onClick(); });
    return b;
  };
  const date = (iso?: string) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  };

  async function refresh(force: boolean): Promise<void> {
    busy = true;
    render();
    try { state = await call<ReleaseList>(OP_RELEASES, { force }); }
    catch (error) { state = { current: installedVersion, repository: "", releases: [], error: (error as Error).message }; }
    finally { busy = false; }
    if (!signal.aborted) render();
  }

  async function install(release: ReleaseInfo): Promise<void> {
    busy = true;
    confirming = null;
    message = { text: `Downloading and installing v${release.version}…`, kind: "ok" };
    render();
    try {
      const result = await call<InstallResult>(OP_INSTALL, { version: release.version });
      message = { text: `v${result.installed} is installed (${result.direction === "update" ? "updated" : "downgraded"} from v${result.from}). Restart LearnHarness to start using it. Your saved answers are kept.`, kind: "ok" };
      state = state ? { ...state, pendingRestart: result.installed } : state;
    } catch (error) {
      message = { text: (error as Error).message.replace(/^Error:\s*/, ""), kind: "error" };
    } finally { busy = false; }
    if (!signal.aborted) render();
  }

  function render(): void {
    if (signal.aborted) return;
    const running = state?.current ?? installedVersion;
    const releases = state?.releases ?? [];
    const stable = releases.filter(r => !r.prerelease);
    const latest = stable[0] ?? releases[0];
    const newer = latest && !state?.pendingRestart && compareVersions(latest.version, running) > 0 ? latest : undefined;

    summary.replaceChildren();
    summary.append(el("strong", "", `Installed: v${running}`));
    const line = (text: string, cls = "") => summary.append(el("span", `lh-circuit-settings__status ${cls}`.trim(), text));
    if (busy && !state) line("Checking GitHub for releases…");
    else if (state?.pendingRestart) line(`v${state.pendingRestart} takes effect after a restart.`, "is-ok");
    else if (state?.error) line(`Couldn't check for releases: ${state.error}`, "is-error");
    else if (newer) line(`v${newer.version} is available.`, "is-new");
    else if (state) line(`Up to date${state.checkedAt ? ` · checked ${new Date(state.checkedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : ""}.`, "is-ok");

    actions.replaceChildren();
    if (newer) actions.append(button(`Update to v${newer.version}`, () => void install(newer), true));
    const check = button(busy ? "Checking…" : "Check for updates", () => void refresh(true));
    check.disabled = busy;
    actions.append(check);
    notices.replaceChildren();
    if (message) notices.append(el("p", `lh-circuit-settings__message is-${message.kind}`, message.text));
    if (state?.blocked) notices.append(el("p", "lh-circuit-settings__message is-error", state.blocked));
    notices.hidden = !notices.childElementCount;

    releaseNotes();
    list.replaceChildren();
    for (const r of releases) {
      const item = el("li", "lh-circuit-settings__release");
      const head = el("div", "lh-circuit-settings__row");
      const name = el("span", "lh-circuit-settings__version", `v${r.version}`);
      head.append(name);
      if (r.name && r.name !== r.version && r.name !== `v${r.version}`) head.append(el("span", "lh-circuit-settings__name", r.name));
      if (r.prerelease) head.append(el("span", "lh-circuit-settings__tag", "pre-release"));
      if (r === latest) head.append(el("span", "lh-circuit-settings__tag is-latest", "latest"));
      const when = date(r.publishedAt);
      if (when) head.append(el("span", "lh-circuit-settings__date", when));
      head.append(el("span", "lh-circuit-settings__spacer"));
      const cmp = compareVersions(r.version, running);
      if (state?.pendingRestart === r.version) head.append(el("span", "lh-circuit-settings__tag is-current", "installed · restart to use"));
      else if (cmp === 0) head.append(el("span", "lh-circuit-settings__tag", state?.pendingRestart ? "running until restart" : "running"));
      else if (state?.pendingRestart) { /* one switch per restart */ }
      else if (confirming === r.version) {
        head.append(el("span", "lh-circuit-settings__confirm", cmp < 0 ? "Go back to this older version?" : "Install this version?"));
        head.append(button(cmp < 0 ? "Downgrade" : "Install", () => void install(r), true), button("Cancel", () => { confirming = null; render(); }));
      } else head.append(button(cmp > 0 ? "Update" : cmp < 0 ? "Downgrade" : "Reinstall", () => { confirming = r.version; message = null; render(); }));
      item.append(head);
      if (r.notes?.trim()) {
        const details = el("details", "lh-circuit-settings__notes");
        details.append(el("summary", "", "Release notes"));
        const body = el("div", "lh-circuit-settings__notes-body");
        details.append(body);
        try {
          if (!ui) throw new Error("no markdown widget");
          notesMounts.push(ui.mountMarkdown(body, { text: r.notes.trim() }, { signal }));
        } catch {
          body.append(el("pre", "", r.notes.trim())); // plain text if the widget is unavailable
        }
        if (r.url) {
          const link = el("a", "", "Open on GitHub");
          link.href = r.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          details.append(link);
        }
        item.append(details);
      }
      list.append(item);
    }
    list.hidden = releases.length === 0;
    foot.textContent = `Releases come from github.com/${state?.repository || "…"}. Versions older than v${FIRST_SWITCHABLE_VERSION} are not listed: they can't switch versions, so you could not come back. Installing replaces only the plugin's code: saved questions and answers are not touched.`;
  }

  const dispose = () => { releaseNotes(); root.remove(); };
  signal.addEventListener("abort", dispose, { once: true });
  render();
  void refresh(false);
  return dispose;
}
