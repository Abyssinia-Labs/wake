// The checks of an update: how GitHub's answer is read, who reported each, and
// how they stand together (checks.ts); and who an owner's named ones are kept
// with (check-source.ts).
import { describe, expect, test } from "bun:test";
import type { Spawned } from "../clean-git";
import { HEAD } from "../test-merge";
import { CI, check, named, OTHER, passed, update } from "../test-merge-updates";
import { namedChecks } from "./check-source";
import { type Check, checksAt, standingOf } from "./checks";
import { type Gh, NoAnswer } from "./gh";

const ran = (out: unknown, code = 0, stderr = ""): Spawned =>
  ({ code, stdout: Buffer.from(JSON.stringify(out)), stderr }) as Spawned;
function gh(answer: Spawned | null) {
  const asked: string[][] = [];
  const ask: Gh = async (args) => {
    asked.push(args);
    return answer;
  };
  return { ask, asked };
}

const ACTIONS = {
  app: { databaseId: 1, name: "GitHub Actions" },
  workflowRun: { workflow: { databaseId: 2, name: "CI" } },
};
const LATEM = { app: { databaseId: 5, name: "latem-ci" }, workflowRun: null };
const AT = "2026-12-30T10:00:00Z";
const run = (name: string, conclusion: string | null, over: Record<string, unknown> = {}) => ({
  __typename: "CheckRun",
  ...{ name, conclusion, status: conclusion ? "COMPLETED" : "IN_PROGRESS" },
  ...{ completedAt: conclusion ? AT : null, checkSuite: ACTIONS },
  ...over,
});
const status = (context: string, state: string, creator: unknown = { login: "ada" }) => ({
  __typename: "StatusContext",
  ...{ context, state, createdAt: AT, creator },
});
const commit = (nodes: unknown[], totalCount = nodes.length) => ({
  statusCheckRollup: { contexts: { totalCount, nodes } },
});
const answer = (object: unknown) => ({ data: { repository: { object } } });

describe("GitHub's answer", () => {
  test("is each check by its name, of that very commit", async () => {
    const { ask, asked } = gh(
      ran(
        answer(
          commit([
            ...[run("web", "SUCCESS"), run("web", "CANCELLED"), run("e2e", null)],
            ...[run("lint", "TIMED_OUT"), run("deploy", "SKIPPED"), status("ci/build", "SUCCESS")],
            ...[status("ci/test", "PENDING"), status("ci/old", "ERROR")],
          ]),
        ),
      ),
    );
    expect((await checksAt(ask, update)).map((one) => `${one.name} ${one.state}`)).toEqual([
      ...["web passed", "web cancelled", "e2e runs", "lint failed", "deploy skipped"],
      ...["ci/build passed", "ci/test runs", "ci/old failed"],
    ]);
    expect(asked[0]).toContain(`head=${HEAD}`);
    expect(asked[0]?.join(" ")).not.toContain("mutation");
  });

  test("says who reported each: the workflow, else the app, else the account", async () => {
    const { ask } = gh(
      ran(
        answer(
          commit([
            ...[run("web", "SUCCESS"), run("web", "SUCCESS", { checkSuite: LATEM })],
            run("web", "SUCCESS", { checkSuite: { app: null, workflowRun: null } }),
            ...[status("web", "SUCCESS"), status("web", "SUCCESS", null)],
          ]),
        ),
      ),
    );
    expect((await checksAt(ask, update)).map((one) => one.from)).toEqual([
      CI,
      { id: "app:5", name: "latem-ci" },
      null,
      OTHER,
      null,
    ]);
  });

  test("is an empty list where there is none, and anything unclear is no answer", async () => {
    expect(await checksAt(gh(ran(answer({ statusCheckRollup: null }))).ask, update)).toEqual([]);
    const { completedAt: _, ...endless } = run("web", "SUCCESS");
    for (const one of [
      ran(answer(commit([run("web", "SUCCESS")], 101))),
      ran(answer(commit([{ __typename: "SomethingNew", name: "web" }]))),
      ran(answer(commit([run("web", null, { status: "COMPLETED" })]))),
      ran(answer(commit([endless]))),
      ran(answer(commit([run("web", "SUCCESS", { completedAt: null })]))),
      ran(answer(commit([run("web", "SUCCESS", { checkSuite: null })]))),
      ran(answer(commit([run("web", "SUCCESS", { checkSuite: { app: ACTIONS.app } })]))),
      ...[ran(answer(null)), ran(answer({}))],
      ran({ ...answer({ statusCheckRollup: null }), errors: [{ message: "x" }] }),
      ran("", 1, "gh: API rate limit exceeded (HTTP 403)"),
      null,
    ]) {
      await expect(checksAt(gh(one).ask, update)).rejects.toBeInstanceOf(NoAnswer);
    }
  });
});

