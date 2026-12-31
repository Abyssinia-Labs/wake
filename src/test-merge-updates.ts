// A dependency update for the merge tests, and what GitHub says of it.
import type { LiveFix } from "./contract-merge";
import type { Asked } from "./merge/asked";
import type { Change, Check, GitHubUpdates } from "./merge/github-update";
import type { Changed } from "./merge/update-diff";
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
export const SAFE: Changed = { path: "package.json", before: zod("^4.5.4"), after: zod("^4.6.7") };
export const MAJOR: Changed = { ...SAFE, after: zod("^5.0.0") };

export const passed = (name: string): Check => ({ name, state: "passed" });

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
export function fakeAsked(): Asked & { all: Map<string, number[]> } {
  const all = new Map<string, number[]>();
  return {
    all,
    times: async (about) => all.get(about) ?? [],
    add: async (about, at) => void all.set(about, [...(all.get(about) ?? []), at]),
  };
}
