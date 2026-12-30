// What Wake says to GitHub and how it reads the answers (github.ts). The
// answers are gh's own, as it printed them for a real pull request.
import { describe, expect, test } from "bun:test";
import type { Spawned } from "../clean-git";
import { fix, HEAD, MADE, NEWER, open } from "../test-merge";
import { github, NoAnswer, pullOf } from "./github";
import { judge } from "./judge";

type Fields = Record<string, unknown>;
const answer = (pull: Fields = {}, repository: Fields = {}, baseRef: Fields = {}): unknown => ({
  data: {
    repository: {
      nameWithOwner: "Acme/Widgets",
      isArchived: false,
      viewerPermission: "ADMIN",
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: true,
      defaultBranchRef: { name: "main" },
      ...repository,
      pullRequest: {
        state: "OPEN",
        isDraft: false,
        headRefOid: HEAD,
        headRefName: fix.branch,
        baseRefName: "main",
        reviewDecision: "",
        mergeStateStatus: "CLEAN",
        isInMergeQueue: false,
        isMergeQueueEnabled: false,
        headRepository: { nameWithOwner: "Acme/Widgets" },
        mergeCommit: null,
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
        baseRef: { branchProtectionRule: null, rules: { nodes: [] }, ...baseRef },
        ...pull,
      },
    },
  },
});

const ran = (out: unknown, code = 0, stderr = ""): Spawned =>
  ({ code, stdout: Buffer.from(JSON.stringify(out)), stderr }) as Spawned;

function gh(...answers: (Spawned | null | Error)[]) {
  const asked: string[][] = [];
  const hub = github(async (args) => {
    asked.push(args);
    const next = answers.shift();
    if (next === undefined) throw new Error("asked once more than it should have been");
    if (next instanceof Error) throw next;
    return next;
  });
  return { hub, asked };
}

describe("looking", () => {
  test("asks github.com about that very repository and number", async () => {
    const { hub, asked } = gh(ran(answer()));
    expect(await hub.look(fix)).toEqual(open);
    const [args = []] = asked;
    expect(args.slice(0, 4)).toEqual(["api", "graphql", "--hostname", "github.com"]);
    expect(args.slice(-6)).toEqual(["-f", "owner=acme", "-f", "name=widgets", "-F", "pull=12"]);
    const query = args.find((one) => one.startsWith("query=")) ?? "";
    expect(query).toContain("followRenames: false");
    expect(query).not.toContain("mutation");
  });

  test("a sign-in that can't see it is a null, whatever way gh says so", async () => {
    const missing = { data: { repository: null }, errors: [{ type: "NOT_FOUND" }] };
    for (const one of [
      ran(missing, 1, "gh: Could not resolve to a Repository"),
      ran({ errors: [{ type: "FORBIDDEN" }] }, 1, "gh: Resource protected by SAML"),
      ran({ message: "Bad credentials" }, 1, "gh: Bad credentials (HTTP 401)"),
      ran("", 4, "To get started with GitHub CLI, please run:  gh auth login"),
      null,
    ]) {
      expect(await gh(one).hub.look(fix)).toBeNull();
    }
  });

  test("anything else is no answer, never a verdict", async () => {
    for (const one of [
      ran("", 1, "error connecting to api.github.com"),
      ran({}, 1, "gh: Bad gateway (HTTP 502)"),
      ran({}, 1, "gh: API rate limit exceeded (HTTP 403)"),
      ran({ data: {} }),
      ran(answer({ headRefOid: null })),
      ran(answer({ state: "HALF_OPEN" })),
    ]) {
      expect(gh(one).hub.look(fix)).rejects.toBeInstanceOf(NoAnswer);
    }
  });
});

describe("what isn't known counts against it", () => {
  test("a field GitHub left out never opens the way", () => {
    for (const [pull, repository] of [
      [{ isDraft: undefined }, {}],
      [{ isMergeQueueEnabled: undefined }, {}],
      [{ headRepository: null }, {}],
      [{}, { isArchived: undefined }],
      [{}, { viewerPermission: null }],
      [{}, { viewerPermission: "TRIAGE" }],
      [{}, { mergeCommitAllowed: null, squashMergeAllowed: undefined, rebaseMergeAllowed: "true" }],
    ] satisfies [Fields, Fields][]) {
      expect(judge(fix, pullOf(answer(pull, repository)))).toMatchObject({
        outcome: { merged: false },
      });
    }
  });

  test("the branch's rules pick the way of merging, for an administrator too", () => {
    const only = (...allowed: string[]) => ({
      type: "PULL_REQUEST",
      parameters: { allowedMergeMethods: allowed },
    });
    const methods = (baseRef: Fields) => pullOf(answer({}, {}, baseRef))?.methods;
    const rules = (...nodes: unknown[]) => methods({ rules: { nodes } });
    expect(rules(only("SQUASH", "REBASE"))).toEqual(["squash", "rebase"]);
    expect(rules(only("SQUASH"), only("REBASE"))).toEqual([]);
    expect(rules({ type: "REQUIRED_LINEAR_HISTORY", parameters: null })).toEqual([
      "squash",
      "rebase",
    ]);
    expect(methods({ branchProtectionRule: { requiresLinearHistory: true } })).not.toContain(
      "merge",
    );
  });
});

describe("merging", () => {
  test("names the one commit it may merge, and passes no rule over", async () => {
    const { hub, asked } = gh(ran({ merged: true, sha: MADE, message: "merged" }));
    expect(await hub.merge(fix, "squash")).toEqual({ commit: MADE });
    expect(asked).toEqual([
      [
        ...["api", "--hostname", "github.com", "--method", "PUT"],
        "repos/acme/widgets/pulls/12/merge",
        ...["-f", `sha=${HEAD}`, "-f", "merge_method=squash"],
      ],
    ]);
  });

  test("asks once, and says what kind of no it got", async () => {
    const said = async (one: Spawned | null | Error) => {
      const { hub, asked } = gh(one);
      const done = await hub.merge(fix, "merge");
      expect(asked).toHaveLength(1);
      return "refused" in done ? done.refused : "merged";
    };
    const refused = (http: number, what: string) => ran({}, 1, `gh: ${what} (HTTP ${http})`);
    expect(await said(refused(405, "Pull Request is not mergeable"))).toBe("rules");
    expect(await said(refused(409, "Head branch was modified"))).toBe("rules");
    expect(await said(refused(422, "Validation Failed"))).toBe("rules");
    expect(await said(refused(403, "Resource not accessible"))).toBe("rights");
    expect(await said(refused(404, "Not Found"))).toBe("rights");
    expect(await said(null)).toBe("rights");
    // It may have been merged all the same: the caller looks.
    expect(await said(refused(502, "Bad gateway"))).toBe("unsure");
    expect(await said(refused(403, "API rate limit exceeded"))).toBe("unsure");
    expect(await said(ran("", 1, "connection reset"))).toBe("unsure");
    expect(await said(new Error("timed out"))).toBe("unsure");
    expect(await said(ran({ merged: true }))).toBe("unsure");
    expect(await said(ran({ merged: true, sha: NEWER.slice(1) }))).toBe("unsure");
  });
});
