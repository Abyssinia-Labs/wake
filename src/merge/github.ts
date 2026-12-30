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
          nodes { type parameters { ... on PullRequestParameters { allowedMergeMethods } } }
        }
      }
    }
  }
}`;

type Fields = Record<string, unknown>;
const at = (v: unknown, name: string): unknown => (isRecord(v) ? v[name] : undefined);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const listed = (v: unknown): unknown[] => {
  const nodes = at(v, "nodes");
  return Array.isArray(nodes) ? nodes : [];
};

/**
 * The ways of merging nothing forbids, a merge commit first: it keeps the
 * very commit that is live in the default branch. The branch's rules are
 * read here, since GitHub doesn't hold an administrator to them.
 */
function methodsOf(repository: Fields, base: unknown): Method[] {
  const rules = listed(at(base, "rules"));
  const linear =
    at(at(base, "branchProtectionRule"), "requiresLinearHistory") === true ||
    rules.some((rule) => at(rule, "type") === "REQUIRED_LINEAR_HISTORY");
  const lists = rules
    .map((rule) => at(at(rule, "parameters"), "allowedMergeMethods"))
    .filter((one): one is unknown[] => Array.isArray(one));
  const all: [Method, unknown][] = [
    ["merge", repository.mergeCommitAllowed === true && !linear],
    ["squash", repository.squashMergeAllowed],
    ["rebase", repository.rebaseMergeAllowed],
  ];
  return all
    .filter(([method, allowed]) => {
      return allowed === true && lists.every((list) => list.includes(method.toUpperCase()));
    })
    .map(([method]) => method);
}

/** The answer to QUERY as a Pull; null for one with a field missing, which is no answer. */
export function pullOf(answer: unknown): Pull | null {
  const repository = at(at(answer, "data"), "repository");
  const pull = at(repository, "pullRequest");
  if (!isRecord(repository) || !isRecord(pull)) return null;
  const { state } = pull;
  const repo = text(repository.nameWithOwner);
  const defaultBranch = text(at(repository.defaultBranchRef, "name"));
  const [head, branch, base] = [pull.headRefOid, pull.headRefName, pull.baseRefName].map(text);
  const status = text(pull.mergeStateStatus);
  if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED") return null;
  if (!repo || !defaultBranch || !head || !branch || !base || !status) return null;
  const commit = at(pull.mergeCommit, "oid");
  const [last] = listed(pull.commits);
  return {
    repo,
    defaultBranch,
    archived: repository.isArchived !== false,
    mayWrite: ["ADMIN", "MAINTAIN", "WRITE"].includes(String(repository.viewerPermission)),
    methods: methodsOf(repository, pull.baseRef),
    state,
    draft: pull.isDraft !== false,
    head,
    branch,
    base,
    from: text(at(pull.headRepository, "nameWithOwner")),
    commit: isCommit(commit) ? commit : null,
    status,
    review: text(pull.reviewDecision),
    queue: pull.isInMergeQueue !== false || pull.isMergeQueueEnabled !== false,
    checks: text(at(at(at(last, "commit"), "statusCheckRollup"), "state")),
  };
}

function jsonOf(done: Spawned): unknown {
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
  const errors = at(answer, "errors");
  const kinds = (Array.isArray(errors) ? errors : []).map((one) => at(one, "type"));
  return kinds.some((one) => one === "NOT_FOUND" || one === "FORBIDDEN");
}

const HOST = ["--hostname", "github.com"];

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
      if (!pull) throw new NoAnswer("GitHub's answer has something missing");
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
        const commit = at(answer, "sha");
        if (done.code === 0 && at(answer, "merged") === true && isCommit(commit)) return { commit };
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
