import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { readZip } from "./zip.ts";
import { compareVersions, FIRST_SWITCHABLE_VERSION, isVersion, PLUGIN_ID, type ReleaseInfo, type ReleaseList, type InstallResult } from "./shared.ts";

/**
 * Switch this plugin to another release from its public GitHub repository:
 * newer (update) or older (downgrade), never older than FIRST_SWITCHABLE_VERSION,
 * the first release that carries this switcher (so a downgrade can always come
 * back). Works the same on every LearnHarness version, because it uses only the
 * plugin's own folder: the code folder (dist/) is replaced, data/ is kept.
 * Nothing downloaded is run here; the app loads the new code on its next start.
 */
export const DEFAULT_REPOSITORY = "JoaoLuz-pixel/LogicCircuitQuestions-lh";
const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const LIST_TTL_MS = 10 * 60_000;
const SAFE_SEGMENT = /^[A-Za-z0-9._@+ ()-]+$/;
const REQUIRED_FILES = ["manifest.json", "main.js", "backend.cjs", "styles.css"];

type Fetch = typeof fetch;
interface GitHubRelease {
  tag_name?: unknown; name?: unknown; draft?: unknown; prerelease?: unknown; published_at?: unknown; body?: unknown; html_url?: unknown;
  assets?: { name?: unknown; browser_download_url?: unknown; size?: unknown }[];
}
interface Candidate extends ReleaseInfo { download: string; bytes: number }

export interface UpdaterOptions {
  /** The running plugin's code folder: <plugins>/<id>/dist. */
  directory: string;
  currentVersion: string;
  repository: string;
  /** The app's version when it can be read; undefined skips that check. */
  appVersion?: string;
  fetch?: Fetch;
}

