// What Wake asks GitHub about an update, and what it makes of the answers
// (github-update.ts). A part that is missing is never a "nothing".
import { describe, expect, test } from "bun:test";
import type { Spawned } from "../clean-git";
import { BASE, HEAD } from "../test-merge";
import { FROM, REFRESHED, update } from "../test-merge-updates";
import { NoAnswer } from "./gh";
import { githubUpdates, TooMany } from "./github-update";

const ran = (out: unknown, code = 0, stderr = ""): Spawned =>
  ({
    code,
    stdout: Buffer.from(typeof out === "string" ? out : JSON.stringify(out)),
    stderr,
  }) as Spawned;
function gh(...answers: (Spawned | null)[]) {
  const asked: string[][] = [];
  const hub = githubUpdates(async (args) => {
    asked.push(args);
    return answers.shift() ?? null;
  });
  return { hub, asked };
}

describe("the change", () => {
  const file = { filename: "package.json", status: "modified" };
  const commit = (...parents: string[]) => ({ parents: parents.map((sha) => ({ sha })) });
  // One of its own, and one that brought the base in.
  const commits = [commit(FROM), commit(HEAD, FROM)];
  const compared = {
    ...{ behind_by: 2, merge_base_commit: { sha: FROM }, files: [file] },
    ...{ commits, total_commits: 2 },
  };

  test("is what the head has that the base hasn't", async () => {
    const { hub, asked } = gh(ran(compared));
    const files = [{ path: "package.json", status: "modified" }];
    expect(await hub.change(update, BASE)).toEqual({ behind: 2, from: FROM, refreshed: 1, files });
    expect(asked[0]?.at(-1)).toBe(`repos/acme/widgets/compare/${BASE}...${HEAD}`);
  });

  test("with a part missing it is no answer, and with too many files no update", async () => {
    for (const gone of ["behind_by", "merge_base_commit", "files", "commits", "total_commits"]) {
      const { [gone]: _, ...rest } = compared as Record<string, unknown>;
      await expect(gh(ran(rest)).hub.change(update, BASE)).rejects.toBeInstanceOf(NoAnswer);
    }
    for (const many of [{ files: Array(300).fill(file) }, { total_commits: 300 }]) {
      const all = gh(ran({ ...compared, ...many }));
      await expect(all.hub.change(update, BASE)).rejects.toBeInstanceOf(TooMany);
    }
  });

  /** What GitHub's own files are in a commit: `100644 blob`, as git writes it. */
  const kind = (mode: number, type = "blob") => ({ file: { mode, type } });
  const kinds = (from: unknown, head: unknown) =>
    ran({ data: { repository: { from, head } } } as unknown);
  const [PLAIN, RUNS, LINK] = [0o100644, 0o100755, 0o120000];

  test("a file is read whole at both commits, and one that can't be is no answer", async () => {
    const plain = kinds(kind(PLAIN), kind(PLAIN));
    const { hub, asked } = gh(plain, ran("before"), ran("after"));
    const path = "packages/a b/package.json";
    expect(await hub.file(update, FROM, path)).toEqual({
      ...{ path, isPlain: true },
      ...{ before: "before", after: "after" },
    });
    expect(asked[0]).toEqual(
      expect.arrayContaining([`from=${FROM}`, `head=${HEAD}`, `path=${path}`]),
    );
    expect(asked.slice(1).map((args) => args.at(-1))).toEqual(
      [FROM, HEAD].map((at) => `repos/acme/widgets/contents/packages/a%20b/package.json?ref=${at}`),
    );
    const missing = gh(plain, ran("before"), ran("", 1, "gh: Not Found (HTTP 404)"));
    await expect(missing.hub.file(update, FROM, path)).rejects.toBeInstanceOf(NoAnswer);
  });

  test("whether there is a file in its newest commit", async () => {
    const answer = (head: unknown, file?: unknown) => ran({ data: { repository: { head, file } } });
    const commit = { oid: HEAD };
    const { hub, asked } = gh(answer(commit, { oid: FROM }), answer(commit, null));
    expect(await hub.has(update, "bun.lock")).toBe(true);
    expect(await hub.has(update, "bun.lock")).toBe(false);
    expect(asked[0]).toEqual(expect.arrayContaining([`head=${HEAD}`, `file=${HEAD}:bun.lock`]));
    for (const unclear of [answer(null, null), answer({}, null), answer(commit)]) {
      await expect(gh(unclear).hub.has(update, "bun.lock")).rejects.toBeInstanceOf(NoAnswer);
    }
  });

  test("a link isn't a file, nor is one that can be run since", async () => {
    const cases: [unknown, unknown, boolean][] = [
      [kind(PLAIN), kind(PLAIN), true],
      [kind(RUNS), kind(RUNS), true],
      [kind(RUNS), kind(PLAIN), true],
      [kind(PLAIN), kind(RUNS), false],
      [kind(PLAIN), kind(LINK), false],
      [kind(LINK), kind(LINK), false],
      [kind(LINK), kind(PLAIN), false],
      [kind(PLAIN), kind(0o160000, "commit"), false],
    ];
    for (const [from, head, isPlain] of cases) {
      const its = await gh(kinds(from, head), ran("a"), ran("b")).hub.file(update, FROM, "a");
      expect([from, head, its.isPlain]).toEqual([from, head, isPlain]);
    }
    for (const unclear of [{}, null, { file: null }, { file: { mode: "100644", type: "blob" } }]) {
      const its = gh(kinds(kind(PLAIN), unclear), ran("a"), ran("b")).hub.file(update, FROM, "a");
      await expect(its).rejects.toBeInstanceOf(NoAnswer);
    }
  });
});

