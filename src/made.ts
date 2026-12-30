// The worktrees and folders Wake made, so tidying removes those and nothing
// else: a clone's .claude/worktrees/ also holds Claude Code's own worktrees
// and whatever the person keeps there.
import { readFile, rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeJson } from "./config";
import { oneAtATime } from "./turns";

async function read(path: string): Promise<string[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    return Array.isArray(raw) ? raw.filter((one): one is string => typeof one === "string") : [];
  } catch {
    return [];
  }
}

export async function madeWorktrees(path: string): Promise<string[]> {
  return await read(path);
}

export async function rememberWorktree(path: string, worktree: string): Promise<void> {
  const known = await read(path);
  if (!known.includes(worktree)) await writeJson(path, [...known, worktree]);
}

export async function forgetWorktree(path: string, worktree: string): Promise<void> {
  const known = await read(path);
  if (known.includes(worktree))
    await writeJson(
      path,
      known.filter((one) => one !== worktree),
    );
}

/** The branches Wake made, as `<clone>#<branch>`: a local branch not listed is the person's (worktree.ts). */
export async function madeBranches(path: string): Promise<string[]> {
  return await read(path);
}

export async function rememberBranch(path: string, clone: string, branch: string): Promise<void> {
  const key = `${clone}#${branch}`;
  const known = await read(path);
  if (!known.includes(key)) await writeJson(path, [...known, key].slice(-2000));
}

/** Keeps that Wake itself made `desk`, the folder a check's worktree sits in (check-worktree.ts). */
export async function rememberDesk(path: string, desk: string): Promise<void> {
  await oneAtATime(path, async () => await writeJson(path, [...(await read(path)), desk]));
}

/** The folders on that record. */
export async function madeDesks(path: string): Promise<string[]> {
  return await read(path);
}

export async function forgetDesk(path: string, desk: string): Promise<void> {
  await oneAtATime(path, async () => {
    const known = await read(path);
    await writeJson(
      path,
      known.filter((one) => one !== desk),
    );
  });
}

/** Whether `cwd` is a check's worktree: one in a folder that Wake's own record says it made for that. */
export async function onDesk(path: string, cwd: string): Promise<boolean> {
  return (await read(path)).includes(dirname(cwd));
}

/**
 * Removes the folder a check's worktree was in, once that is gone. Only one
 * on the record, whatever a folder is called, and only when nothing else is
 * in it: `rmdir`, never what is inside.
 */
export async function removeDesk(path: string, cwd: string): Promise<void> {
  if (!(await onDesk(path, cwd))) return;
  const desk = dirname(cwd);
  await rmdir(desk);
  await forgetDesk(path, desk);
}
