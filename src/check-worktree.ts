// The folder a check works in (WAK-32), made fresh for each: a desk outside
// every repository, where Codex starts, with the change in it as
// `candidate`, detached at the exact commit. Codex reads its instructions
// and settings (AGENTS.md, .codex, .agents) from the folder it starts in and
// those above, so what the fixer wrote reaches the checker as files to
// read and never as its instructions. Detached, it has nothing a push could
// name, and its git folder is out of the check's reach. The checking agent
// takes the fix out to see the test fail, so the folder ends dirty and
// holds nothing to keep: Wake removes it after.
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fetchOrigin, isAncestor, onOrigin } from "./commit";
import { Shareable } from "./errors";
import { type Exec, git } from "./exec";
import { exists, SAFE } from "./worktree";
import { gitDirsOf } from "./worktree-pointers";

const CANDIDATE = "candidate";

export function deskPath(root: string, commit: string, id: string): string {
  return join(root, `check-${commit.slice(0, 12)}-${id.slice(0, 8)}`);
}

/** The desk a check's worktree sits on, or null for any other folder. */
export function deskOf(cwd: string): string | null {
  const desk = dirname(cwd);
  const isDesk = /^check-[0-9a-f]{12}-[0-9A-Za-z]{1,8}$/.test(basename(desk));
  return basename(cwd) === CANDIDATE && isDesk ? desk : null;
}

export async function prepareCheck(
  run: Exec,
  o: { clone: string; commit: string; base: string; root: string; id: string },
): Promise<{ cwd: string; desk: string; defaultBranch: string }> {
  const { defaultBranch } = await fetchOrigin(run, o.clone);
  await git(run, ["worktree", "prune"], o.clone);
  await onOrigin(run, o.clone, o.commit);
  await onOrigin(run, o.clone, o.base);
  if (!(await isAncestor(run, o.clone, o.base, o.commit))) {
    throw new Shareable(
      `${o.commit} isn't made from ${o.base}, the version that broke, so there is no fix of it to check.`,
    );
  }
  const desk = deskPath(o.root, o.commit, o.id);
  if (await exists(desk)) {
    throw new Shareable("The check's folder exists already, so it wouldn't start fresh.");
  }
  await mkdir(desk, { recursive: true, mode: 0o700 });
  const cwd = join(desk, CANDIDATE);
  try {
    await git(run, [...SAFE, "worktree", "add", "--quiet", "--detach", cwd, o.commit], o.clone);
  } catch (error) {
    await rm(desk, { recursive: true, force: true });
    throw error;
  }
  return { cwd, desk, defaultBranch };
}

/** Whether the folder's HEAD is still the commit the answer is for, asked of the clone's side. */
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
  await removeDesk(cwd);
}

/** The desk itself, once its worktree is gone. */
export async function removeDesk(cwd: string): Promise<void> {
  const desk = deskOf(cwd);
  if (desk) await rm(desk, { recursive: true, force: true });
}
