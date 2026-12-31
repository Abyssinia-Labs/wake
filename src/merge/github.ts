// The two things Wake asks GitHub about a live fix: how its pull request
// stands, and to merge it at exactly one commit. Both with the gh sign-in of
// the machine's owner, from Wake's own process: no run gets here (fence.ts,
// run-tools.ts).
import { cleanEnv, lastLine, type Spawned, spawn } from "../clean-git";
import { isCommit, isRecord } from "../contract";
import type { LiveFix } from "../contract-merge";
import type { Method, Pull } from "./judge";

/** GitHub couldn't be asked, or gave no answer: nothing is known, so nothing is decided. */
export class NoAnswer extends Error {
  constructor(why: string) {
    super(why || "GitHub gave no answer");
    this.name = "NoAnswer";
  }
}

/** What came of a merge call that didn't say "merged". `unsure`: it may have been done all the same. */
export type Merged = { commit: string } | { refused: "rights" | "rules" | "unsure"; says: string };

export type GitHub = {
  /** Null when this machine's sign-in can't see it; throws NoAnswer when it couldn't be asked. */
  look(fix: LiveFix): Promise<Pull | null>;
  /** Never throws. */
  merge(fix: LiveFix, method: Method): Promise<Merged>;
};

/** Runs gh with these arguments; null when it isn't installed. */
export type Gh = (args: string[]) => Promise<Spawned | null>;

export const ghIn =
  (cwd: string): Gh =>
  async (args) => {
    const gh = Bun.which("gh");
    if (!gh) return null;
    const xdg = process.env.XDG_CONFIG_HOME;
    const env = cleanEnv({ path: process.env.PATH ?? "/usr/bin:/bin", ...(xdg ? { xdg } : {}) });
    return await spawn([gh, ...args], { cwd, env });
  };

// A repository that was renamed is another one: it isn't the one that was allowed.
const QUERY = `query($owner: String!, $name: String!, $pull: Int!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    nameWithOwner isArchived viewerPermission
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    defaultBranchRef { name }
    pullRequest(number: $pull) {
      state isDraft headRefOid headRefName baseRefName reviewDecision
      mergeStateStatus isInMergeQueue isMergeQueueEnabled
      headRepository { nameWithOwner }
      mergeCommit { oid }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      baseRef {
        branchProtectionRule { requiresLinearHistory }
        rules(first: 100) {
          totalCount
          nodes { type parameters { ... on PullRequestParameters { allowedMergeMethods } } }
        }
      }
    }
  }
}`;

/** Thrown while an answer is read, and caught there: a part of GitHub's answer isn't there, or isn't what it should be. */
export class Unread extends Error {}

// Each reads one field in its one expected shape. A field that is missing is
// never a "none": only GitHub's own null is, where it means that.
type Fields = Record<string, unknown>;
export function record(v: unknown): Fields {
  if (!isRecord(v)) throw new Unread();
  return v;
}
export function text(v: unknown): string {
  if (typeof v !== "string" || v === "") throw new Unread();
  return v;
}
function flag(v: unknown): boolean {
  if (typeof v !== "boolean") throw new Unread();
  return v;
}
export function commitId(v: unknown): string {
  if (!isCommit(v)) throw new Unread();
  return v;
}
export function list(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw new Unread();
  return v;
}
function oneOf<T extends string>(known: readonly T[], v: unknown): T {
  const found = known.find((one) => one === v);
  if (!found) throw new Unread();
  return found;
}
export const orNull = <T>(v: unknown, read: (v: unknown) => T): T | null =>
  v === null ? null : read(v);

const STATES = ["OPEN", "CLOSED", "MERGED"] as const;
const REVIEWS = ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"] as const;
const CHECKS = ["EXPECTED", "ERROR", "FAILURE", "PENDING", "SUCCESS"] as const;
const STANDINGS = [
  ...(["DIRTY", "UNKNOWN", "BLOCKED", "BEHIND"] as const),
  ...(["DRAFT", "UNSTABLE", "HAS_HOOKS", "CLEAN"] as const),
];
const METHODS = ["MERGE", "SQUASH", "REBASE"] as const;

