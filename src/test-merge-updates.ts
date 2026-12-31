// A dependency update for the merge tests, and what GitHub says of it.
import type { NamedCheck, Source } from "./consent";
import type { LiveFix } from "./contract-merge";
import type { Ask, Asked } from "./merge/asked";
import type { Check } from "./merge/checks";
import type { Changed } from "./merge/files/judge-files";
import type { Change, GitHubUpdates } from "./merge/github-update";
import type { Registry } from "./merge/registry";
import { hash } from "./test-lockfiles";
import { fix, NEWER } from "./test-merge";

export const FROM = "d".repeat(40);
export const update: LiveFix = {
  ...fix,
  id: "up1",
  branch: "wid-9-update-dependencies",
  rule: "update",
};
/** The commit the update's branch is at once the default branch was merged into it. */
export const REFRESHED = NEWER;

const hashOf = (version: string): string => hash(version === "4.5.4" ? "a" : "b");
const manifest = (zod: string): string =>
  JSON.stringify({ name: "widgets", dependencies: { zod: `^${zod}` } });
const lockfile = (zod: string): string =>
  JSON.stringify({
    lockfileVersion: 1,
    workspaces: { "": { name: "widgets", dependencies: { zod: `^${zod}` } } },
    packages: { zod: [`zod@${zod}`, "", {}, hashOf(zod)] },
  });
/** `zod` taken to that version, in the manifest and in its lockfile. */
const zodTo = (version: string): Changed[] => [
  { path: "package.json", before: manifest("4.5.4"), after: manifest(version), isPlain: true },
  { path: "bun.lock", before: lockfile("4.5.4"), after: lockfile(version), isPlain: true },
];
export const SAFE = zodTo("4.6.7");
export const MAJOR = zodTo("5.0.0");
/** npm's registry, with every version of everything as those lockfiles have it. */
export const published: Registry = async (name, version) => ({
  published: { name, version, dist: { integrity: hashOf(version) } },
});

/** Who reports the checks there, and somebody else who may write to it. */
export const CI: Source = { id: "app:1/workflow:2", name: "CI, GitHub Actions" };
export const OTHER: Source = { id: "status:ada", name: "ada" };
export const named = (...names: string[]): NamedCheck[] =>
  names.map((name) => ({ name, from: CI }));
export const check = (name: string, state: Check["state"], over: Partial<Check> = {}): Check => ({
  ...{ name, state, from: CI, at: 1 },
  ...over,
});
export const passed = (name: string): Check => check(name, "passed");

export function fakeUpdates(start: Partial<{ behind: number; files: Changed[] }> = {}) {
  const at = {
    checks: [passed("web")] as Check[],
    behind: 0,
    refreshed: 0,
    from: FROM,
    /** The commit that bringing it up to date made, once GitHub did. */
    made: null as string | null,
    files: SAFE,
    status: "modified",
    /** Lockfiles that are there and don't change. */
    there: [] as string[],
    ...start,
  };
  const calls: string[] = [];
  const hooks: { refresh?: () => void } = {};
  const hub: GitHubUpdates = {
    checks: async () => {
      calls.push("checks");
      return at.checks;
    },
    change: async (): Promise<Change> => {
      calls.push("change");
      const files = at.files.map(({ path }) => ({ path, status: at.status }));
      return { behind: at.behind, from: at.from, refreshed: at.refreshed, files };
    },
    has: async (_fix, path) => {
      calls.push(`has ${path}`);
      return at.there.includes(path);
    },
    file: async (_fix, _from, path) => {
      calls.push(`file ${path}`);
      const found = at.files.find((one) => one.path === path);
      if (!found) throw new Error(`no ${path}`);
      return found;
    },
    refresh: async () => {
      calls.push("refresh");
      hooks.refresh?.();
    },
    isRefreshed: async (_fix, head) => {
      calls.push("isRefreshed");
      return head === at.made;
    },
  };
  return { hub, at, calls, hooks };
}

/** What a machine keeps on its disk, also when Wake is restarted. */
export function fakeAsked(): Asked & { all: Map<string, Ask[]> } {
  const all = new Map<string, Ask[]>();
  return {
    all,
    of: async (pull) => all.get(pull) ?? [],
    add: async (pull, ask) => void all.set(pull, [...(all.get(pull) ?? []), ask]),
  };
}
