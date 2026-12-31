// Who reports the checks that an owner names for dependency updates
// (commands/merge-updates.ts): looked up once, as they are named, and kept
// with them. After that a check of the same name from anybody else counts
// for nothing (checks.ts).
import type { NamedCheck, Source } from "../consent";
import { asksFor, CHECKS, type Check, checksOf, repositoryIn } from "./checks";
import { askWith, flag, type Gh, HOST, jsonOf, list, reading, record, text } from "./gh";

/** Pull requests looked through, the newest ones first. */
const LOOKED = 10;

const NEWEST = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name, followRenames: false) {
    defaultBranchRef { name }
    pullRequests(first: 30, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { baseRefName isCrossRepository commits(last: 1) { nodes { commit { ${CHECKS} } } } }
    }
  }
}`;

/** The checks of the newest pull requests from the repository itself into its default branch. */
function newestOf(answer: unknown): Check[][] {
  const repository = record(repositoryIn(answer));
  const base = text(record(repository.defaultBranchRef).name);
  return list(record(repository.pullRequests).nodes)
    .map(record)
    .filter((one) => !flag(one.isCrossRepository) && one.baseRefName === base)
    .slice(0, LOOKED)
    .map((one) => list(record(one.commits).nodes).flatMap((v) => checksOf(record(v).commit)));
}

function sourceOf(name: string, repo: string, pulls: Check[][]): Source {
  const its = pulls
    .map((checks) => checks.filter((one) => one.name === name && one.state !== "skipped"))
    .find((checks) => checks.length > 0);
  if (!its) {
    throw new Error(
      `No check named "${name}" ran on the last pull requests into ${repo}'s default branch. Name it as a pull request there shows it.`,
    );
  }
  const [from, ...more] = new Map(its.map((one) => [one.from?.id, one.from])).values();
  if (!from) throw new Error(`GitHub doesn't say who reports "${name}" in ${repo}.`);
  if (more.length > 0) {
    throw new Error(
      `More than one reports a check named "${name}" in ${repo} (${its.map((one) => one.from?.name ?? "unknown").join("; ")}), so Wake can't tell which has to pass.`,
    );
  }
  return from;
}

/** Each check with who reports it now; throws when that isn't one alone, or GitHub doesn't answer. */
export async function namedChecks(
  gh: Gh,
  repo: string,
  names: readonly string[],
): Promise<NamedCheck[]> {
  const done = await askWith(gh)(["graphql", ...HOST, "-f", `query=${NEWEST}`, ...asksFor(repo)]);
  const pulls = reading(() => newestOf(jsonOf(done)));
  return names.map((name) => ({ name, from: sourceOf(name, repo, pulls) }));
}
