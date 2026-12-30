// What the merge tests share: a live fix, GitHub as it stands, and a GitHub
// that keeps what was asked of it.
import type { LiveFix, MergeOutcome } from "./contract-merge";
import type { MergeCalls } from "./merge/calls";
import type { GitHub, Merged } from "./merge/github";
import type { Method, Pull } from "./merge/judge";

export const HEAD = "a".repeat(40);
export const NEWER = "b".repeat(40);
export const MADE = "c".repeat(40);

export const fix: LiveFix = {
  id: "row1",
  repo: "acme/widgets",
  pull: 12,
  head: HEAD,
  branch: "acme-7-incident-fix-1",
  base: "main",
};

export const open: Pull = {
  repo: "Acme/Widgets",
  defaultBranch: "main",
  archived: false,
  mayWrite: true,
  methods: ["merge", "squash", "rebase"],
  state: "OPEN",
  draft: false,
  head: HEAD,
  branch: fix.branch,
  base: "main",
  from: "Acme/Widgets",
  commit: null,
  status: "CLEAN",
  review: null,
  queue: false,
  checks: "SUCCESS",
};

/** One pull request, which only a merge at its very head changes, as on GitHub. */
export function fakeGitHub(start: Partial<Pull> = {}) {
  const at = { pull: { ...open, ...start } as Pull | null };
  const calls: string[] = [];
  /** Merges that took effect: never more than one. */
  const made: { head: string; method: Method }[] = [];
  const hooks: { look?: () => void; answer?: (done: Merged) => Merged; before?: () => void } = {};
  const github: GitHub = {
    look: async () => {
      calls.push("look");
      hooks.look?.();
      return at.pull && { ...at.pull };
    },
    merge: async (one, method) => {
      calls.push("merge");
      hooks.before?.();
      const { pull } = at;
      let done: Merged;
      if (!pull) done = { refused: "rights", says: "Not Found (HTTP 404)" };
      else if (pull.state !== "OPEN") done = { refused: "rules", says: "not mergeable (HTTP 405)" };
      else if (pull.head !== one.head) done = { refused: "rules", says: "was modified (HTTP 409)" };
      else {
        made.push({ head: one.head, method });
        at.pull = { ...pull, state: "MERGED", commit: MADE };
        done = { commit: MADE };
      }
      return hooks.answer?.(done) ?? done;
    },
  };
  return { github, at, calls, made, hooks };
}

/** An app that lists what it is given and keeps the first outcome of each, as the spec has it. */
export function fakeApp(fixes: unknown = [fix]) {
  const told: [string, MergeOutcome][] = [];
  const kept = new Map<string, string>();
  const heard = new Set<(value: unknown) => void>();
  const app = { fixes, reachable: true, missing: false };
  const merges: MergeCalls = {
    watch: (onList, onMissing) => {
      if (app.missing) onMissing();
      else {
        heard.add(onList);
        onList(app.fixes);
      }
      return () => heard.delete(onList);
    },
    tell: async (id, outcome) => {
      if (!app.reachable) return null;
      told.push([id, outcome]);
      const said = JSON.stringify(outcome);
      if (!kept.has(id)) kept.set(id, said);
      return kept.get(id) === said;
    },
  };
  return {
    place: { merges },
    app,
    told,
    watching: () => heard.size,
    list: (next: unknown) => {
      app.fixes = next;
      for (const one of heard) one(next);
    },
  };
}