describe("how they stand", () => {
  const web = (state: Check["state"], over?: Partial<Check>) => check("web", state, over);
  const e2e = (state: Check["state"], at: number, from: Check["from"] = CI) =>
    check("e2e", state, { at, from });

  test("each that was named has to pass, and none may fail", () => {
    const cases: [Check[], string][] = [
      [[web("passed")], "SUCCESS"],
      // GitHub calls this one a failure as a whole.
      [[web("skipped"), web("passed")], "SUCCESS"],
      [[web("passed"), check("changelog", "skipped")], "SUCCESS"],
      [[web("passed"), check("e2e", "failed")], "FAILURE"],
      [[web("passed"), web("failed")], "FAILURE"],
      [[web("passed"), check("e2e", "runs")], "PENDING"],
      [[web("skipped")], "PENDING"],
      [[passed("e2e")], "PENDING"],
      [[], "PENDING"],
    ];
    for (const [checks, stands] of cases) {
      expect([checks, standingOf(checks, named("web"))]).toEqual([checks, stands]);
    }
    expect(standingOf([passed("web")], named("web", "types"))).toBe("PENDING");
    expect(standingOf([passed("web")], [])).toBe("PENDING");
  });

  test("a named one counts from who reported it then, and holds from anybody else", () => {
    for (const from of [OTHER, { ...CI, id: "app:1/workflow:3" }, null]) {
      expect(standingOf([web("passed", { from })], named("web"))).toBe("FAILURE");
      expect(standingOf([web("passed"), web("passed", { from })], named("web"))).toBe("FAILURE");
      // It said nothing.
      expect(standingOf([web("passed"), web("skipped", { from })], named("web"))).toBe("SUCCESS");
    }
    const renamed = { ...CI, name: "Checks, GitHub Actions" };
    expect(standingOf([web("passed", { from: renamed })], named("web"))).toBe("SUCCESS");
  });

  test("a named one that was stopped holds until it has run again", () => {
    const web_ = (state: Check["state"], at: number, from: Check["from"] = CI) =>
      web(state, { at, from });
    const all = (...checks: Check[]) => standingOf(checks, named("web"));
    expect(all(web_("cancelled", 1))).toBe("PENDING");
    // Beside one that passed before it or at the same moment, of another workflow say.
    expect(all(web_("passed", 1), web_("cancelled", 2))).toBe("PENDING");
    expect(all(web_("passed", 1), web_("cancelled", 1))).toBe("PENDING");
    expect(all(web_("cancelled", 1), web_("passed", 2))).toBe("SUCCESS");
    expect(all(web_("cancelled", 1), web_("failed", 2))).toBe("FAILURE");
    expect(all(web_("cancelled", 1, OTHER), web_("passed", 2))).toBe("FAILURE");
    // Any other that was stopped says nothing, as ever.
    expect(all(web_("passed", 1), e2e("cancelled", 2))).toBe("SUCCESS");
  });

  test("another one that failed is made good only by the same one, run again since", () => {
    const all = (...checks: Check[]) => standingOf([web("passed"), ...checks], named("web"));
    expect(all(e2e("failed", 1), e2e("passed", 2))).toBe("SUCCESS");
    expect(all(e2e("passed", 2), e2e("failed", 1))).toBe("SUCCESS");
    // Passed first and failed since, at the same moment, or for somebody else.
    expect(all(e2e("failed", 2), e2e("passed", 1))).toBe("FAILURE");
    expect(all(e2e("failed", 1), e2e("passed", 1))).toBe("FAILURE");
    expect(all(e2e("failed", 1), e2e("passed", 2, OTHER))).toBe("FAILURE");
    expect(all(e2e("failed", 1, null), e2e("passed", 2, null))).toBe("FAILURE");
    expect(all(e2e("failed", 1), e2e("passed", 2), e2e("failed", 3))).toBe("FAILURE");
  });
});

describe("who a named check is kept with", () => {
  const pull = (checks: unknown[], over: Record<string, unknown> = {}) => ({
    ...{ baseRefName: "main", isCrossRepository: false },
    commits: { nodes: [{ commit: commit(checks) }] },
    ...over,
  });
  const there = (...nodes: unknown[]) =>
    gh(
      ran({
        data: { repository: { defaultBranchRef: { name: "main" }, pullRequests: { nodes } } },
      }),
    );
  const find = (one: ReturnType<typeof gh>, ...names: string[]) =>
    namedChecks(one.ask, "acme/widgets", names);

  test("is who reported it on the newest pull request where it ran", async () => {
    const one = there(
      // From a fork, into another branch, or skipped: these say nothing of it.
      pull([status("web", "SUCCESS")], { isCrossRepository: true }),
      pull([status("web", "SUCCESS")], { baseRefName: "next" }),
      pull([status("web", "PENDING"), run("types", "SKIPPED")].slice(1)),
      pull([run("web", "FAILURE"), run("types", null), run("web", "SUCCESS")]),
      pull([run("web", "SUCCESS", { checkSuite: LATEM })]),
    );
    expect(await find(one, "web", "types")).toEqual(named("web", "types"));
    expect(one.asked).toHaveLength(1);
    expect(one.asked[0]?.join(" ")).not.toContain("mutation");
  });

  test("is refused when that is nobody, somebody unknown or more than one", async () => {
    const web = pull([run("web", "SUCCESS")]);
    for (const [one, says] of [
      [there(web), 'No check named "Web"'],
      [there(), 'No check named "Web"'],
      [there(pull([status("Web", "SUCCESS", null)])), "doesn't say who reports"],
      [
        there(pull([run("Web", "SUCCESS"), status("Web", "SUCCESS")])),
        '"Web" in acme/widgets (CI, GitHub Actions; ada)',
      ],
      [
        there(pull([run("Web", "SUCCESS"), status("Web", "SUCCESS", null)])),
        "More than one reports",
      ],
      [gh(ran({}, 1, "gh: Could not resolve to a Repository")), "Could not resolve"],
      [gh(null), "gh isn't installed"],
    ] as const) {
      await expect(find(one, "Web")).rejects.toThrow(says);
    }
  });
});
