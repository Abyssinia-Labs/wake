// Whether the manifests and the lockfiles of one update say the same. Each
// may be right alone, and then npm or Bun goes by neither: a raised range
// without its lockfile is resolved anew, to whatever has that name by then.
import type { Lock } from "./lockfiles";
import type { Range } from "./versions";

/** A changed file by its path, and what changed in it. */
export type ManifestAt = { path: string; ranges: Range[] };
export type LockAt = { path: string; lock: Lock };

export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
/** The manifest of a workspace that a lockfile lists. */
const manifestOf = (lockfile: string, workspace: string): string =>
  `${folderOf(lockfile)}${workspace === "" ? "" : `${workspace}/`}package.json`;
/** The workspace a manifest is for a lockfile; null when it can't be one. */
function workspaceOf(lockfile: string, manifest: string): string | null {
  const [root, folder] = [folderOf(lockfile), folderOf(manifest)];
  return folder.startsWith(root) ? folder.slice(root.length).replace(/\/$/, "") : null;
}
const isSame = (a: Range, b: Range): boolean =>
  a.list === b.list && a.name === b.name && a.range === b.range;

/** `left`: the lockfiles in the same folders that the update leaves as they are. */
export function areTogether(
  manifests: readonly ManifestAt[],
  locks: readonly LockAt[],
  left: readonly string[],
): boolean {
  // Each changed copy of a range is one that its manifest has now.
  const isCopied = locks.every(({ path, lock }) =>
    lock.changed.every(({ workspace, range }) =>
      manifests
        .find((one) => one.path === manifestOf(path, workspace))
        ?.ranges.some((one) => isSame(one, range)),
    ),
  );
  return (
    isCopied &&
    manifests.every(({ path, ranges }) =>
      ranges.every(({ list, name, range }) => {
        const its = locks.flatMap((one) => {
          const workspace = workspaceOf(one.path, path);
          const copy = workspace === null ? null : one.lock.copyOf(workspace, list, name);
          return copy === null || workspace === null ? [] : [{ ...one, copy, workspace }];
        });
        // npm and Bun each go by their own: with two of them, one left behind is wrong.
        const folders = [path, ...its.map((one) => one.path)].map(folderOf);
        return (
          its.length > 0 &&
          !left.some((one) => folders.includes(folderOf(one))) &&
          its.every(({ copy, workspace, lock }) => {
            const version = lock.versionOf(workspace, name);
            return copy === range && version !== null && Bun.semver.satisfies(version, range);
          })
        );
      }),
    )
  );
}
