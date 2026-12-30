// The commits an incident names (the spec's "Incidents"): the version that
// broke, and the change a check reads. They came from an app, so before
// anything is made from one, origin must have it on a branch or as a tag, by
// a list Wake fetched itself just now into refs no run may write
// (run-guard.ts). The clone's own `refs/remotes` and tags prove nothing: the
// person or an earlier run can have put anything there. Wake never asks
// GitHub for a commit by its id either: that answers with a fork's too.
import { realpath } from "node:fs/promises";
import { isCommit } from "./contract";
import { Shareable } from "./errors";
import { type Exec, git, gitOk } from "./exec";
import { oneAtATime } from "./turns";
import { SAFE } from "./worktree";

/** Origin's branches and tags, as Wake's own last fetch saw them. */
export const ORIGIN = "refs/wake/origin";
export const ORIGIN_HEADS = `${ORIGIN}/heads/`;

/**
 * Fetches every branch and tag of origin into `ORIGIN`, and says which branch
 * is its default; or what `read` finds there, before the next fetch.
 */
export async function fetchOrigin(run: Exec, clone: string): Promise<{ defaultBranch: string }>;
export async function fetchOrigin<T>(
  run: Exec,
  clone: string,
  from: string,
  read: () => Promise<T>,
): Promise<T>;
export async function fetchOrigin<T>(
  run: Exec,
  clone: string,
  from = "origin",
  read?: () => Promise<T>,
): Promise<T | { defaultBranch: string }> {
  // Two runs in one clone would trip over each other's locks on the refs,
  // and they may name it by different paths.
  return await oneAtATime(`fetch ${await realpath(clone)}`, async () => {
    const heads = `+refs/heads/*:${ORIGIN_HEADS}*`;
    const tags = `+refs/tags/*:${ORIGIN}/tags/*`;
    // An empty refmap: the person's own refs/remotes and tags stay as they are.
    // A submodule's address is the change's to name, so Wake fetches none.
    const how = ["--quiet", "--prune", "--no-tags", "--refmap=", "--no-write-fetch-head"];
    how.push("--no-recurse-submodules");
    await git(run, [...SAFE, "fetch", ...how, from, heads, tags], clone);
    if (read) return await read();
    const head = await git(run, [...SAFE, "ls-remote", "--symref", "origin", "HEAD"], clone);
    const defaultBranch = head.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1];
    if (!defaultBranch) throw new Shareable("Wake couldn't tell origin's default branch.");
    return { defaultBranch };
  });
}

/** Refuses a commit that is on no branch and no tag of origin's, by the last `fetchOrigin`. */
export async function onOrigin(run: Exec, clone: string, commit: string): Promise<void> {
  if (!isCommit(commit)) throw new Shareable(NO_COMMIT);
  // The commit has to be that id itself: a clone with SHA-1 ids reads 64 hex
  // digits as a name, and somebody's tag of that name leads elsewhere.
  const found = await run(["git", "rev-parse", "--verify", "--quiet", `${commit}^{commit}`], {
    cwd: clone,
  });
  if (found.code === 0 && found.stdout.trim() === commit) {
    // Only what the fetch above wrote, and pruned: anything else under `ORIGIN` came from elsewhere.
    const fetched = [ORIGIN_HEADS, `${ORIGIN}/tags/`];
    // A ref that only names another is not what the fetch wrote either.
    const plain = "--format=%(if)%(symref)%(then)%(else)%(refname)%(end)";
    const has = ["for-each-ref", plain, "--contains", commit, ...fetched];
    if ((await git(run, has, clone)) !== "") return;
  }
  throw new Shareable(
    `${commit} isn't on a branch of origin, nor one of its tags, so Wake won't run on it.`,
  );
}

/**
 * The environment that keeps Wake's own git in an incident's run to what the
 * commits hold: no filter the person has set up runs on files somebody else
 * wrote (a `.gitattributes` in the change picks one), and none changes what
 * is checked out. A file git-lfs keeps elsewhere stays the pointer the
 * commit has. No hook runs, and no submodule is fetched or checked out.
 */
export async function plainGit(run: Exec, clone: string): Promise<Record<string, string>> {
  const listed = await run(
    ["git", "config", "--null", "--name-only", "--get-regexp", "^filter\\."],
    {
      cwd: clone,
    },
  );
  // 1 is git's "none".
  if (listed.code > 1) throw new Shareable("Wake couldn't read the clone's git filters.");
  const names = listed.stdout
    .split("\0")
    .flatMap((key) => key.match(/^filter\.(.+)\.[^.]+$/s)?.[1] ?? []);
  const settings: [string, string][] = [
    ["submodule.recurse", "false"],
    ["fetch.recurseSubmodules", "false"],
    ["core.hooksPath", "/dev/null"],
    ...[...new Set(names)].flatMap((name): [string, string][] => [
      [`filter.${name}.smudge`, ""],
      [`filter.${name}.clean`, ""],
      [`filter.${name}.process`, ""],
      [`filter.${name}.required`, "false"],
    ]),
  ];
  return Object.fromEntries([
    ["GIT_CONFIG_COUNT", String(settings.length)],
    ...settings.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]),
  ]);
}

export const NO_COMMIT =
  "An incident names the commit to work from by its whole id (40 or 64 lower-case hex digits), and this one doesn't.";

export async function isAncestor(
  run: Exec,
  clone: string,
  older: string,
  newer: string,
): Promise<boolean> {
  return await gitOk(run, ["merge-base", "--is-ancestor", older, newer], clone);
}

/** Whether `tip` is `commit` and work of its own on top, with nothing newer of the default branch's. */
export async function startsFrom(
  run: Exec,
  clone: string,
  o: { tip: string; commit: string; defaultBranch: string },
): Promise<boolean> {
  if (!(await isAncestor(run, clone, o.commit, o.tip))) return false;
  const count = async (...not: string[]): Promise<string> =>
    await git(run, ["rev-list", "--count", o.tip, "--not", ...not], clone);
  // Past the commit, as many commits with the default branch's left out as
  // with them in: none of them is the default branch's.
  return (await count(o.commit)) === (await count(o.commit, `${ORIGIN_HEADS}${o.defaultBranch}`));
}
