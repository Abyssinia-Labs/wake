// Everything a run changed in its worktree, staged in Wake's private index
// and read back for checking. Plumbing, not `git add`: that asks a changed
// submodule for its status, which runs git with the settings of whatever
// repository the run put there.
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAbsent } from "../read-file";
import type { FenceRecord } from "../run-fence";
import { Refused } from "../run-tools";
import { type Change, isGitName, LINK, type Links, shown } from "./check";
import { MESSAGE_FILE } from "./message";
import type { PrivateGit } from "./private-git";

/** A forgotten node_modules, not a change a person can review. */
const MAX_FILES = 2_000;
/** What Wake can read through for secrets. */
const MAX_FILE = 10 * 1024 * 1024;
const MAX_ALL = 100 * 1024 * 1024;

/** Git's `-z` output as strings, or Refused: a name that isn't UTF-8 can't be shown or passed on. */
function names(out: Buffer): string[] {
  const text = out.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(out)) {
    throw new Refused("a changed file's name isn't UTF-8");
  }
  return text.split("\0").filter((one) => one !== "");
}

const list = (paths: readonly string[]): string => paths.map((path) => `${path}\0`).join("");

/** Refuses a git folder below the worktree's top, outside what git ignores, and an ignore list git would pass over. */
async function noNestedGit(cwd: string, ignored: ReadonlySet<string>): Promise<void> {
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await readdir(join(cwd, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (path === ".git") continue;
      // One that ignores itself is in no list of changes, and git only warns.
      // A Mac's git finds it by any spelling.
      if (entry.name.toLowerCase() === ".gitignore" && entry.isFile()) {
        await readFile(join(cwd, path)).catch(() => {
          throw new Refused(`${shown(path)} can't be read`);
        });
      }
      if (isGitName(entry.name)) throw new Refused(`${shown(path)} is a git folder of its own`);
      if (entry.isDirectory() && !ignored.has(`${path}/`)) folders.push(path);
    }
  }
}

/** Refuses, before git reads them, the files Wake can't check or shouldn't. */
async function readable(cwd: string, paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const found = await lstat(join(cwd, path)).catch((error: unknown) => {
      if (isAbsent(error)) return null;
      throw error;
    });
    if (!found?.isFile()) continue;
    // A second name for a file elsewhere, which the run itself may not read.
    if (found.nlink > 1) throw new Refused(`${shown(path)} is a hard link to another file`);
    if (found.size > MAX_FILE) {
      throw new Refused(`${shown(path)} is over 10 MB, too big to check for secrets`);
    }
  }
}

/** Stages the worktree and gives its tree; the run's message file is left out. */
export async function stage(r: FenceRecord, p: PrivateGit): Promise<string> {
  const ls = async (...args: string[]): Promise<string[]> =>
    names(await p.git(["ls-files", "-z", ...args]));
  const ignored = await ls("--others", "--ignored", "--exclude-standard", "--directory");
  await noNestedGit(r.cwd, new Set(ignored));
  const gone = await ls("--deleted");
  const missing = new Set(gone);
  const changed = (await ls("--modified")).filter((path) => !missing.has(path));
  const added = (await ls("--others", "--exclude-standard")).filter((one) => one !== MESSAGE_FILE);
  const nested = added.find((path) => path.endsWith("/"));
  if (nested) throw new Refused(`${shown(nested)} is a git repository of its own`);
  const count = gone.length + changed.length + added.length;
  if (count > MAX_FILES) {
    throw new Refused(`it changes ${count} files, over the ${MAX_FILES} Wake commits`);
  }
  const written = [...new Set([...changed, ...added])];
  await readable(r.cwd, written);
  if (gone.length > 0) {
    await p.git(["update-index", "--force-remove", "-z", "--stdin"], { stdin: list(gone) });
  }
  if (written.length > 0) {
    await p.git(["update-index", "--add", "--replace", "-z", "--stdin"], { stdin: list(written) });
  }
  return (await p.git(["write-tree"])).toString("utf8").trim();
}

/** The files that differ between a commit and a tree, renames as the two changes they are. */
export async function changesBetween(p: PrivateGit, from: string, to: string): Promise<Change[]> {
  const parts = names(await p.git(["diff-tree", "-r", "-z", "--raw", "--no-renames", from, to]));
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [before, after, beforeId, afterId] = (parts[i] ?? "").replace(/^:/, "").split(" ");
    const path = parts[i + 1];
    if (!before || !after || !beforeId || !afterId || !path) throw new Error("git diff-tree: odd");
    changes.push({ path, before, after, beforeId, afterId });
  }
  return changes;
}

/**
 * Refuses a changed file git would pass through a filter (Git LFS). Wake
 * runs none, so it would commit the file in the wrong form.
 */
export async function noFilters(p: PrivateGit, changes: readonly Change[]): Promise<void> {
  const files = changes.filter((one) => one.after.startsWith("100")).map((one) => one.path);
  if (files.length === 0) return;
  const said = await p.git(["check-attr", "--cached", "-z", "--stdin", "filter"], {
    stdin: list(files),
  });
  // Path, attribute, value, and a value may be empty.
  const out = said.toString("utf8").split("\0");
  for (let i = 0; i + 2 < out.length; i += 3) {
    if (!["unspecified", "unset"].includes(out[i + 2] ?? "")) {
      throw new Refused(`${shown(out[i] ?? "")} goes through a git filter, which Wake doesn't run`);
    }
  }
}

/** The contents of every file on both sides, by object id. */
export async function contentsOf(
  p: PrivateGit,
  changes: readonly Change[],
): Promise<Map<string, Buffer>> {
  const real = (mode: string): boolean => mode === LINK || mode.startsWith("100");
  return await blobs(
    p,
    changes.flatMap((one) => [
      ...(real(one.before) ? [one.beforeId] : []),
      ...(real(one.after) ? [one.afterId] : []),
    ]),
  );
}

/** Every symbolic link of a tree, by path, with where it points. */
export async function linksOf(p: PrivateGit, tree: string): Promise<Links> {
  const found = names(await p.git(["ls-tree", "-r", "-z", tree])).flatMap((entry) => {
    const match = entry.match(/^120000 blob ([0-9a-f]+)\t(.+)$/s);
    return match?.[1] && match[2] ? [{ id: match[1], path: match[2] }] : [];
  });
  const targets = await blobs(
    p,
    found.map((one) => one.id),
  );
  return new Map(found.map((one) => [one.path, targets.get(one.id)?.toString("utf8") ?? ""]));
}

async function blobs(p: PrivateGit, wanted: readonly string[]): Promise<Map<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  if (wanted.length === 0) return contents;
  const stdin = [...new Set(wanted)].map((id) => `${id}\n`).join("");
  const sizes = (await p.git(["cat-file", "--batch-check"], { stdin })).toString("utf8");
  let all = 0;
  for (const line of sizes.trim().split("\n")) all += Number(line.split(" ")[2] ?? 0) || 0;
  if (all > MAX_ALL) throw new Refused("it is over 100 MB in all, too big to check for secrets");
  const out = await p.git(["cat-file", "--batch"], { stdin });
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(10, at);
    const [id, kind, size] = out.toString("utf8", at, end).split(" ");
    at = end + 1;
    if (kind !== "blob" || !id) continue;
    contents.set(id, out.subarray(at, at + Number(size)));
    at += Number(size) + 1;
  }
  return contents;
}
