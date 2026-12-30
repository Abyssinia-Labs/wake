// What the fix did, by git alone: which of its files go with the test to the
// version that broke (without them a missing file would pass for the bug),
// and which test files from before it changed, for a person to read.
import type { Earlier } from "../contract-prove";
import { PROOF_FILES, PROOF_PATH } from "../contract-prove";
import { type Exec, git } from "../exec";
import { isTestSetting, isTestSide, type NamedTest } from "./named-test";

export type Change = {
  path: string;
  /** In the version that broke, and in the fix: a plain file, something else (a link, a submodule), or nothing. */
  before: "file" | "other" | null;
  after: "file" | "other" | null;
  /** As git's index takes the fix's version: `100644,<id>`. */
  entry: string;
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
    ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", base, commit],
    clone,
  );
  const parts = raw.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, before, after, id] = parts[i]?.match(/^:(\d{6}) (\d{6}) [0-9a-f]+ ([0-9a-f]+) /) ?? [];
    // A list Wake can't read whole would leave a changed test out.
    if (!before || !after || !id) throw new Error("git's list of changes has another form");
    const path = parts[i + 1] ?? "";
    changes.push({ path, before: kindOf(before), after: kindOf(after), entry: `${after},${id}` });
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
export function carried(changes: readonly Change[], test: NamedTest): Change[] {
  return changes.filter(
    (one) => one.after === "file" && (one.path === test.file || isTestSide(one.path)),
  );
}

/**
 * The tests, their helpers, snapshots and settings that were there before
 * the fix and that it changed or removed. Whether they ask for less now
 * can't be told by a program, so the proof only names them.
 */
export function earlierOf(
  changes: readonly Change[],
  test: NamedTest,
  clean: (path: string) => string,
): Earlier {
  const all = changes.filter(
    ({ path, before }) =>
      before !== null && (path === test.file || isTestSide(path) || isTestSetting(path)),
  );
  const files = all.slice(0, PROOF_FILES).map((one) => {
    const path = clean(one.path) || "[hidden]";
    return {
      path: path.length > PROOF_PATH ? `${path.slice(0, PROOF_PATH - 1)}…` : path,
      how: one.after === null ? ("removed" as const) : ("changed" as const),
    };
  });
  return { files, more: all.length - files.length };
}
