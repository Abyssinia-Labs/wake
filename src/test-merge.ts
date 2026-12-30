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
  const hooks: {
    look?: () => void | Promise<void>;
    answer?: (done: Merged) => Merged;
    before?: () => void;
  } = {};
  const github: GitHub = {
    look: async () => {
      calls.push("look");
      const seen = at.pull && { ...at.pull };
      await hooks.look?.();
      return seen;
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

/**
 * An app as the spec has it: it lists what it is given, keeps the first
 * outcome that settles a fix and then lists it no more. `rights` settles none.
 */
export function fakeApp(fixes: unknown = [fix]) {
  const told: [string, MergeOutcome][] = [];
  const kept = new Map<string, MergeOutcome>();
  const heard = new Map<(value: unknown) => void, (missing: boolean) => void>();
  /** `deaf`: it keeps what it is told, and its answer gets lost. */
  const app = { fixes, reachable: true, missing: false, deaf: false, connected: true };
  const list = (next: unknown): void => {
    app.fixes = next;
    for (const one of heard.keys()) one(next);
  };
  const merges: MergeCalls = {
    watch: (onList, onNone) => {
      if (app.missing) onNone(true);
      else {
        heard.set(onList, onNone);
        onList(app.fixes);
      }
      return () => heard.delete(onList);
    },
    tell: async (id, outcome) => {
      if (!app.reachable) return null;
      told.push([id, outcome]);
      const settles = (one: MergeOutcome) => one.merged || one.why !== "rights";
      const before = kept.get(id);
      if (!before || !settles(before)) {
        kept.set(id, outcome);
        if (settles(outcome) && Array.isArray(app.fixes)) {
          list(app.fixes.filter((one) => one?.id !== id));
        }
      }
      return app.deaf ? null : JSON.stringify(kept.get(id)) === JSON.stringify(outcome);
    },
  };
  return {
    place: { merges, connected: () => app.connected },
    app,
    told,
    kept,
    watching: () => heard.size,
    list,
    /** It serves no list any more (a 404), or none that came through. */
    none: (missing: boolean) => {
      for (const one of heard.values()) one(missing);
    },
  };
}
