// Whether a live fix may be merged, from what GitHub says about its pull
// request and nothing the app says alone. Pure, so each refusal is tested
// without GitHub. The order matters: a merge that is made comes first, then
// whose the pull request is, then how it stands.
import { isFixBranch, type LiveFix, type MergeOutcome } from "../contract-merge";

export type Method = "merge" | "squash" | "rebase";

/** A pull request and its repository, as GitHub has them (github.ts). */
export type Pull = {
  repo: string;
  defaultBranch: string;
  /** The commit the default branch is at: a tag or another branch can have its name. */
  defaultHead: string;
  archived: boolean;
  /** Whether the sign-in here may write to the repository. */
  mayWrite: boolean;
  /** The ways of merging that the repository and its branch's rules both allow. */
  methods: Method[];
  /** A kind of rule on the branch that Wake doesn't know, so it can't tell what that asks. */
  unknownRule: string | null;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  head: string;
  branch: string;
  base: string;
  /** The repository the branch is in; null when it is gone. */
  from: string | null;
  /** What the merge made, once there is one. */
  commit: string | null;
  /** GitHub's `mergeStateStatus`. */
  status: string;
  review: string | null;
  queue: boolean;
  /** How its last commit's checks stand together; null when it has none. */
  checks: string | null;
};

export type Judged =
  | { outcome: MergeOutcome }
  | { merge: Method }
  /** Not decided yet, by checks that run or by GitHub itself. */
  | { wait: "checks" | "github" }
  /** Can't be told: the branch has a rule of this kind. */
  | { rule: string };

const no = (why: Extract<MergeOutcome, { merged: false }>["why"]): Judged => ({
  outcome: { merged: false, why },
});

/** `seen` is null when this machine's sign-in can't see the pull request. */
export function judge(fix: LiveFix, seen: Pull | null): Judged {
  if (!seen) return no("rights");
  // Merged at this head, by a person or another machine of its owner: done,
  // whatever the default branch or the fix's own branch has become since.
  const merged = seen.state === "MERGED" && seen.head === fix.head && seen.base === fix.base;
  if (merged && seen.repo.toLowerCase() === fix.repo) {
    return seen.commit ? { outcome: { merged: true, commit: seen.commit } } : { wait: "github" };
  }
  const its =
    // An update never passes for a fix, nor a fix for an update: each has its own consent.
    isFixBranch(fix.branch) === (fix.rule !== "update") &&
    seen.repo.toLowerCase() === fix.repo &&
    seen.from?.toLowerCase() === fix.repo &&
    seen.branch === fix.branch &&
    seen.base === fix.base &&
    seen.base === seen.defaultBranch &&
    seen.branch !== seen.defaultBranch;
  if (!its) return no("branch");
  if (seen.state === "MERGED") return no("head");
  if (seen.state === "CLOSED") return no("closed");
  if (seen.head !== fix.head) return no("head");
  if (seen.archived || !seen.mayWrite) return no("rights");
  return standing(seen);
}

/**
 * Whether nothing on GitHub holds it. Asked here and not left to the merge
 * call: for an administrator, GitHub makes the merge past a failed check or a
 * missing review without a word.
 */
function standing(seen: Pull): Judged {
  if (seen.status === "DIRTY") return no("conflict");
  if (seen.draft || seen.queue) return no("checks");
  if (seen.review === "CHANGES_REQUESTED" || seen.review === "REVIEW_REQUIRED") return no("checks");
  if (seen.checks === "PENDING" || seen.checks === "EXPECTED") return { wait: "checks" };
  // One that failed counts whether or not GitHub requires it.
  if (seen.checks !== null && seen.checks !== "SUCCESS") return no("checks");
  if (seen.status === "UNKNOWN") return { wait: "github" };
  // Before GitHub's own word: what such a rule holds today it may let go tomorrow.
  if (seen.unknownRule) return { rule: seen.unknownRule };
  if (seen.status !== "CLEAN" && seen.status !== "HAS_HOOKS") return no("checks");
  const [method] = seen.methods;
  return method ? { merge: method } : no("checks");
}