/**
 * The kinds of rule that don't let Wake merge what it shouldn't: it reads what
 * the first four ask, and the others are about something else than this merge.
 * Any other kind, also one GitHub adds tomorrow, is one Wake can't judge.
 */
const KNOWN_RULES = new Set([
  ...["PULL_REQUEST", "REQUIRED_LINEAR_HISTORY", "REQUIRED_STATUS_CHECKS", "MERGE_QUEUE"],
  ...["CREATION", "DELETION", "NON_FAST_FORWARD", "BRANCH_NAME_PATTERN", "TAG_NAME_PATTERN"],
  "COPILOT_CODE_REVIEW",
]);

type Rule = { type: string; linear: boolean; only: string[] };
/** One rule of the branch: whether it asks for a linear history, and the methods it names, if it does. */
function ruleOf(v: unknown): Rule {
  const rule = record(v);
  const type = text(rule.type);
  const parameters = orNull(rule.parameters, record);
  const named = type === "PULL_REQUEST" ? list(record(parameters).allowedMergeMethods) : METHODS;
  return {
    type,
    linear: type === "REQUIRED_LINEAR_HISTORY",
    only: named.map((one) => oneOf(METHODS, one)),
  };
}

/**
 * The ways of merging nothing forbids, a merge commit first: it keeps the
 * very commit that is live in the default branch. The branch's rules are
 * read here, since GitHub doesn't hold an administrator to them.
 */
function waysOf(repository: Fields, base: unknown): Pick<Pull, "methods" | "unknownRule"> {
  const allowed: [Method, boolean][] = [
    ["merge", flag(repository.mergeCommitAllowed)],
    ["squash", flag(repository.squashMergeAllowed)],
    ["rebase", flag(repository.rebaseMergeAllowed)],
  ];
  const branch = orNull(base, record);
  // The base is gone: there is nothing to merge into.
  if (!branch) return { methods: [], unknownRule: null };
  const protection = orNull(branch.branchProtectionRule, record);
  const connection = record(branch.rules);
  const rules = list(connection.nodes).map(ruleOf);
  // One more than fits in the answer could be the one that forbids it.
  if (connection.totalCount !== rules.length) throw new Unread();
  const linear =
    (protection !== null && flag(protection.requiresLinearHistory)) ||
    rules.some((rule) => rule.linear);
  const methods = allowed
    .filter(([method, on]) => on && !(method === "merge" && linear))
    .map(([method]) => method)
    .filter((method) => rules.every((rule) => rule.only.includes(method.toUpperCase())));
  const unknownRule = rules.find((rule) => !KNOWN_RULES.has(rule.type))?.type ?? null;
  return { methods, unknownRule };
}

function read(answer: unknown): Pull {
  // GitHub answers what it could, and says beside it what it couldn't.
  if (record(answer).errors !== undefined) throw new Unread();
  const repository = record(record(record(answer).data).repository);
  const pull = record(repository.pullRequest);
  const commits = list(record(pull.commits).nodes);
  if (commits.length !== 1) throw new Unread();
  const { statusCheckRollup } = record(record(commits[0]).commit);
  const permission = orNull(repository.viewerPermission, text);
  const state = oneOf(STATES, pull.state);
  const commit = orNull(pull.mergeCommit, (one) => commitId(record(one).oid));
  // Merged, and not as what: that isn't known yet.
  if (state === "MERGED" && !commit) throw new Unread();
  const [inQueue, hasQueue] = [flag(pull.isInMergeQueue), flag(pull.isMergeQueueEnabled)];
  return {
    repo: text(repository.nameWithOwner),
    defaultBranch: text(record(repository.defaultBranchRef).name),
    archived: flag(repository.isArchived),
    mayWrite: ["ADMIN", "MAINTAIN", "WRITE"].some((one) => one === permission),
    // How it may be merged matters only while it still can be.
    ...(state === "OPEN" ? waysOf(repository, pull.baseRef) : { methods: [], unknownRule: null }),
    state,
    draft: flag(pull.isDraft),
    head: commitId(pull.headRefOid),
    branch: text(pull.headRefName),
    base: text(pull.baseRefName),
    from: orNull(pull.headRepository, (one) => text(record(one).nameWithOwner)),
    commit,
    status: oneOf(STANDINGS, pull.mergeStateStatus),
    review: orNull(pull.reviewDecision, (one) => oneOf(REVIEWS, one)),
    queue: inQueue || hasQueue,
    checks: orNull(statusCheckRollup, (one) => oneOf(CHECKS, record(one).state)),
  };
}

