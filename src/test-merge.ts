// What the merge tests share: a live fix, GitHub as it stands, and a GitHub
// that keeps what was asked of it.
import type { LiveFix, MergeOutcome, Named } from "./contract-merge";
import type { MergeCalls } from "./merge/calls";
import type { GitHub, Merged } from "./merge/github";
import type { Method, Pull } from "./merge/judge";

export const HEAD = "a".repeat(40);
export const NEWER = "b".repeat(40);
export const MADE = "c".repeat(40);
/** The commit the default branch is at. */
export const BASE = "e".repeat(40);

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
  defaultHead: BASE,
  archived: false,
  mayWrite: true,
  methods: ["merge", "squash", "rebase"],
  unknownRule: null,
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

const weight = (one: MergeOutcome | undefined): number => {
  if (!one) return 0;
  if (one.merged) return 3;
  return one.why === "rights" ? 1 : 2;
};

/**
 * An app as the spec has it: a report counts only for the pull request and
 * commit it lists under that id, `rights` settles nothing, and `merged`
 * takes the place of any other outcome.
 */
export function fakeApp(fixes: unknown = [fix]) {
  /** The outcomes that reached it, and the reports in full. */
  const told: [string, MergeOutcome][] = [];
  const reports: (Named & { outcome: MergeOutcome })[] = [];
  const kept = new Map<string, MergeOutcome>();
  /** What it ever listed, by id: a report can come after the list has moved on. */
  const rows = new Map<string, LiveFix>();
  const heard = new Map<(value: unknown) => void, (missing: boolean) => void>();
  /** `deaf`: it keeps what it is told, and its answer gets lost. `asked`: how often the list was asked for anew. */
  const app = { fixes, reachable: true, missing: false, deaf: false, asked: 0 };
  /** What a test puts in the way of a call. */
  const hooks: { list?: () => unknown; tell?: () => void | Promise<void> } = {};
  const enter = (next: unknown): void => {
    app.fixes = next;
    for (const one of Array.isArray(next) ? next : []) rows.set(one.id, one);
  };
  const list = (next: unknown): void => {
    enter(next);
    for (const one of heard.keys()) one(next);
  };
  const take = (one: Named, outcome: MergeOutcome): boolean => {
    const { id, pull, head } = one;
    reports.push({ id, pull, head, outcome });
    told.push([id, outcome]);
    const row = rows.get(id);
    if (row?.pull !== pull || row.head !== head) return false;
    const before = kept.get(id);
    if (weight(outcome) <= weight(before)) return Bun.deepEquals(before, outcome);
    kept.set(id, outcome);
    if (weight(outcome) > 1 && Array.isArray(app.fixes)) {
      list(app.fixes.filter((other) => other?.id !== id));
    }
    return true;
  };
  enter(fixes);
  const merges: MergeCalls = {
    watch: (onList, onNone) => {
      if (app.missing) onNone(true);
      else {
        heard.set(onList, onNone);
        onList(app.fixes);
      }
      return () => heard.delete(onList);
    },
    list: async () => {
      app.asked += 1;
      if (hooks.list) return await hooks.list();
      if (!app.reachable) throw new Error("offline");
      return app.fixes;
    },
    tell: async (one, outcome) => {
      await hooks.tell?.();
      if (!app.reachable) return null;
      const taken = take(one, outcome);
      return app.deaf ? null : taken;
    },
  };
  return {
    place: { merges },
    app,
    hooks,
    told,
    reports,
    kept,
    take,
    watching: () => heard.size,
    list,
    /** Its list is another by now, and the subscription hasn't heard. */
    quietly: enter,
    /** It serves no list any more (a 404), or none that came through. */
    none: (missing: boolean) => {
      for (const one of heard.values()) one(missing);
    },
  };
}
