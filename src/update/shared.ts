/** Shared by the settings panel (frontend) and the release switcher (backend). */
export const PLUGIN_ID = "logic-circuits";
/** The first release that carries the version switcher: never go below it. */
export const FIRST_SWITCHABLE_VERSION = "0.3.0";
export const OP_RELEASES = "releases";
export const OP_INSTALL = "install-release";

export interface ReleaseInfo {
  version: string;
  name: string;
  prerelease: boolean;
  publishedAt?: string;
  notes?: string;
  url?: string;
}
export interface ReleaseList {
  current: string;
  repository: string;
  releases: ReleaseInfo[];
  /** A version installed in this session that takes effect after a restart. */
  pendingRestart?: string;
  /** Why this installation can't switch versions (development installs). */
  blocked?: string;
  error?: string;
  checkedAt?: string;
}
export interface InstallResult { installed: string; from: string; direction: "update" | "downgrade" }

export const isVersion = (v: string) => /^\d+\.\d+\.\d+$/.test(v);
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