/** The answer to QUERY as a Pull; null for one with a part missing or unknown, which is no answer. */
export function pullOf(answer: unknown): Pull | null {
  try {
    return read(answer);
  } catch (error) {
    if (error instanceof Unread) return null;
    throw error;
  }
}

export function jsonOf(done: Spawned): unknown {
  try {
    return JSON.parse(done.stdout.toString("utf8"));
  } catch {
    return null;
  }
}

/** gh's exit code when nobody is signed in. */
const SIGNED_OUT = 4;
const LIMITED = /rate limit/i;
const statusOf = (done: Spawned): number =>
  Number(done.stderr.match(/\(HTTP (\d{3})\)/)?.[1] ?? Number.NaN);

/** Whether GitHub, or gh for it, said that this sign-in may not see it. */
function unseen(done: Spawned, answer: unknown): boolean {
  if (LIMITED.test(done.stderr)) return false;
  if (done.code === SIGNED_OUT || [401, 403, 404].includes(statusOf(done))) return true;
  const errors = isRecord(answer) ? answer.errors : null;
  const kinds = (Array.isArray(errors) ? errors : []).map((one) => isRecord(one) && one.type);
  return kinds.some((one) => one === "NOT_FOUND" || one === "FORBIDDEN");
}

export const HOST = ["--hostname", "github.com"];

export function github(gh: Gh): GitHub {
  return {
    look: async (fix) => {
      const [owner = "", name = ""] = fix.repo.split("/");
      const asked = ["-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `pull=${fix.pull}`];
      const done = await gh(["api", "graphql", ...HOST, "-f", `query=${QUERY}`, ...asked]);
      if (!done) return null;
      const answer = jsonOf(done);
      if (done.code !== 0) {
        if (unseen(done, answer)) return null;
        throw new NoAnswer(lastLine(done.stderr));
      }
      const pull = pullOf(answer);
      if (!pull) throw new NoAnswer("GitHub's answer has a part missing that Wake goes by");
      return pull;
    },
    merge: async (fix, method) => {
      try {
        const done = await gh([
          ...["api", ...HOST, "--method", "PUT", `repos/${fix.repo}/pulls/${fix.pull}/merge`],
          // GitHub refuses when the branch has moved since: it is this commit or nothing.
          ...["-f", `sha=${fix.head}`, "-f", `merge_method=${method}`],
        ]);
        if (!done) return { refused: "rights", says: "gh isn't installed" };
        const answer = jsonOf(done);
        if (done.code === 0 && isRecord(answer) && answer.merged === true && isCommit(answer.sha)) {
          return { commit: answer.sha };
        }
        const says = lastLine(done.stderr) || "GitHub didn't say that it merged it";
        const status = statusOf(done);
        if (LIMITED.test(says)) return { refused: "unsure", says };
        if (done.code === SIGNED_OUT || [401, 403, 404].includes(status)) {
          return { refused: "rights", says };
        }
        return { refused: [405, 409, 422].includes(status) ? "rules" : "unsure", says };
      } catch (error) {
        return { refused: "unsure", says: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
