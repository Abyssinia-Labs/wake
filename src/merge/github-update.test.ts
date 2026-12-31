// What Wake asks GitHub about an update, and what it makes of the answers
// (github-update.ts). A part that is missing is never a "nothing".
import { describe, expect, test } from "bun:test";
import type { Spawned } from "../clean-git";
import { HEAD } from "../test-merge";
import { FROM, REFRESHED, update } from "../test-merge-updates";
import { NoAnswer } from "./github";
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

const run = (name: string, status: string, conclusion: string | null) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
});
const context = (name: string, state: string) => ({
  __typename: "StatusContext",
  context: name,
  state,
});
const rollup = (nodes: unknown[], totalCount = nodes.length) => ({
  data: { repository: { object: { statusCheckRollup: { contexts: { totalCount, nodes } } } } },
});

describe("the checks", () => {
  test("each by its name, of that very commit", async () => {
    const { hub, asked } = gh(
      ran(
        rollup([
          run("web", "COMPLETED", "SUCCESS"),
          run("web", "COMPLETED", "CANCELLED"),
          run("e2e", "IN_PROGRESS", null),
          run("lint", "COMPLETED", "TIMED_OUT"),
          run("deploy", "COMPLETED", "SKIPPED"),
          context("ci/build", "SUCCESS"),
          context("ci/test", "PENDING"),
          context("ci/old", "ERROR"),
        ]),
      ),
    );
    expect((await hub.checks(update)).map((one) => `${one.name} ${one.state}`)).toEqual([
      ...["web passed", "web skipped", "e2e runs", "lint failed", "deploy skipped"],
      ...["ci/build passed", "ci/test runs", "ci/old failed"],
    ]);
    expect(asked[0]).toContain(`head=${HEAD}`);
    expect(asked[0]?.join(" ")).not.toContain("mutation");
  });

  test("none is an empty list, and anything unclear is no answer", async () => {
    const none = { data: { repository: { object: { statusCheckRollup: null } } } };
    expect(await gh(ran(none)).hub.checks(update)).toEqual([]);
    for (const one of [
      ran(rollup([run("web", "COMPLETED", "SUCCESS")], 101)),
      ran(rollup([{ __typename: "SomethingNew", name: "web" }])),
      ran(rollup([run("web", "COMPLETED", null)])),
      ran({ data: { repository: { object: null } } }),
      ran({ data: { repository: { object: {} } } }),
      ran({ ...none, errors: [{ message: "x" }] }),
      ran("", 1, "gh: API rate limit exceeded (HTTP 403)"),
      null,
    ]) {
      const error = await gh(one)
        .hub.checks(update)
        .catch((e) => e);
      expect([one, error]).toEqual([one, expect.any(NoAnswer)]);
    }
  });
});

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
    expect(await hub.change(update)).toEqual({ behind: 2, from: FROM, refreshed: 1, files });
    expect(asked[0]?.at(-1)).toBe(`repos/acme/widgets/compare/main...${HEAD}`);
  });

  test("with a part missing it is no answer, and with too many files no update", async () => {
    for (const gone of ["behind_by", "merge_base_commit", "files", "commits"]) {
      const { [gone]: _, ...rest } = compared as Record<string, unknown>;
      expect(gh(ran(rest)).hub.change(update)).rejects.toBeInstanceOf(NoAnswer);
    }
    for (const many of [{ files: Array(300).fill(file) }, { total_commits: 300 }]) {
      const all = gh(ran({ ...compared, ...many }));
      expect(all.hub.change(update)).rejects.toBeInstanceOf(TooMany);
    }
  });

  test("a file is read whole at both commits, and one that can't be is no answer", async () => {
    const { hub, asked } = gh(ran("before"), ran("after"));
    const path = "packages/a b/package.json";
    expect(await hub.file(update, FROM, path)).toEqual({ path, before: "before", after: "after" });
    expect(asked.map((args) => args.at(-1))).toEqual(
      [FROM, HEAD].map((at) => `repos/acme/widgets/contents/packages/a%20b/package.json?ref=${at}`),
    );
    const missing = gh(ran("before"), ran("", 1, "gh: Not Found (HTTP 404)"));
    expect(missing.hub.file(update, FROM, path)).rejects.toBeInstanceOf(NoAnswer);
  });
});

test("bringing it up to date names the one commit it may be at", async () => {
  const { hub, asked } = gh(ran({ message: "Updating" }), ran({}, 1, "gh: x (HTTP 422)"));
  await hub.refresh(update);
  expect(asked[0]?.slice(-5)).toEqual([
    ...["--method", "PUT", "repos/acme/widgets/pulls/12/update-branch"],
    ...["-f", `expected_head_sha=${HEAD}`],
  ]);
  expect(hub.refresh(update)).rejects.toBeInstanceOf(NoAnswer);
});

describe("a head is the listed one brought up to date", () => {
  const made = { committer: { login: "web-flow" }, commit: { verification: { verified: true } } };
  const parents = [{ sha: HEAD }, { sha: FROM }];
  const isRefreshed = (commit: unknown, ahead_by: unknown = 0) => {
    const { hub, asked } = gh(ran(commit), ran({ ahead_by }));
    return { asked, answer: hub.isRefreshed(update, REFRESHED) };
  };

  test("when GitHub itself merged a commit of the base into it", async () => {
    const { asked, answer } = isRefreshed({ ...made, parents });
    expect(await answer).toBe(true);
    expect(asked.map((args) => args.at(-1))).toEqual([
      `repos/acme/widgets/commits/${REFRESHED}`,
      `repos/acme/widgets/compare/main...${FROM}`,
    ]);
  });

  test("and nothing else is", async () => {
    const unsigned = { ...made, commit: { verification: { verified: false } } };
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
    for (const unclear of [{}, { ...made }, { parents, committer: made.committer }]) {
      expect(isRefreshed(unclear).answer).rejects.toBeInstanceOf(NoAnswer);
    }
  });
});
