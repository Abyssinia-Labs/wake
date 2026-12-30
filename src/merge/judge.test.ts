// What GitHub has to say before a live fix is merged (the spec's "What Wake
// merges"): the guard is Wake's own, whatever the app lists.
import { describe, expect, test } from "bun:test";
import { asKept, asLiveFixes, isFixBranch, type LiveFix } from "../contract-merge";
import { fix, HEAD, MADE, NEWER, open } from "../test-merge";
import { judge, type Pull } from "./judge";

const why = (over: Partial<Pull>, asked: Partial<LiveFix> = {}) => {
  const judged = judge({ ...fix, ...asked }, { ...open, ...over });
  if ("outcome" in judged) return judged.outcome.merged ? "merged" : judged.outcome.why;
  if ("rule" in judged) return `rule ${judged.rule}`;
  return "wait" in judged ? `wait ${judged.wait}` : `merge ${judged.merge}`;
};

test("a fix's own pull request at the commit that is live is merged", () => {
  expect(why({})).toBe("merge merge");
  expect(why({ status: "HAS_HOOKS", checks: null })).toBe("merge merge");
  expect(why({ methods: ["squash", "rebase"] })).toBe("merge squash");
});

describe("only a fix's branch of that repository into its default branch", () => {
  test("whatever the app lists", () => {
    for (const branch of ["main", "a-feature", "acme-7-incident-fix-", "x-incident-fix-1/y"]) {
      expect(why({ branch }, { branch })).toBe("branch");
    }
    // Listed as going into another branch, or GitHub has it going there.
    expect(why({ base: "release-2" }, { base: "release-2" })).toBe("branch");
    expect(why({ base: "release-2" })).toBe("branch");
    expect(why({}, { base: "release-2" })).toBe("branch");
    expect(why({ branch: "acme-8-incident-fix-1" })).toBe("branch");
    const own = "acme-7-incident-fix-1";
    expect(why({ defaultBranch: own, base: own }, { base: own })).toBe("branch");
  });
  test("not from a fork, a deleted one, or a repository that has another name now", () => {
    expect(why({ from: "evil/widgets" })).toBe("branch");
    expect(why({ from: null })).toBe("branch");
    expect(why({ repo: "acme/gadgets" })).toBe("branch");
  });
  test("nor is one that was merged into another branch ever reported as done", () => {
    expect(why({ state: "MERGED", commit: MADE, base: "release-2" })).toBe("branch");
  });
});

test("another commit than the one that is live is never merged", () => {
  expect(why({ head: NEWER })).toBe("head");
  expect(why({ head: NEWER, state: "MERGED", commit: MADE })).toBe("head");
});

test("merged by a person or another machine at that commit is done", () => {
  expect(judge(fix, { ...open, state: "MERGED", commit: MADE })).toEqual({
    outcome: { merged: true, commit: MADE },
  });
  // Whatever has changed around it since.
  for (const over of [{ defaultBranch: "trunk" }, { from: null }, { mayWrite: false }]) {
    expect([over, why({ state: "MERGED", commit: MADE, ...over })]).toEqual([over, "merged"]);
  }
  expect(why({ state: "MERGED" })).toBe("wait github");
  expect(why({ state: "CLOSED" })).toBe("closed");
});

test("nothing that holds it on GitHub is passed over, though an administrator could", () => {
  expect(why({ status: "DIRTY", checks: "FAILURE" })).toBe("conflict");
  for (const over of [
    { status: "BLOCKED" },
    { status: "BEHIND" },
    { status: "UNSTABLE" },
    { status: "SOMETHING_NEW" },
    { status: "BLOCKED", checks: "FAILURE" },
    // Not required by any rule, and still a failed check.
    { status: "UNSTABLE", checks: "FAILURE" },
    { status: "CLEAN", checks: "ERROR" },
    { draft: true },
    { queue: true },
    { review: "CHANGES_REQUESTED" },
    { review: "REVIEW_REQUIRED" },
    { methods: [] },
  ] satisfies Partial<Pull>[]) {
    expect([over, why(over)]).toEqual([over, "checks"]);
  }
});

test("checks that run and a GitHub still at it are waited for", () => {
  expect(why({ status: "BLOCKED", checks: "PENDING" })).toBe("wait checks");
  expect(why({ status: "UNSTABLE", checks: "EXPECTED" })).toBe("wait checks");
  expect(why({ status: "UNKNOWN" })).toBe("wait github");
});

test("a rule Wake doesn't know can't be told, unless something else already says no", () => {
  const rule = { unknownRule: "SOMETHING_NEW" };
  for (const over of [{}, { status: "BLOCKED" }, { methods: [] }]) {
    expect(why({ ...rule, ...over })).toBe("rule SOMETHING_NEW");
  }
  expect(why({ ...rule, status: "DIRTY" })).toBe("conflict");
  expect(why({ ...rule, checks: "FAILURE", status: "BLOCKED" })).toBe("checks");
  expect(why({ ...rule, head: NEWER })).toBe("head");
  expect(why({ ...rule, checks: "PENDING" })).toBe("wait checks");
});

test("a sign-in that can't see it or write there says so", () => {
  expect(judge(fix, null)).toEqual({ outcome: { merged: false, why: "rights" } });
  expect(why({ mayWrite: false })).toBe("rights");
  expect(why({ archived: true })).toBe("rights");
});

describe("what the app may list", () => {
  test("a whole row or none", () => {
    const { head: _head, ...headless } = fix;
    const bad = [
      headless,
      { ...fix, head: HEAD.slice(0, 7) },
      { ...fix, repo: "acme" },
      { ...fix, repo: "../x/y" },
      { ...fix, pull: 0 },
      { ...fix, pull: 1.5 },
      { ...fix, pull: "12" },
      { ...fix, branch: "refs/heads/x" },
      { ...fix, base: "--help" },
      { ...fix, id: "a/b" },
      null,
    ];
    const read = asLiveFixes([{ ...fix, repo: "Acme/Widgets", more: 1 }, ...bad]);
    expect(read).toEqual({ fixes: [fix], rejected: bad.length });
    expect(() => asLiveFixes({ fixes: [] })).toThrow("wake:toMerge");
    expect(asLiveFixes(Array(50).fill(fix)).fixes).toHaveLength(20);
  });
  test("a fix's branch by its name", () => {
    for (const name of ["gat-7-incident-fix-1", "x-incident-fix-12"]) {
      expect(isFixBranch(name)).toBe(true);
    }
    for (const name of [
      "incident-fix-1",
      "gat-7-incident-fix-0",
      "gat-7-incident-fix-1-more",
      "a/gat-7-incident-fix-1",
      "GAT-7-incident-fix-1",
      "gat-7-incident-fix-1\n",
    ]) {
      expect([name, isFixBranch(name)]).toEqual([name, false]);
    }
  });
  test("its answer is a plain yes or no", () => {
    expect([asKept({ taken: true }), asKept({ taken: false })]).toEqual([true, false]);
    expect(() => asKept(null)).toThrow("wake:merged");
  });
});
