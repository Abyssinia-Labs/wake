// Which git folders a worktree really is, read from the clone's side (the
// PR 68 review, round 2). A worktree finds its git folder through files a
// run can write: `<worktree>/.git` ("gitdir: …") and that folder's
// `commondir`. A run that pointed them at a folder of its own, with a
// config that runs a command, had Wake's push and tidy run it outside every
// sandbox. So Wake finds the worktree's git folder from the clone, which the
// run can't write, and refuses when the worktree's own files say otherwise.
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Shareable } from "./errors";

export type GitDirs = { gitDir: string; commonDir: string };

async function real(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function text(path: string): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return null;
  }
}

function moved(): Shareable {
  return new Shareable(
    "The worktree's git files point somewhere other than its clone, so Wake won't run git in it.",
  );
}

/** The worktree's git folder and its clone's, as the clone knows them; Shareable when the worktree disagrees. */
export async function gitDirsOf(clone: string, cwd: string): Promise<GitDirs> {
  const commonDir = await real(join(clone, ".git"));
  if (!commonDir || !(await stat(commonDir)).isDirectory()) {
    throw new Shareable(
      "The clone has no .git folder of its own, so Wake won't make worktrees in it.",
    );
  }
  // The worktree's .git is a plain file, never a link to another worktree's
  // (the PR 68 review, round 3), and is matched by where it sits, unresolved.
  const linked = await lstat(join(cwd, ".git")).catch(() => null);
  if (!linked?.isFile()) throw moved();
  const here = await real(cwd);
  let gitDir: string | null = null;
  const names = await readdir(join(commonDir, "worktrees")).catch(() => [] as string[]);
  for (const name of names) {
    const back = await text(join(commonDir, "worktrees", name, "gitdir"));
    if (back && basename(back) === ".git" && here && (await real(dirname(back))) === here) {
      gitDir = join(commonDir, "worktrees", name);
      break;
    }
  }
  if (!gitDir) throw moved();
  // And the worktree's own pointers agree: its .git file, and the folder's commondir.
  const pointer = (await text(join(cwd, ".git")))?.match(/^gitdir: (.+)$/)?.[1];
  if (!pointer || (await real(resolve(cwd, pointer))) !== (await real(gitDir))) throw moved();
  const common = await text(join(gitDir, "commondir"));
  if (!common || (await real(resolve(gitDir, common))) !== commonDir) throw moved();
  return { gitDir: (await real(gitDir)) ?? gitDir, commonDir };
}

/** The clone a fence record's common git folder belongs to. */
export function cloneOf(commonDir: string): string {
  return dirname(commonDir);
}

/** Refuses when a fence record's git folders aren't the worktree's any more. */
export async function pointersHold(r: GitDirs & { cwd: string }): Promise<void> {
  const now = await gitDirsOf(cloneOf(r.commonDir), r.cwd);
  if (now.gitDir !== r.gitDir || now.commonDir !== r.commonDir) throw moved();
}
