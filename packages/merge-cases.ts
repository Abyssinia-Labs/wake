// What `wake:merged` may carry, and whether each app may take it: the one
// list both packages are held to (the spec's "What Wake merges").

export const MERGE_COMMIT = "c".repeat(40);

export const mergeCases: readonly (readonly [outcome: unknown, fits: boolean])[] = [
  [{ merged: true, commit: MERGE_COMMIT }, true],
  [{ merged: true, commit: "c".repeat(64) }, true],
  ...[
    ...["head", "conflict", "checks", "closed", "rights", "branch"],
    ...["diff", "major", "behind"],
  ].map((why) => [{ merged: false, why }, true] as const),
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

/** What the pull request and the head of a report may be, beside the fix's own, which is `pull` 12 at forty a's. */
export const wrongReports: readonly Record<string, unknown>[] = [
  { pull: 22 },
  { head: "b".repeat(40) },
  { pull: undefined },
  { head: undefined },
  { pull: "12" },
  { pull: 0 },
  { pull: 1.5 },
  { head: "a".repeat(7) },
  { head: null },
];

const MERGED = { merged: true, commit: MERGE_COMMIT };
const no = (why: string) => ({ merged: false, why });
/**
 * Reports of one fix in the order they arrive, whether each is taken, and
 * what is kept in the end: a machine can be late, and so can a report.
 */
export const mergeOrders: readonly (readonly [
  told: readonly (readonly [outcome: unknown, taken: boolean])[],
  kept: unknown,
])[] = [
  // An old "not merged" that a queue delivers after the merge.
  [
    [
      [MERGED, true],
      [no("conflict"), false],
      [no("rights"), false],
      [MERGED, true],
    ],
    MERGED,
  ],
  // GitHub merged it after all, by a person or another machine.
  [
    [
      [no("conflict"), true],
      [no("checks"), false],
      [no("conflict"), true],
      [MERGED, true],
    ],
    MERGED,
  ],
  [
    [
      [no("rights"), true],
      [no("rights"), true],
      [no("closed"), true],
      [no("rights"), false],
    ],
    no("closed"),
  ],
  // GitHub made one merge of it, so another commit is a mistake.
  [
    [
      [MERGED, true],
      [{ merged: true, commit: "d".repeat(40) }, false],
    ],
    MERGED,
  ],
];
