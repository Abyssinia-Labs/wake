// Commits what a Codex run left in its worktree, on the run's own branch.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { FenceRecord } from "../run-fence";
import { Refused } from "../run-tools";
import { checkContents, checkPaths } from "./check";
import { commitText, type Message } from "./message";
import { type PrivateGit, withIndex } from "./private-git";
import { secretsIn } from "./secrets";
import { changesBetween, contentsOf, noFilters, stage } from "./stage";

/** The commit the branch is at, once the worktree is on that branch and in the middle of nothing. */
async function tip(r: FenceRecord, p: PrivateGit): Promise<string> {
  if (r.branch.toLowerCase() === r.defaultBranch.toLowerCase()) {
    throw new Refused(`${r.branch} is the default branch`);
  }
  if ((await p.real(["symbolic-ref", "HEAD"])) !== `refs/heads/${r.branch}`) {
    throw new Refused(`the worktree isn't on ${r.branch}`);
  }
  for (const one of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    if (await lstat(join(r.gitDir, one)).catch(() => null)) {
      throw new Refused("a merge, cherry-pick or revert is under way in the worktree");
    }
  }
  const head = await p.real(["rev-parse", "--verify", `refs/heads/${r.branch}^{commit}`]);
  if (!head) throw new Refused(`${r.branch} has no commit to build on`);
  return head;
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

/** The files committed, 0 when the run changed none; Refused, with every reason, otherwise. */
export async function commitRun(r: FenceRecord, p: PrivateGit, m: Message): Promise<number> {
  const head = await tip(r, p);
  const tree = await stage(r, p);
  const changes = await changesBetween(p, head, tree);
  if (changes.length === 0) return 0;
  const wrong = checkPaths(changes);
  // The contents are read only once the paths pass: a submodule has none.
  if (wrong.length === 0) {
    await noFilters(p, changes);
    wrong.push(...checkContents(changes, await contentsOf(p, changes)));
  }
  if (secretsIn(`${m.title}\n${m.body}`).length > 0) {
    wrong.push("the commit message has what looks like a secret");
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
  await withIndex(r, p.index, async () => {
    // Only from the commit it was checked against: never over someone else's.
    const moved = await p.real(["update-ref", `refs/heads/${r.branch}`, commit, head]);
    if (moved === null) throw new Error(`git update-ref couldn't move ${r.branch}`);
  });
  return changes.length;
}