test("bringing it up to date names the one commit it may be at", async () => {
  const { hub, asked } = gh(ran({ message: "Updating" }), ran({}, 1, "gh: x (HTTP 422)"));
  await hub.refresh(update);
  expect(asked[0]?.slice(-5)).toEqual([
    ...["--method", "PUT", "repos/acme/widgets/pulls/12/update-branch"],
    ...["-f", `expected_head_sha=${HEAD}`],
  ]);
  await expect(hub.refresh(update)).rejects.toBeInstanceOf(NoAnswer);
});

describe("a head is the listed one brought up to date", () => {
  const made = {
    committer: { login: "web-flow" },
    commit: { verification: { verified: true, reason: "valid" } },
  };
  const parents = [{ sha: HEAD }, { sha: FROM }];
  const isRefreshed = (commit: unknown, ahead_by: unknown = 0) => {
    const { hub, asked } = gh(ran(commit), ran({ ahead_by }));
    return { asked, answer: hub.isRefreshed(update, REFRESHED, BASE) };
  };

  test("when GitHub itself merged a commit of the base into it", async () => {
    const { asked, answer } = isRefreshed({ ...made, parents });
    expect(await answer).toBe(true);
    expect(asked.map((args) => args.at(-1))).toEqual([
      `repos/acme/widgets/commits/${REFRESHED}`,
      `repos/acme/widgets/compare/${BASE}...${FROM}`,
    ]);
  });

  test("and nothing else is", async () => {
    const unsigned = { ...made, commit: { verification: { verified: false, reason: "unsigned" } } };
    for (const commit of [
      { ...made, committer: { login: "ada" }, parents },
      { ...made, committer: null, parents },
      { ...unsigned, parents },
      { ...made, parents: [...parents].reverse() },
      { ...made, parents: parents.slice(0, 1) },
      { ...made, parents: [...parents, { sha: REFRESHED }] },
    ]) {
      expect([commit, await isRefreshed(commit).answer]).toEqual([commit, false]);
    }
    // Merged from a branch with something the base hasn't.
    expect(await isRefreshed({ ...made, parents }, 1).answer).toBe(false);
  });

  test("and what GitHub didn't say makes it neither", async () => {
    const signed = (verification: unknown) => ({ ...made, commit: { verification }, parents });
    for (const unclear of [
      ...[{}, { ...made }, { parents, committer: made.committer }],
      ...[signed(null), signed({ reason: "valid" }), signed({ verified: "true", reason: "valid" })],
      signed({ verified: false, reason: "gpgverify_unavailable" }),
      signed({ verified: false, reason: "gpgverify_error" }),
    ]) {
      await expect(isRefreshed(unclear).answer).rejects.toBeInstanceOf(NoAnswer);
    }
    for (const ahead of [null, "0", -1]) {
      const { answer } = isRefreshed({ ...made, parents }, ahead);
      await expect(answer).rejects.toBeInstanceOf(NoAnswer);
    }
  });
});
