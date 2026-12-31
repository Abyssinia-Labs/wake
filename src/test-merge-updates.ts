// A dependency update for the merge tests, and what GitHub says of it.
import type { NamedCheck, Source } from "./consent";
import type { LiveFix } from "./contract-merge";
import type { Ask, Asked } from "./merge/asked";
import type { Check } from "./merge/checks";
import type { Changed } from "./merge/files/judge-files";
import type { Change, GitHubUpdates } from "./merge/github-update";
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

const zod = (version: string): string => JSON.stringify({ dependencies: { zod: version } });
export const SAFE: Changed = {
  ...{ path: "package.json", isPlain: true },
  ...{ before: zod("^4.5.4"), after: zod("^4.6.7") },
};
export const MAJOR: Changed = { ...SAFE, after: zod("^5.0.0") };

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
    files: [SAFE],
    status: "modified",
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
