// What the fix did to its tests, by git alone, and putting one version's
// tests beside the other's code: the new ones on the version that broke, or
// a missing file would pass for the bug, and the earlier ones on the fix, to
// see whether they still hold (judge.ts).
import { type Exec, git } from "../exec";
import { SAFE } from "../worktree";
import { gitDirsOf } from "../worktree-pointers";
import { isTestSide, type NamedTest } from "./named-test";

export type Change = {
  path: string;
  /** In the version that broke, and in the fix: a plain file, something else (a link, a submodule), or nothing. */
  before: "file" | "other" | null;
  after: "file" | "other" | null;
};

const kindOf = (mode: string | undefined): Change["before"] => {
  if (mode === undefined || /^0+$/.test(mode)) return null;
  return mode === "100644" || mode === "100755" ? "file" : "other";
};

/** Every file the fix changed, a rename as one gone and one new. */
export async function changesOf(
  run: Exec,
  clone: string,
  base: string,
  commit: string,
): Promise<Change[]> {
  const raw = await git(
    run,
    ["diff-tree", "-r", "-z", "--raw", "--no-renames", base, commit],
    clone,
  );
  const parts = raw.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, before, after] = parts[i]?.match(/^:(\d{6}) (\d{6}) /) ?? [];
    changes.push({ path: parts[i + 1] ?? "", before: kindOf(before), after: kindOf(after) });
  }
  return changes;
}

/** Whether the commit has `path` as a plain file, never a link to one. */
export async function hasFile(
  run: Exec,
  clone: string,
  commit: string,
  path: string,
): Promise<boolean> {
  const args = ["--literal-pathspecs", "ls-tree", "-z", commit, "--", path];
  return kindOf((await git(run, args, clone)).split(" ")[0] || undefined) === "file";
}

/** The fix's own test files and what only tests use: these go with the test to the version that broke. */
export function carried(changes: readonly Change[], test: NamedTest): string[] {
  return changes
    .filter((one) => one.after === "file" && (one.path === test.file || isTestSide(one.path)))
    .map((one) => one.path);
}

/** Those that were there before, and which the fix changed or took away. */
export function earlier(changes: readonly Change[], test: NamedTest): string[] {
  return changes
    .filter((one) => one.before === "file" && (one.path === test.file || isTestSide(one.path)))
    .map((one) => one.path);
}

/** Puts `commit`'s version of the files into a checkout, by the clone's own git folder. */
export async function putInto(
  run: Exec,
  o: { clone: string; cwd: string; commit: string; paths: readonly string[] },
): Promise<void> {
  if (o.paths.length === 0) return;
  const { gitDir } = await gitDirsOf(o.clone, o.cwd);
  const at = [...SAFE, "--literal-pathspecs", "--git-dir", gitDir, "--work-tree", o.cwd];
  await git(run, [...at, "checkout", "--quiet", o.commit, "--", ...o.paths], o.cwd);
}
