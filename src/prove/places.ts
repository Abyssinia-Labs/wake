// The places a proof needs: two checkouts of Wake's own that no agent has
// been in, made as a check's folder is (check-worktree.ts) so that whatever
// outlives a Wake that stopped is tidied like one, and a scratch folder for
// what the tests write. All of it goes when the proof is over.
import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { addCheckout, removeCheck } from "../check-worktree";
import { type Exec, git } from "../exec";
import { forgetDesk, forgetWorktree, madeDesks, rememberDesk, rememberWorktree } from "../made";
import { configHash, writeFence } from "../run-fence";
import { SAFE } from "../worktree";
import { gitDirsOf } from "../worktree-pointers";

const SCRATCH = "proof-";
/** The scratch folders of the proofs going on now. */
const inUse = new Set<string>();

export type PlaceOptions = {
  clone: string;
  root: string;
  repo: string;
  domain: string;
  defaultBranch: string;
  newId: () => string;
  /** Wake's own records (config.ts). */
  records: { desks: string; made: string; fences: string };
  /** Told of each checkout as it is made, so that nothing tidies it meanwhile. */
  onFolder?: (folder: string) => void;
};

/** `commit` in a checkout of its own; `made` hears of it before anything can fail after. */
export async function checkout(
  run: Exec,
  o: PlaceOptions,
  commit: string,
  made: (cwd: string) => void,
): Promise<string> {
  const { clone, root, records } = o;
  const added = await addCheckout(run, {
    clone,
    commit,
    root,
    id: o.newId(),
    desks: records.desks,
  });
  const cwd = await realpath(added.cwd);
  made(cwd);
  o.onFolder?.(cwd);
  const dirs = await gitDirsOf(clone, cwd);
  // The record a tidy goes by, and by which no run tool works in here.
  await writeFence(records.fences, {
    cwd,
    ...dirs,
    repo: o.repo,
    branch: `wake-check-${commit.slice(0, 12)}`,
    defaultBranch: o.defaultBranch,
    check: commit,
    domain: o.domain,
    git: Bun.which("git") ?? "/usr/bin/git",
    gh: null,
    path: process.env.PATH ?? "/usr/bin:/bin",
    configHash: await configHash({ cwd, ...dirs }),
  });
  await rememberWorktree(records.made, cwd);
  return cwd;
}

export async function removeCheckout(run: Exec, o: PlaceOptions, cwd: string): Promise<void> {
  await removeCheck(run, o.clone, cwd, o.records.desks);
  await forgetWorktree(o.records.made, cwd);
}

export async function makeScratchFolder(o: PlaceOptions): Promise<string> {
  await mkdir(o.root, { recursive: true });
  const folder = join(await realpath(o.root), `${SCRATCH}${o.newId()}`);
  inUse.add(folder);
  // Not recursive: one that is there already isn't Wake's.
  await mkdir(folder, { mode: 0o700 });
  await rememberDesk(o.records.desks, folder);
  return folder;
}

/** Removes a scratch folder; links in it are removed, never followed. */
export async function removeScratch(run: Exec, desks: string, folder: string): Promise<void> {
  try {
    await rm(folder, { recursive: true, force: true });
  } catch {
    // A test can leave a folder nobody may open.
    await run(["chmod", "-R", "u+rwX", folder]);
    await rm(folder, { recursive: true, force: true });
  }
  inUse.delete(folder);
  await forgetDesk(desks, folder);
}

/** Those a Wake that stopped left behind, by Wake's own record of them. */
export async function sweepScratch(run: Exec, desks: string): Promise<void> {
  for (const one of await madeDesks(desks)) {
    if (basename(one).startsWith(SCRATCH) && !inUse.has(one)) await removeScratch(run, desks, one);
  }
}

/** What a checkout holds beside its commit: the same before a test ran in it and after. */
export async function stateOf(run: Exec, clone: string, cwd: string): Promise<string> {
  const { gitDir } = await gitDirsOf(clone, cwd);
  const at = [...SAFE, "--git-dir", gitDir, "--work-tree", cwd];
  const head = await git(run, [...at, "rev-parse", "HEAD"], cwd);
  return `${head}\n${await git(run, [...at, "status", "--porcelain"], cwd)}`;
}
