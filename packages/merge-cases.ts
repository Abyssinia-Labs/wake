// What `wake:merged` may carry, and whether each app may take it: the one
// list both packages are held to (the spec's "What Wake merges").

export const MERGE_COMMIT = "c".repeat(40);

export const mergeCases: readonly (readonly [outcome: unknown, fits: boolean])[] = [
  [{ merged: true, commit: MERGE_COMMIT }, true],
  [{ merged: true, commit: "c".repeat(64) }, true],
  ...["head", "conflict", "checks", "closed", "rights", "branch"].map(
    (why) => [{ merged: false, why }, true] as const,
  ),
  [{ merged: true }, false],
  [{ merged: true, commit: "c".repeat(7) }, false],
  [{ merged: true, commit: MERGE_COMMIT, why: "head" }, false],
  [{ merged: false }, false],
  [{ merged: false, why: "because" }, false],
  [{ merged: false, why: "head", commit: MERGE_COMMIT }, false],
  [{ merged: false, why: "head", says: "x" }, false],
  [{ merged: "yes", commit: MERGE_COMMIT }, false],
  ["merged", false],
  [null, false],
  [[], false],
];
