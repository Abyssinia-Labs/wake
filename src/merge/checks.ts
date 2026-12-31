// The checks of a commit, each by its name and by who reported it: anybody who
// may write to a repository can report a check there under any name.
import type { NamedCheck, Source } from "../consent";
import type { LiveFix } from "../contract-merge";
import {
  askWith,
  commitId,
  type Gh,
  HOST,
  jsonOf,
  list,
  NoAnswer,
  orNull,
  reading,
  record,
  text,
  Unread,
} from "./gh";

/**
 * `from` is null where GitHub doesn't say who reported it, `at` when it ended
 * or, while it runs, 0. `skipped` says nothing either way, and `cancelled` that
 * nobody waited for what it would have said.
 */
export type Check = {
  name: string;
  state: "passed" | "failed" | "runs" | "skipped" | "cancelled";
  from: Source | null;
  at: number;
};

/** What to ask of a commit for `checksOf`. */
export const CHECKS = `statusCheckRollup {
  contexts(first: 100) {
    totalCount
    nodes {
      __typename
      ... on CheckRun {
        name status conclusion completedAt
        checkSuite { app { databaseId name } workflowRun { workflow { databaseId name } } }
      }
      ... on StatusContext { context state createdAt creator { login } }
    }
  }
}`;

/** How a check ended, where it didn't fail. */
const ENDED: Record<string, Check["state"]> = {
  SUCCESS: "passed",
  ...{ SKIPPED: "skipped", NEUTRAL: "skipped" },
  // Stopped, for a newer run of the same or by hand.
  ...{ CANCELLED: "cancelled", STALE: "cancelled" },
};

const timeOf = (v: unknown): number => {
  const at = Date.parse(text(v));
  if (Number.isNaN(at)) throw new Unread();
  return at;
};
const numberOf = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Unread();
  return v;
};

/** The app, and the workflow where it is GitHub's own Actions: every workflow of a repository is one app's. */
function reporterOf(suite: unknown): Source | null {
  const { app, workflowRun } = record(suite);
  const its = orNull(app, (v) => ({
    id: numberOf(record(v).databaseId),
    name: text(record(v).name),
  }));
  const flow = orNull(workflowRun, (v) => record(record(v).workflow));
  if (!its) return null;
  if (!flow) return { id: `app:${its.id}`, name: its.name };
  const id = `app:${its.id}/workflow:${numberOf(flow.databaseId)}`;
  return { id, name: `${text(flow.name)}, ${its.name}` };
}

function checkOf(v: unknown): Check {
  const one = record(v);
  const kind = text(one.__typename);
  if (kind === "StatusContext") {
    const state = text(one.state);
    const runs = state === "PENDING" || state === "EXPECTED";
    const login = orNull(one.creator, (by) => text(record(by).login));
    return {
      name: text(one.context),
      state: state === "SUCCESS" ? "passed" : runs ? "runs" : "failed",
      from: login === null ? null : { id: `status:${login}`, name: login },
      at: timeOf(one.createdAt),
    };
  }
  if (kind !== "CheckRun") throw new NoAnswer("GitHub named a kind of check Wake doesn't know");
  const its = { name: text(one.name), from: reporterOf(one.checkSuite) };
  if (text(one.status) !== "COMPLETED") return { ...its, state: "runs", at: 0 };
  return { ...its, state: ENDED[text(one.conclusion)] ?? "failed", at: timeOf(one.completedAt) };
}

/** All checks of a commit asked for with CHECKS. */
export function checksOf(commit: unknown): Check[] {
  const { statusCheckRollup } = record(commit);
  const contexts = orNull(statusCheckRollup, (one) => record(record(one).contexts));
  if (!contexts) return [];
  const checks = list(contexts.nodes).map(checkOf);
  // One more than fits in the answer could be the one that failed.
  if (contexts.totalCount !== checks.length) throw new NoAnswer("it has more than 100 checks");
  return checks;
}

const OF_COMMIT = `query($owner: String!, $name: String!, $head: GitObjectID!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    object(oid: $head) { ... on Commit { ${CHECKS} } }
  }
}`;

/** The repository's part of an answer to a query. */
export const repositoryIn = (answer: unknown): unknown => {
  // GitHub answers what it could, and says beside it what it couldn't.
  if (record(answer).errors !== undefined) throw new Unread();
  return record(record(answer).data).repository;
};
export const asksFor = (repo: string, more: Record<string, string> = {}): string[] => {
  const [owner = "", name = ""] = repo.split("/");
  return Object.entries({ owner, name, ...more }).flatMap(([key, v]) => ["-f", `${key}=${v}`]);
};

export async function checksAt(gh: Gh, { repo, head }: LiveFix): Promise<Check[]> {
  const asked = asksFor(repo, { head: commitId(head) });
  const done = await askWith(gh)(["graphql", ...HOST, "-f", `query=${OF_COMMIT}`, ...asked]);
  return reading(() => checksOf(record(repositoryIn(jsonOf(done))).object));
}

/**
 * How the checks stand, as GitHub's own words for all of them together.
 * GitHub's word itself won't do: one run that was stopped for a newer one
 * makes it a failure for good, and no check at all makes it nothing.
 */
export function standingOf(checks: readonly Check[], named: readonly NamedCheck[]): string {
  if (checks.some((one) => one.state === "runs")) return "PENDING";
  const sourceOf = (name: string) => named.find((one) => one.name === name)?.from.id;
  const isMended = (one: Check) => checks.some((other) => isMendedBy(one, other));
  const isNamed = (one: Check) => sourceOf(one.name) !== undefined && one.state !== "skipped";
  const holds = checks.some((one) =>
    // One the owner named never fails and passes, and nobody else reports it.
    isNamed(one)
      ? one.state === "failed" || sourceOf(one.name) !== one.from?.id
      : one.state === "failed" && !isMended(one),
  );
  if (holds) return "FAILURE";
  const hasPassed = ({ name }: NamedCheck) =>
    checks.some((one) => one.name === name && one.state === "passed");
  // One that isn't there yet may still come, and one that was stopped may be run again.
  const isWaited = checks.some(
    (one) => isNamed(one) && one.state === "cancelled" && !isMended(one),
  );
  return named.length === 0 || isWaited || !named.every(hasPassed) ? "PENDING" : "SUCCESS";
}

/** Run again since, by the same, and passed. */
const isMendedBy = (one: Check, other: Check): boolean =>
  other.state === "passed" &&
  other.name === one.name &&
  one.from !== null &&
  other.from?.id === one.from.id &&
  other.at > one.at;
