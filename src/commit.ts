// The commits an incident names (the spec's "Incidents"): the version that
// broke, and the change a check reads. They came from an app, so before
// anything is made from one, origin must have it on a branch or as a tag, by
// a list Wake fetched itself just now into refs no run may write
// (run-guard.ts). The clone's own `refs/remotes` and tags prove nothing: the
// person or an earlier run can have put anything there. Wake never asks
// GitHub for a commit by its id either: that answers with a fork's too.
import { isCommit } from "./contract";
import { Shareable } from "./errors";
import { type Exec, git, gitOk } from "./exec";
import { oneAtATime } from "./turns";
import { SAFE } from "./worktree";

/** Origin's branches and tags, as Wake's own last fetch saw them. */
export const ORIGIN = "refs/wake/origin";
export const ORIGIN_HEADS = `${ORIGIN}/heads/`;

/** Fetches every branch and tag of origin into `ORIGIN`, and says which branch is its default. */
export async function fetchOrigin(run: Exec, clone: string): Promise<{ defaultBranch: string }> {
  // Two runs in one clone would trip over each other's locks on the refs.
  return await oneAtATime(`fetch ${clone}`, async () => {
    const heads = `+refs/heads/*:${ORIGIN_HEADS}*`;
    const tags = `+refs/tags/*:${ORIGIN}/tags/*`;
    // An empty refmap: the person's own refs/remotes and tags stay as they are.
    const how = ["--quiet", "--prune", "--no-tags", "--refmap=", "--no-write-fetch-head"];
    await git(run, [...SAFE, "fetch", ...how, "origin", heads, tags], clone);
    const head = await git(run, [...SAFE, "ls-remote", "--symref", "origin", "HEAD"], clone);
    const defaultBranch = head.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1];
    if (!defaultBranch) throw new Shareable("Wake couldn't tell origin's default branch.");
    return { defaultBranch };
  });
}

/** Refuses a commit that is on no branch and no tag of origin's, by the last `fetchOrigin`. */
export async function onOrigin(run: Exec, clone: string, commit: string): Promise<void> {
  if (!isCommit(commit)) throw new Shareable(NO_COMMIT);
  // -t, not -e with ^{commit}: an annotated tag's own id isn't a commit's.
  const type = await run(["git", "cat-file", "-t", commit], { cwd: clone });
  if (type.code === 0 && type.stdout.trim() === "commit") {
    const has = ["for-each-ref", "--count=1", "--contains", commit, ORIGIN];
    if ((await git(run, has, clone)) !== "") return;
  }
  throw new Shareable(
    `${commit} isn't on a branch of origin, nor one of its tags, so Wake won't run on it.`,
  );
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
