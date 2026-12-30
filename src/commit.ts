// The commit an incident names (the spec's "Incidents"): the version a fix
// starts from, or the change a check reads. It came from an app, so before
// anything is made from it, origin must have it on a branch or as a tag. A
// commit only this clone has (the person's unpushed work, or one a run
// made) is never used, and Wake never asks GitHub for a commit by its id:
// that answers with a fork's commits too.
import { isCommit } from "./contract";
import { Shareable } from "./errors";
import { type Exec, git, gitOk } from "./exec";

/** The commit as it is, whatever refs/replace in the clone would show for it. */
export const EXACT = ["--no-replace-objects"];

async function isHere(run: Exec, clone: string, commit: string): Promise<boolean> {
  // -t, not -e with ^{commit}: an annotated tag's own id isn't a commit's.
  const type = await run(["git", ...EXACT, "cat-file", "-t", commit], { cwd: clone });
  return type.code === 0 && type.stdout.trim() === "commit";
}

/** The tag of origin's that is this commit: a release whose branch is gone. */
async function tagOf(run: Exec, clone: string, commit: string): Promise<string | null> {
  const listed = await run(["git", "ls-remote", "--tags", "origin"], { cwd: clone });
  if (listed.code !== 0) return null;
  for (const line of listed.stdout.split("\n")) {
    const [id, ref] = line.split("\t");
    if (id === commit && ref?.startsWith("refs/tags/")) return ref.replace(/\^\{\}$/, "");
  }
  return null;
}

/** Refuses a commit origin doesn't have. Call it after a fetch, which settles what origin has. */
export async function onOrigin(run: Exec, clone: string, commit: string): Promise<void> {
  if (!isCommit(commit)) throw new Shareable(NO_COMMIT);
  if (await isHere(run, clone, commit)) {
    const branch = await git(
      run,
      [...EXACT, "for-each-ref", "--count=1", "--contains", commit, "refs/remotes/origin"],
      clone,
    );
    if (branch !== "") return;
  }
  const tag = await tagOf(run, clone, commit);
  if (tag) {
    await run(["git", "fetch", "--quiet", "--no-tags", "origin", tag], { cwd: clone });
    if (await isHere(run, clone, commit)) return;
  }
  throw new Shareable(
    `${commit} isn't on a branch of origin, nor one of its tags, so Wake won't run on it.`,
  );
}

export const NO_COMMIT =
  "An incident names the commit to work from by its whole id (40 or 64 lower-case hex digits), and this one doesn't.";

/**
 * Refuses a branch that isn't `commit` and work of its own on top: one made
 * from the default branch holds changes nobody has released, which a fix for
 * the live version would ship with it.
 */
export async function startsFrom(
  run: Exec,
  clone: string,
  o: { ref: string; branch: string; commit: string; defaultBranch: string },
): Promise<void> {
  const count = async (...not: string[]): Promise<string> =>
    await git(run, [...EXACT, "rev-list", "--count", o.ref, "--not", ...not], clone);
  const has = await gitOk(run, [...EXACT, "merge-base", "--is-ancestor", o.commit, o.ref], clone);
  // Past the commit, as many commits with the default branch's left out as
  // with them in: none of them is the default branch's.
  const own =
    has && (await count(o.commit)) === (await count(o.commit, `origin/${o.defaultBranch}`));
  if (!own) {
    throw new Shareable(
      `The branch ${o.branch} exists and isn't ${o.commit} with only the fix on top, so Wake won't run the incident on it. Name another branch.`,
    );
  }
}
