// What Wake asks GitHub about a dependency update, beside what it asks about
// any pull request (github.ts): each check by its name, what the change
// brings and how far it is behind, and to bring it up to date. With the
// owner's gh sign-in, from Wake's own process.
import { lastLine, type Spawned } from "../clean-git";
import type { LiveFix } from "../contract-merge";
import {
  commitId,
  type Gh,
  HOST,
  jsonOf,
  list,
  NoAnswer,
  orNull,
  record,
  text,
  Unread,
} from "./github";
import type { Changed } from "./update-diff";

/** One check of a commit, by the name its pull request shows. */
export type Check = { name: string; state: "passed" | "failed" | "runs" | "skipped" };
/** What a pull request's head has that its base hasn't, and how many commits it lacks of it. */
export type Change = {
  behind: number;
  /** The commit both come from: what the change is measured against. */
  from: string;
  /** How often the base was merged into it, by whomever. */
  refreshed: number;
  files: { path: string; status: string }[];
};

/** Each throws NoAnswer when GitHub didn't say. */
export type GitHubUpdates = {
  checks(fix: LiveFix): Promise<Check[]>;
  change(fix: LiveFix): Promise<Change>;
  /** Both sides of one changed file. */
  file(fix: LiveFix, from: string, path: string): Promise<Changed>;
  /** Asks GitHub to merge the base into the pull request's branch, as its own button does. It does so later. */
  refresh(fix: LiveFix): Promise<void>;
  /** Whether `head` is what GitHub itself made of that: the base merged into the listed commit. */
  isRefreshed(fix: LiveFix, head: string): Promise<boolean>;
};

const CHECKS = `query($owner: String!, $name: String!, $head: GitObjectID!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    object(oid: $head) {
      ... on Commit {
        statusCheckRollup {
          contexts(first: 100) {
            totalCount
            nodes {
              __typename
              ... on CheckRun { name status conclusion }
              ... on StatusContext { context state }
            }
          }
        }
      }
    }
  }
}`;

/** Skipped, or stopped for a newer run of the same: it says nothing either way. */
const NOTHING_SAID = ["SKIPPED", "NEUTRAL", "CANCELLED", "STALE"];

function checkOf(v: unknown): Check {
  const one = record(v);
  const kind = text(one.__typename);
  if (kind === "StatusContext") {
    const state = text(one.state);
    const runs = state === "PENDING" || state === "EXPECTED";
    return {
      name: text(one.context),
      state: state === "SUCCESS" ? "passed" : runs ? "runs" : "failed",
    };
  }
  if (kind !== "CheckRun") throw new NoAnswer("GitHub named a kind of check Wake doesn't know");
  const name = text(one.name);
  if (text(one.status) !== "COMPLETED") return { name, state: "runs" };
  const ended = text(one.conclusion);
  if (ended === "SUCCESS") return { name, state: "passed" };
  return { name, state: NOTHING_SAID.includes(ended) ? "skipped" : "failed" };
}

/** The files GitHub names in one comparison, at most: with as many there may be more. */
const MOST_FILES = 300;

function changeOf(answer: unknown): Change {
  const compared = record(answer);
  const { behind_by: behind } = compared;
  const files = list(compared.files).map((v) => {
    const one = record(v);
    return { path: text(one.filename), status: text(one.status) };
  });
  if (typeof behind !== "number" || !Number.isSafeInteger(behind) || behind < 0) {
    throw new NoAnswer("GitHub didn't say how far it is behind");
  }
  const commits = list(compared.commits);
  // Not all of them in the answer: how often it was brought up to date can't be told.
  if (files.length >= MOST_FILES || compared.total_commits !== commits.length) throw new TooMany();
  const refreshed = commits.filter((one) => parentsOf(one).length > 1).length;
  return { behind, from: commitId(record(compared.merge_base_commit).sha), refreshed, files };
}

const parentsOf = (commit: unknown): string[] =>
  list(record(commit).parents).map((one) => commitId(record(one).sha));

/** More files or commits than GitHub lists: no dependency update, whatever they are. */
export class TooMany extends Error {}

const pathOf = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

export function githubUpdates(gh: Gh): GitHubUpdates {
  const ask = async (args: string[]): Promise<Spawned> => {
    const done = await gh(["api", ...args]);
    if (!done) throw new NoAnswer("gh isn't installed");
    if (done.code !== 0) throw new NoAnswer(lastLine(done.stderr));
    return done;
  };
  /** An answer with a part missing is none. */
  const read = <T>(of: () => T): T => {
    try {
      return of();
    } catch (error) {
      if (!(error instanceof Unread)) throw error;
      throw new NoAnswer("GitHub's answer has a part missing that Wake goes by");
    }
  };
  return {
    checks: async (fix) => {
      const [owner = "", name = ""] = fix.repo.split("/");
      const asked = ["-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `head=${fix.head}`];
      const done = await ask(["graphql", ...HOST, "-f", `query=${CHECKS}`, ...asked]);
      return read(() => {
        const answer = record(jsonOf(done));
        if (answer.errors !== undefined)
          throw new NoAnswer("GitHub couldn't say how its checks stand");
        const commit = record(record(record(answer.data).repository).object);
        const contexts = orNull(commit.statusCheckRollup, (one) => record(record(one).contexts));
        if (!contexts) return [];
        const checks = list(contexts.nodes).map(checkOf);
        // One more than fits in the answer could be the one that failed.
        if (contexts.totalCount !== checks.length)
          throw new NoAnswer("it has more than 100 checks");
        return checks;
      });
    },
    change: async (fix) => {
      const range = `${encodeURIComponent(fix.base)}...${fix.head}`;
      const done = await ask([...HOST, `repos/${fix.repo}/compare/${range}`]);
      return read(() => changeOf(jsonOf(done)));
    },
    file: async (fix, from, path) => {
      const at = async (commit: string): Promise<string> => {
        const raw = ["-H", "Accept: application/vnd.github.raw+json"];
        const where = `repos/${fix.repo}/contents/${pathOf(path)}?ref=${commit}`;
        return (await ask([...HOST, ...raw, where])).stdout.toString("utf8");
      };
      return { path, before: await at(from), after: await at(fix.head) };
    },
    refresh: async (fix) => {
      await ask([
        ...[...HOST, "--method", "PUT", `repos/${fix.repo}/pulls/${fix.pull}/update-branch`],
        // Refused when the branch has moved since: then it isn't the commit Wake judged.
        ...["-f", `expected_head_sha=${fix.head}`],
      ]);
    },
    isRefreshed: async (fix, head) => {
      const done = await ask([...HOST, `repos/${fix.repo}/commits/${commitId(head)}`]);
      const { by, parents } = read(() => {
        const made = record(jsonOf(done));
        // Signed by GitHub, so nobody made it elsewhere and pushed it.
        const { verified } = record(record(made.commit).verification);
        const by = orNull(made.committer, (one) => record(one).login);
        return { by: verified === true ? by : null, parents: parentsOf(made) };
      });
      const [from, brought] = parents;
      if (by !== "web-flow" || parents.length !== 2 || from !== fix.head || !brought) return false;
      const range = `${encodeURIComponent(fix.base)}...${brought}`;
      const compared = await ask([...HOST, `repos/${fix.repo}/compare/${range}`]);
      // Nothing in it that the base hasn't.
      return read(() => record(jsonOf(compared)).ahead_by) === 0;
    },
  };
}