export function githubRepository(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = value.trim().match(/^(?:https:\/\/github\.com\/)?([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/);
  if (!m || [m[1], m[2]].some(s => s === "." || s === "..")) return undefined;
  return `${m[1]}/${m[2]}`;
}

/** The host app's version, read from its package.json beside the running process. */
export function readAppVersion(): string | undefined {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    return pkg.name === "learnharness" && typeof pkg.version === "string" && isVersion(pkg.version) ? pkg.version : undefined;
  } catch { return undefined; }
}

export function createUpdater(options: UpdaterOptions) {
  const fetchImpl = options.fetch ?? fetch;
  let cache: { at: number; list: Candidate[] } | null = null;
  let installing = false;
  let installed: string | null = null;

  async function releases(force: boolean): Promise<Candidate[]> {
    if (!force && cache && Date.now() - cache.at < LIST_TTL_MS) return cache.list;
    const res = await fetchImpl(`https://api.github.com/repos/${options.repository}/releases?per_page=100`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "learnharness-logic-circuits" }, signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) throw new Error(`No releases found for ${options.repository}.`);
    if (res.status === 403 || res.status === 429) throw new Error("GitHub is limiting how often it can be asked. Try again in a while.");
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const body = await res.json() as unknown;
    const list: Candidate[] = [];
    for (const r of Array.isArray(body) ? body as GitHubRelease[] : []) {
      if (r.draft === true || typeof r.tag_name !== "string") continue;
      const version = r.tag_name.replace(/^v/i, "");
      if (!isVersion(version) || compareVersions(version, FIRST_SWITCHABLE_VERSION) < 0) continue;
      const asset = (r.assets ?? []).find(a => typeof a.name === "string" && a.name.toLowerCase() === `${PLUGIN_ID}-${version}.zip`)
        ?? (r.assets ?? []).find(a => typeof a.name === "string" && a.name.toLowerCase().startsWith(PLUGIN_ID) && a.name.toLowerCase().endsWith(".zip"));
      if (!asset || typeof asset.browser_download_url !== "string") continue;
      list.push({
        version,
        name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 120) : `v${version}`,
        prerelease: r.prerelease === true,
        ...(typeof r.published_at === "string" ? { publishedAt: r.published_at } : {}),
        ...(typeof r.body === "string" ? { notes: r.body.slice(0, 4000) } : {}),
        ...(typeof r.html_url === "string" && r.html_url.startsWith("https://github.com/") ? { url: r.html_url } : {}),
        download: asset.browser_download_url,
        bytes: typeof asset.size === "number" ? asset.size : 0,
      });
    }
    list.sort((a, b) => compareVersions(b.version, a.version));
    cache = { at: Date.now(), list };
    return list;
  }

  /** Why this installation can't be switched from here, if it can't. */
  function blocker(): string | undefined {
    const dist = options.directory;
    if (path.basename(dist) !== "dist" || path.basename(path.dirname(dist)) !== PLUGIN_ID) return "This copy of the plugin is not in a plugins folder, so it can't switch versions from here.";
    let link = false;
    try { link = fs.lstatSync(dist).isSymbolicLink(); } catch { return "The plugin's folder can't be read."; }
    if (link) return "This is a development install (its dist folder is a link). Rebuild it from its source instead.";
    const root = path.dirname(dist);
    if (["src", "package.json", ".git"].some(name => fs.existsSync(path.join(root, name)))) return "This is a development install (a source checkout). Use git and npm run build there instead.";
    return undefined;
  }

  async function list(force: boolean): Promise<ReleaseList> {
    const base = { current: options.currentVersion, repository: options.repository, ...(installed ? { pendingRestart: installed } : {}), ...(blocker() ? { blocked: blocker()! } : {}) };
    try {
      const all = await releases(force);
      return { ...base, releases: all.map(({ download: _d, bytes: _b, ...info }) => info), checkedAt: new Date().toISOString() };
    } catch (error) {
      return { ...base, releases: [], error: (error as Error).message };
    }
  }

  async function download(candidate: Candidate): Promise<Uint8Array> {
    const url = new URL(candidate.download);
    if (url.protocol !== "https:" || url.hostname !== "github.com") throw new Error("Refused: the release download is not on github.com.");
    if (candidate.bytes > MAX_ZIP_BYTES) throw new Error("The release zip is larger than 25 MB.");
    const res = await fetchImpl(url, { headers: { "User-Agent": "learnharness-logic-circuits" }, redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_ZIP_BYTES) throw new Error("The release zip is larger than 25 MB.");
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  }

  /** The package's files relative to its root (the folder holding manifest.json), checked. */
  function unpack(bytes: Uint8Array, version: string): Map<string, Uint8Array> {
    const entries = readZip(bytes, { maxEntries: 200, maxUnpackedBytes: 100 * 1024 * 1024 });
    const names = [...entries.keys()].filter(n => !n.startsWith("__MACOSX/") && !n.split("/").some(s => s === ".DS_Store" || s === "Thumbs.db"));
    const manifests = names.filter(n => /^(?:[^/]+\/)?(?:dist\/)?manifest\.json$/.test(n));
    if (manifests.length !== 1) throw new Error("The release zip does not hold exactly one plugin manifest.");
    const prefix = manifests[0]!.slice(0, -"manifest.json".length);
    const files = new Map<string, Uint8Array>();
    for (const name of names) {
      if (!name.startsWith(prefix)) continue;
      const rel = name.slice(prefix.length);
      const segments = rel.split("/");
      if (name.includes("\\") || segments.some(s => !s || s === "." || s === ".." || !SAFE_SEGMENT.test(s))) throw new Error(`The release zip holds an unsafe file name: ${name}`);
      if (segments[0] === "data") continue; // never ship over the learner's data
      files.set(rel, entries.get(name)!);
    }
    let manifest: { id?: unknown; version?: unknown; minAppVersion?: unknown; apiVersion?: unknown };
    try { manifest = JSON.parse(new TextDecoder().decode(files.get("manifest.json"))) as typeof manifest; }
    catch { throw new Error("The release's manifest.json is not valid JSON."); }
    if (manifest.id !== PLUGIN_ID) throw new Error(`The release holds the plugin "${String(manifest.id)}", not "${PLUGIN_ID}".`);
    if (manifest.version !== version) throw new Error(`The release zip is version ${String(manifest.version)}, not ${version}.`);
    if (manifest.apiVersion !== 1) throw new Error("The release needs a different plugin API.");
    if (typeof manifest.minAppVersion === "string" && options.appVersion && compareVersions(manifest.minAppVersion, options.appVersion) > 0) {
      throw new Error(`v${version} needs LearnHarness ${manifest.minAppVersion} or newer; this app is ${options.appVersion}.`);
    }
    for (const required of REQUIRED_FILES) if (!files.has(required)) throw new Error(`The release zip has no ${required}.`);
    return files;
  }

  /** Replace dist/ with the new files; on any failure the working version stays. */
  function swap(files: Map<string, Uint8Array>): void {
    const dist = options.directory, root = path.dirname(dist);
    const staged = path.join(root, `.update-${randomUUID()}`);
    const previous = path.join(root, `.previous-${randomUUID()}`);
    try {
      for (const [rel, data] of files) {
        const target = path.join(staged, ...rel.split("/"));
        if (!target.startsWith(staged + path.sep)) throw new Error("Refused an unsafe path.");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
      }
    } catch (error) {
      fs.rmSync(staged, { recursive: true, force: true });
      throw error;
    }
    fs.renameSync(dist, previous);
    try { fs.renameSync(staged, dist); }
    catch (error) {
      fs.renameSync(previous, dist); // put the working version back
      fs.rmSync(staged, { recursive: true, force: true });
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true, maxRetries: 3 });
  }

  async function install(input: unknown): Promise<InstallResult> {
    const version = (input as { version?: unknown } | null)?.version;
    if (typeof version !== "string" || !isVersion(version)) throw new Error("Choose a version to install.");
    const blocked = blocker();
    if (blocked) throw new Error(blocked);
    if (installing) throw new Error("Another version is being installed.");
    if (version === (installed ?? options.currentVersion)) throw new Error(`v${version} is already installed.`);
    installing = true;
    try {
      const candidate = (await releases(false)).find(r => r.version === version) ?? (await releases(true)).find(r => r.version === version);
      if (!candidate) throw new Error(`v${version} is not a release that can be installed from here.`);
      const files = unpack(await download(candidate), version);
      swap(files);
      installed = version;
      cache = null;
      return { installed: version, from: options.currentVersion, direction: compareVersions(version, options.currentVersion) > 0 ? "update" : "downgrade" };
    } finally {
      installing = false;
    }
  }

  return { list, install };
}
