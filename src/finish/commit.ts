// Commits what a Codex run left in its worktree, on the run's own branch.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { cleanGit } from "../clean-git";
import type { FenceRecord } from "../run-fence";
import { Refused } from "../run-tools";
import { checkContents, checkLinks, checkPaths, LINK } from "./check";
import { commitText, type Message } from "./message";
import { type PrivateGit, withIndex } from "./private-git";
import { changesBetween, contentsOf, linksOf, noFilters, stage } from "./stage";

/** The commit the branch is at, once the worktree is on that branch and in the middle of nothing. */
export async function tip(r: FenceRecord): Promise<string> {
  if (r.branch.toLowerCase() === r.defaultBranch.toLowerCase()) {
    throw new Refused(`${r.branch} is the default branch`);
  }
  if ((await cleanGit(r, ["symbolic-ref", "-q", "HEAD"])) !== `refs/heads/${r.branch}`) {
    throw new Refused(`the worktree isn't on ${r.branch}`);
  }
  for (const one of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    if (await lstat(join(r.gitDir, one)).catch(() => null)) {
      throw new Refused("a merge, cherry-pick or revert is under way in the worktree");
    }
  }
  const head = await cleanGit(r, [
    "rev-parse",
    "-q",
    "--verify",
    `refs/heads/${r.branch}^{commit}`,
  ]);
  if (!head) throw new Refused(`${r.branch} has no commit to build on`);
  return head;
}

/**
 * Refuses to build on what Wake didn't check: a commit that is on no branch
 * of origin, but for Wake's own undelivered one, and anything staged. Codex
 * can do neither, so both are somebody's work (the PR 80 review, items 2 and 5).
 */
async function onlyTheRuns(
  r: FenceRecord,
  p: PrivateGit,
  head: string,
  checked: string | undefined,
): Promise<void> {
  if (head !== checked) {
    const own = await cleanGit(r, ["rev-list", "--count", head, "--not", "--remotes=origin"]);
    if (own !== "0") throw new Refused(`${r.branch} has commits Wake didn't make and origin lacks`);
  }
  const staged = await p.git(["diff-index", "--cached", "--ita-visible-in-index", "--raw", head]);
  if (staged.length > 0) {
    throw new Refused("something is staged in the worktree that Codex didn't put there");
  }
}

function author({ person: { name, email } }: PrivateGit): Record<string, string> {
  if (!name || !email) throw new Refused("git has no user.name and user.email on this machine");
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
}

/** The commit made and its files, or null when the run changed none; Refused, with every reason, otherwise. */
export async function commitRun(
  r: FenceRecord,
  p: PrivateGit,
  m: Message,
  checked: string | undefined,
): Promise<{ commit: string; files: number } | null> {
  const head = await tip(r);
  await onlyTheRuns(r, p, head, checked);
  const tree = await stage(r, p);
  const changes = await changesBetween(p, head, tree);
  if (changes.length === 0) return null;
  const wrong = checkPaths(changes);
  // The contents are read only once the paths pass: a submodule has none.
  if (wrong.length === 0) {
    await noFilters(p, changes);
    wrong.push(...checkContents(changes, await contentsOf(p, changes)));
    if (changes.some((one) => one.before === LINK || one.after === LINK)) {
      wrong.push(...checkLinks(changes, await linksOf(p, head), await linksOf(p, tree)));
    }
  }
  if (wrong.length > 0) {
    const more = wrong.length - 3;
    throw new Refused(wrong.slice(0, 3).join("; ") + (more > 0 ? `; and ${more} more` : ""));
  }
  const made = await p.git(["commit-tree", "--no-gpg-sign", tree, "-p", head, "-F", "-"], {
    stdin: commitText(m),
    env: author(p),
  });
  const commit = made.toString("utf8").trim();
  await withIndex(r, p, async () => {
    // Only from the commit it was checked against: never over someone else's.
    const moved = await cleanGit(r, ["update-ref", `refs/heads/${r.branch}`, commit, head]);
    if (moved === null) throw new Error(`git update-ref couldn't move ${r.branch}`);
  });
  return { commit, files: changes.length };
}
