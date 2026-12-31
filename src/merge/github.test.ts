// What Wake says to GitHub and how it reads the answers (github.ts). The
// answers are gh's own, as it printed them for a real pull request.
import { describe, expect, test } from "bun:test";
import type { Spawned } from "../clean-git";
import { BASE, fix, HEAD, MADE, NEWER, open } from "../test-merge";
import { NoAnswer } from "./gh";
import { github, pullOf } from "./github";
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
      defaultBranchRef: { name: "main", target: { oid: BASE } },
      ...repository,
      pullRequest: {
        state: "OPEN",
        isDraft: false,
        headRefOid: HEAD,
        headRefName: fix.branch,
        baseRefName: "main",
        reviewDecision: null,
        mergeStateStatus: "CLEAN",
        isInMergeQueue: false,
        isMergeQueueEnabled: false,
        headRepository: { nameWithOwner: "Acme/Widgets" },
        mergeCommit: null,
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
        baseRef: { branchProtectionRule: null, rules: { totalCount: 0, nodes: [] }, ...baseRef },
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

/** The query's selections as a tree of names, its arguments left out. */
type Selected = { name: string; inner: Selected[] };
function selected(query: string): Selected[] {
  const words = query.replace(/\([^)]*\)/g, "").match(/\.\.\. on \w+|\w+|[{}]/g) ?? [];
  const inside = (): Selected[] => {
    const found: Selected[] = [];
    for (let word = words.shift(); word && word !== "}"; word = words.shift()) {
      if (word === "{") found.at(-1)?.inner.push(...inside());
      else found.push({ name: word, inner: [] });
    }
    return found;
  };
  return inside();
}

/** Every tree with one selection fewer, by what is gone. */
function* withoutOne(tree: Selected[], path = ""): Generator<[string, Selected[]]> {
  for (const [i, one] of tree.entries()) {
    const at = `${path}.${one.name}`;
    yield [at, tree.toSpliced(i, 1)];
    for (const [gone, inner] of withoutOne(one.inner, at)) {
      yield [gone, tree.with(i, { ...one, inner })];
    }
  }
}

/** What GitHub answers to those selections, of all that it has. */
function answered(all: unknown, tree: Selected[]): unknown {
  if (Array.isArray(all)) return all.map((one) => answered(one, tree));
  if (typeof all !== "object" || all === null) return all;
  const out: Fields = {};
  for (const { name, inner } of tree) {
    if (name.startsWith("...")) Object.assign(out, answered(all, inner));
    else if (name in all) out[name] = answered((all as Fields)[name], inner);
  }
  return out;
}

const rule = (type: string, parameters: unknown = null) => ({ type, parameters });
const only = (...allowed: string[]) => rule("PULL_REQUEST", { allowedMergeMethods: allowed });
const ruled = (...nodes: unknown[]) => ({ rules: { totalCount: nodes.length, nodes } });

