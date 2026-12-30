// The one folder a proof is made in: the two versions as plain files, what
// the tests write, and nothing of the clone's. No git folder and no pointer
// to one goes with them, since a clone's holds its owner's addresses,
// other branches and hooks. All of it goes when the proof is over, or with
// the next listener's first tidy when Wake stopped in between.
import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Exec, git } from "../exec";
import { forgetDesk, madeDesks, rememberDesk } from "../made";
import { SAFE } from "../worktree";
import type { Change } from "./carry";

const NAME = "proof-";
/** The folders of the proofs going on now. */
const inUse = new Set<string>();

export type PlaceOptions = {
  clone: string;
  /** Where Wake makes its folders for checks, outside every repository. */
  root: string;
  newId: () => string;
  /** Wake's own record of the folders it made (made.ts). */
  desks: string;
};

export async function makeFolder(o: PlaceOptions): Promise<string> {
  await mkdir(o.root, { recursive: true });
  const folder = join(await realpath(o.root), `${NAME}${o.newId()}`);
  inUse.add(folder);
  // Not recursive: one that is there already isn't Wake's.
  await mkdir(folder, { mode: 0o700 });
  await rememberDesk(o.desks, folder);
  return folder;
}

/**
 * `commit` as plain files in `folder`, with `over`'s versions of some, by an
 * index of its own: the clone's stays as it is.
 */
export async function exportTo(
  run: Exec,
  o: { clone: string; commit: string; folder: string; index: string; over?: readonly Change[] },
): Promise<void> {
  const gitDir = await git(
    run,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    o.clone,
  );
  const own: Exec = async (cmd, how) =>
    await run(cmd, { ...how, env: { ...how?.env, GIT_INDEX_FILE: o.index } });
  // Its folder as the work tree, so that no .gitattributes of the clone's has a say.
  const at = async (...args: string[]): Promise<string> =>
    await git(own, [...SAFE, "--git-dir", gitDir, "--work-tree", o.folder, ...args], o.folder);
  await mkdir(o.folder, { mode: 0o700 });
  await at("read-tree", o.commit);
  if (o.over && o.over.length > 0) {
    const entries = o.over.flatMap((one) => ["--cacheinfo", `${one.entry},${one.path}`]);
    await at("update-index", "--add", "--replace", ...entries);
  }
  await at("checkout-index", "--all", "--quiet");
}

/** Removes a proof's folder; links in it are removed, never followed. */
export async function removeFolder(run: Exec, desks: string, folder: string): Promise<void> {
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
export async function sweepFolders(run: Exec, desks: string): Promise<void> {
  for (const one of await madeDesks(desks)) {
    if (basename(one).startsWith(NAME) && !inUse.has(one)) await removeFolder(run, desks, one);
  }
}
