// What Wake asks GitHub about a dependency update, beside what it asks about
// any pull request (github.ts): each check by its name, what the change
// brings and how far it is behind, and to bring it up to date. With the
// owner's gh sign-in, from Wake's own process.
import type { LiveFix } from "../contract-merge";
import { asksFor, type Check, checksAt, repositoryIn } from "./checks";
import type { Changed } from "./files/judge-files";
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
  /** Against `base`, the commit the default branch is at. */
  change(fix: LiveFix, base: string): Promise<Change>;
  /** Whether there is a file in its newest commit. */
  has(fix: LiveFix, path: string): Promise<boolean>;
  /** Both sides of one file. */
  file(fix: LiveFix, from: string, path: string): Promise<Changed>;
  /** Asks GitHub to merge the base into the pull request's branch, as its own button does. It does so later. */
  refresh(fix: LiveFix): Promise<void>;
  /** Whether `head` is what GitHub itself made of that: a commit that `base` has, merged into the listed one. */
  isRefreshed(fix: LiveFix, head: string, base: string): Promise<boolean>;
};

/** The files GitHub names in one comparison, at most: with as many there may be more. */
const MOST_FILES = 300;

/** A number of commits. */
function countOf(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new NoAnswer("GitHub didn't say how the two commits differ");
  }
  return v;
}

function changeOf(answer: unknown): Change {
  const compared = record(answer);
  const behind = countOf(compared.behind_by);
  const total = countOf(compared.total_commits);
  const files = list(compared.files).map((v) => {
    const one = record(v);
    return { path: text(one.filename), status: text(one.status) };
  });
  const commits = list(compared.commits);
  // Not all of them in the answer: how often it was brought up to date can't be told.
  if (files.length >= MOST_FILES || total !== commits.length) throw new TooMany();
  const refreshed = commits.filter((one) => parentsOf(one).length > 1).length;
  return { behind, from: commitId(record(compared.merge_base_commit).sha), refreshed, files };
}

const parentsOf = (commit: unknown): string[] =>
  list(record(commit).parents).map((one) => commitId(record(one).sha));

/** More files or commits than GitHub lists: no dependency update, whatever they are. */
export class TooMany extends Error {}

const pathOf = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** What a file is at both commits: its contents alone don't say that it is a link, or that it may be run. */
const KINDS = `query($owner: String!, $name: String!, $from: GitObjectID!, $head: GitObjectID!, $path: String!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    from: object(oid: $from) { ... on Commit { file(path: $path) { mode type } } }
    head: object(oid: $head) { ... on Commit { file(path: $path) { mode type } } }
  }
}`;
const PLAIN = 0o100644;
const RUNS = 0o100755;

function isPlain(answer: unknown): boolean {
  const both = record(repositoryIn(answer));
  const [was, is] = [both.from, both.head].map((commit) => {
    const { mode, type } = record(record(commit).file);
    if (typeof mode !== "number") throw new Unread();
    return text(type) === "blob" ? mode : null;
  });
  return (was === PLAIN && is === PLAIN) || (was === RUNS && (is === PLAIN || is === RUNS));
}

/** By its expression: GitHub answers a `file` that isn't there with an error, and gh takes that for no answer. */
const IS_THERE = `query($owner: String!, $name: String!, $head: GitObjectID!, $file: String!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    head: object(oid: $head) { oid }
    file: object(expression: $file) { oid }
  }
}`;

/** GitHub couldn't look at a signature just then, which says nothing about it. */
const UNSEEN = ["gpgverify_unavailable", "gpgverify_error"];
function isSigned(verification: unknown): boolean {
  const { verified, reason } = record(verification);
  if (typeof verified !== "boolean" || UNSEEN.includes(text(reason))) {
    throw new NoAnswer("GitHub didn't say who signed its newest commit");
  }
  return verified;
}

export function githubUpdates(gh: Gh): GitHubUpdates {
  const ask = askWith(gh);
  const compare = (fix: LiveFix, base: string, head: string) =>
    ask([...HOST, `repos/${fix.repo}/compare/${commitId(base)}...${commitId(head)}`]);
  return {
    checks: (fix) => checksAt(gh, fix),
    change: async (fix, base) => {
      const done = await compare(fix, base, fix.head);
      return reading(() => changeOf(jsonOf(done)));
    },
    has: async (fix, path) => {
      const its = asksFor(fix.repo, { head: fix.head, file: `${fix.head}:${path}` });
      const done = await ask(["graphql", ...HOST, "-f", `query=${IS_THERE}`, ...its]);
      return reading(() => {
        const { head, file } = record(repositoryIn(jsonOf(done)));
        // Without the commit, a file that isn't there says nothing.
        commitId(record(head).oid);
        return orNull(file, (one) => commitId(record(one).oid)) !== null;
      });
    },
    file: async (fix, from, path) => {
      const at = async (commit: string): Promise<string> => {
        const raw = ["-H", "Accept: application/vnd.github.raw+json"];
        const where = `repos/${fix.repo}/contents/${pathOf(path)}?ref=${commit}`;
        return (await ask([...HOST, ...raw, where])).stdout.toString("utf8");
      };
      const its = asksFor(fix.repo, { from, head: fix.head, path });
      const kinds = await ask(["graphql", ...HOST, "-f", `query=${KINDS}`, ...its]);
      const plain = reading(() => isPlain(jsonOf(kinds)));
      return { path, before: await at(from), after: await at(fix.head), isPlain: plain };
    },
    refresh: async (fix) => {
      await ask([
        ...[...HOST, "--method", "PUT", `repos/${fix.repo}/pulls/${fix.pull}/update-branch`],
        // Refused when the branch has moved since: then it isn't the commit Wake judged.
        ...["-f", `expected_head_sha=${fix.head}`],
      ]);
    },
    isRefreshed: async (fix, head, base) => {
      const done = await ask([...HOST, `repos/${fix.repo}/commits/${commitId(head)}`]);
      const { by, parents } = reading(() => {
        const made = record(jsonOf(done));
        // Signed by GitHub, so nobody made it elsewhere and pushed it.
        const signed = isSigned(record(made.commit).verification);
        const by = orNull(made.committer, (one) => record(one).login);
        return { by: signed ? by : null, parents: parentsOf(made) };
      });
      const [from, brought] = parents;
      if (by !== "web-flow" || parents.length !== 2 || from !== fix.head || !brought) return false;
      const compared = await compare(fix, base, brought);
      // Nothing in it that the base hasn't.
      return reading(() => countOf(record(jsonOf(compared)).ahead_by)) === 0;
    },
  };
}