// The PR 88 review, point 4: an answer without the review, the checks and the
// rules read as "none of them", and was merged.
describe("a part of the answer that isn't there is no answer", () => {
  const whole = answer(
    { mergeCommit: { oid: MADE } },
    {},
    {
      ...ruled(only("MERGE"), rule("DELETION"), rule("REQUIRED_STATUS_CHECKS", {})),
      branchProtectionRule: { requiresLinearHistory: false },
    },
  );

  test("the query asks for every part Wake goes by, and for nothing else", async () => {
    const { hub, asked } = gh(ran(whole));
    await hub.look(fix);
    const query = asked[0]?.find((one) => one.startsWith("query=")) ?? "";
    const tree = selected(query.replace(/^[^{]*\{/, ""));
    const { data } = whole as { data: unknown };
    expect(pullOf({ data: answered(data, tree) })).toEqual({
      ...open,
      methods: ["merge"],
      commit: MADE,
    });
    const gone = [...withoutOne(tree)];
    expect(gone.length).toBeGreaterThan(30);
    for (const [name, fewer] of gone) {
      expect([name, pullOf({ data: answered(data, fewer) })]).toEqual([name, null]);
    }
  });

  test("nor is one in a shape or with a word Wake doesn't know", async () => {
    for (const one of [
      answer({ reviewDecision: "" }),
      answer({ reviewDecision: "MAYBE" }),
      answer({ mergeStateStatus: "SPOTLESS" }),
      answer({ mergeStateStatus: null }),
      answer({ isDraft: null }),
      answer({ commits: { nodes: [] } }),
      answer({ commits: { nodes: [null] } }),
      answer({ commits: { nodes: [{ commit: { statusCheckRollup: {} } }] } }),
      answer({ commits: { nodes: [{ commit: { statusCheckRollup: { state: "FINE" } } }] } }),
      answer({}, { mergeCommitAllowed: null }),
      answer({}, { rebaseMergeAllowed: "true" }),
      answer({}, {}, { rules: null }),
      answer({}, {}, { rules: { totalCount: 101, nodes: [] } }),
      answer({}, {}, { branchProtectionRule: {} }),
      answer({}, {}, ruled(rule("PULL_REQUEST"))),
      answer({}, {}, ruled(rule("PULL_REQUEST", { allowedMergeMethods: null }))),
      answer({}, {}, ruled(only("MERGE", "OCTOPUS"))),
      { ...(answer() as Fields), errors: [{ message: "Something went wrong" }] },
    ]) {
      const { hub } = gh(ran(one));
      expect([one, await hub.look(fix).catch((error) => error)]).toEqual([
        one,
        expect.any(NoAnswer),
      ]);
    }
  });

  test("a null where GitHub says none is one", () => {
    const none = pullOf(answer({ commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }));
    expect(none).toEqual({ ...open, checks: null });
    for (const [pull, repository] of [
      [{ headRepository: null }, {}],
      [{ baseRef: null }, {}],
      [{}, { viewerPermission: null }],
      [{}, { viewerPermission: "TRIAGE" }],
    ] satisfies [Fields, Fields][]) {
      expect(judge(fix, pullOf(answer(pull, repository)))).toMatchObject({
        outcome: { merged: false },
      });
    }
  });
});

describe("the way of merging", () => {
  test("the branch's rules pick the way of merging, for an administrator too", () => {
    const methods = (baseRef: Fields) => pullOf(answer({}, {}, baseRef))?.methods;
    const rules = (...nodes: unknown[]) => methods(ruled(...nodes));
    expect(rules(only("SQUASH", "REBASE"))).toEqual(["squash", "rebase"]);
    expect(rules(only("SQUASH"), only("REBASE"))).toEqual([]);
    expect(rules(rule("REQUIRED_LINEAR_HISTORY"))).toEqual(["squash", "rebase"]);
    expect(methods({ branchProtectionRule: { requiresLinearHistory: true } })).not.toContain(
      "merge",
    );
  });
});

// The second PR 88 review, point 6: a rule of a kind Wake had never read about let a merge through.
describe("the branch's rules", () => {
  const unknown = (type: string) => pullOf(answer({}, {}, ruled(rule(type))))?.unknownRule;

  test("a kind that says nothing against a merge, or that Wake reads, is known", () => {
    for (const type of ["REQUIRED_STATUS_CHECKS", "MERGE_QUEUE", "DELETION", "NON_FAST_FORWARD"]) {
      expect([type, unknown(type)]).toEqual([type, null]);
    }
    expect(pullOf(answer({}, {}, ruled(only("MERGE"))))?.unknownRule).toBeNull();
  });

  test("any other is named, one GitHub adds tomorrow too", () => {
    for (const type of ["REQUIRED_SIGNATURES", "REQUIRED_DEPLOYMENTS", "UPDATE", "SOMETHING_NEW"]) {
      expect([type, unknown(type)]).toEqual([type, type]);
    }
    const among = answer({}, {}, ruled(rule("DELETION"), rule("CODE_SCANNING", {})));
    expect(judge(fix, pullOf(among))).toEqual({ rule: "CODE_SCANNING" });
  });

  test("don't matter once it is merged or closed: a merge by hand is still found", () => {
    const { rules } = ruled(rule("REQUIRED_SIGNATURES"));
    for (const baseRef of [{ rules }, { rules: null }]) {
      const merged = answer({ state: "MERGED", mergeCommit: { oid: MADE } }, {}, baseRef);
      expect(judge(fix, pullOf(merged))).toEqual({ outcome: { merged: true, commit: MADE } });
      expect(judge(fix, pullOf(answer({ state: "CLOSED" }, {}, baseRef)))).toMatchObject({
        outcome: { why: "closed" },
      });
    }
    expect(pullOf(answer({ state: "MERGED", mergeCommit: null }))).toBeNull();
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
