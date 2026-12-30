// The folder a check works in (WAK-32), made fresh for each: a desk outside
// every repository, where Codex starts, with the change in it as
// `candidate`, detached at the exact commit. Codex reads its instructions
// and settings (AGENTS.md, .codex, .agents) from the folder it starts in and
// the repository around it, so what the fixer wrote reaches the checker as
// files to read and never as its instructions, and no other project's do. Detached, it has nothing a push could
// name, and its git folder is out of the check's reach. The checking agent
// takes the fix out to see the test fail, so the folder ends dirty and
// holds nothing to keep: Wake removes it after.
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fetchOrigin, isAncestor, onOrigin } from "./commit";
import { Shareable } from "./errors";
import { type Exec, git } from "./exec";
import { rememberDesk, removeDesk } from "./made";
import { exists, SAFE } from "./worktree";
import { gitDirsOf } from "./worktree-pointers";

const CANDIDATE = "candidate";

export function deskPath(root: string, commit: string, id: string): string {
  return join(root, `check-${commit.slice(0, 12)}-${id.slice(0, 8)}`);
}

/** Whether `folder`, there yet or not, is in a repository: Codex would take that one's instructions. */
async function inRepository(folder: string): Promise<boolean> {
  for (let at = folder; ; at = dirname(at)) {
    if (await exists(join(at, ".git"))) return true;
    if (dirname(at) === at) return false;
  }
}

export async function prepareCheck(
  run: Exec,
  o: { clone: string; commit: string; base: string; root: string; id: string; desks: string },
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
  if (await inRepository(o.root)) {
    throw new Shareable(
      "The folder Wake makes checks in is inside a git repository of this machine's owner, whose instructions the check would take, so Wake won't run one.",
    );
  }
  const { cwd, desk } = await addCheckout(run, o);
  return { cwd, desk, defaultBranch };
}

/** `commit`, detached, in a folder of its own that Wake just made and wrote down. */
export async function addCheckout(
  run: Exec,
  o: { clone: string; commit: string; root: string; id: string; desks: string },
): Promise<{ cwd: string; desk: string }> {
  const desk = deskPath(o.root, o.commit, o.id);
  if (await exists(desk)) {
    throw new Shareable("The check's folder exists already, so it wouldn't start fresh.");
  }
  await mkdir(o.root, { recursive: true });
  // Not recursive: one that came up in between isn't Wake's, and stops it here.
  await mkdir(desk, { mode: 0o700 });
  await rememberDesk(o.desks, desk);
  const cwd = join(desk, CANDIDATE);
  try {
    await git(run, [...SAFE, "worktree", "add", "--quiet", "--detach", cwd, o.commit], o.clone);
  } catch (error) {
    // Left behind when git left something in it.
    await removeDesk(o.desks, cwd).catch(() => undefined);
    throw error;
  }
  return { cwd, desk };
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
export async function removeCheck(
  run: Exec,
  clone: string,
  cwd: string,
  desks: string,
): Promise<void> {
  // Its .git must still be its own: git follows it (worktree-pointers.ts).
  await gitDirsOf(clone, cwd);
  await git(
    run,
    [...SAFE, "--git-dir", join(clone, ".git"), "worktree", "remove", "--force", cwd],
    clone,
  );
  await removeDesk(desks, cwd);
}
