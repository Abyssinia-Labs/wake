// The folder a check works in (WAK-32): its own, made fresh for each check
// and detached at the exact commit, so it shares neither the fixer's files
// nor its branch. Detached, it has nothing a push could name; and Codex
// keeps git's folder read-only, so it can't commit either. The checking
// agent takes the fix out and puts it back to see the test fail, so the
// folder ends dirty and holds nothing to keep: Wake removes it after.
import { access } from "node:fs/promises";
import { join } from "node:path";
import { EXACT, onOrigin } from "./commit";
import { Shareable } from "./errors";
import { type Exec, git } from "./exec";
import { defaultBranchOf, SAFE } from "./worktree";
import { gitDirsOf } from "./worktree-pointers";

export function checkFolder(root: string, commit: string, id: string): string {
  return join(root, `check-${commit.slice(0, 12)}-${id.slice(0, 8)}`);
}

export async function prepareCheck(
  run: Exec,
  o: { clone: string; commit: string; root: string; id: string },
): Promise<{ cwd: string; defaultBranch: string }> {
  await git(run, [...SAFE, "fetch", "origin", "--prune", "--quiet"], o.clone);
  await git(run, ["worktree", "prune"], o.clone);
  await onOrigin(run, o.clone, o.commit);
  const cwd = checkFolder(o.root, o.commit, o.id);
  const there = await access(cwd).then(
    () => true,
    () => false,
  );
  if (there) throw new Shareable("The check's folder exists already, so it wouldn't start fresh.");
  await git(
    run,
    [...EXACT, ...SAFE, "worktree", "add", "--quiet", "--detach", cwd, o.commit],
    o.clone,
  );
  return { cwd, defaultBranch: await defaultBranchOf(run, o.clone) };
}

/** Whether the folder's HEAD is still the commit the verdict is for, asked of the clone's side. */
export async function stillAt(
  run: Exec,
  clone: string,
  cwd: string,
  commit: string,
): Promise<boolean> {
  try {
    const { gitDir } = await gitDirsOf(clone, cwd);
    return (await git(run, ["--git-dir", gitDir, "rev-parse", "HEAD"], clone)) === commit;
  } catch {
    return false;
  }
}

/** Removes a check's folder with whatever the check left in it. */
export async function removeCheck(run: Exec, clone: string, cwd: string): Promise<void> {
  // Its .git must still be its own: git follows it (worktree-pointers.ts).
  await gitDirsOf(clone, cwd);
  await git(
    run,
    [...SAFE, "--git-dir", join(clone, ".git"), "worktree", "remove", "--force", cwd],
    clone,
  );
}
