// The owner's own consent to merges, and what `wakectl` shows of them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { nextUpdates } from "../commands/merge-updates";
import { mergesLines, nextMerges } from "../commands/merges";
import { withoutRepo } from "../commands/repos";
import { statusLines } from "../commands/status";
import { type Config, defaults, mergesAllowed } from "../config";
import { consented, readUpdates, updateChecks } from "../consent";
import { NOT_MERGED } from "../contract-merge";
import { statusJson } from "../json";
import { MADE } from "../test-merge";
import { named } from "../test-merge-updates";
import type { Shown } from "./shown";

const colour = process.env.NO_COLOR;
beforeAll(() => {
  process.env.NO_COLOR = "1";
});
afterAll(() => {
  if (colour === undefined) delete process.env.NO_COLOR;
  else process.env.NO_COLOR = colour;
});

const APP = "acme.dev";
const running: Config = {
  ...defaults(),
  apps: {
    [APP]: {
      domain: APP,
      app: "acme",
      agent: { id: "a1", name: "Claude" },
      httpBase: "https://acme.dev",
      pairedAt: 1,
    },
  },
  repos: { [APP]: ["acme/widgets", "acme/gadgets"] },
  incidents: { [APP]: ["acme/widgets"] },
};

describe("consent", () => {
  test("is off by default, and another one doesn't bring it", () => {
    expect(defaults().merges).toEqual({});
    expect(mergesAllowed(running, APP, "acme/widgets")).toBe(false);
  });

  test("is for one repository of one app, where its incidents run", () => {
    const next = nextMerges(running, "allow", APP, "Acme/Widgets");
    expect(next.merges).toEqual({ [APP]: ["acme/widgets"] });
    expect(nextMerges(next, "allow", APP, "acme/widgets").merges).toEqual(next.merges);
    expect(mergesAllowed(next, APP, "ACME/widgets")).toBe(true);
    expect(mergesAllowed(next, "other.dev", "acme/widgets")).toBe(false);
    expect(mergesAllowed(next, APP, "acme/gadgets")).toBe(false);
    expect(() => nextMerges(running, "allow", APP, "acme/gadgets")).toThrow(
      `wakectl incidents allow acme/gadgets --app ${APP}`,
    );
    expect(nextMerges(next, "remove", APP, "acme/widgets").merges).toEqual({});
  });

  test("goes with the one it rests on, and doesn't come back by itself", () => {
    const next = nextMerges(running, "allow", APP, "acme/widgets");
    const without = { ...next, repos: withoutRepo(next.repos, APP, "acme/widgets") };
    expect(mergesAllowed(without, APP, "acme/widgets")).toBe(false);
    expect(consented(without).merges).toEqual({});
    expect(consented({ ...next, incidents: {} }).merges).toEqual({});
  });
});

describe("consent to dependency updates", () => {
  const allow = (config: Config, repo: string, ...checks: string[]) =>
    nextUpdates(config, "allow", APP, repo, named(...checks));

  test("is its own: it needs the approval and a check, not incidents", () => {
    expect(defaults().updates).toEqual({});
    const next = allow(running, "Acme/Gadgets", "web", "types");
    expect(next.updates).toEqual({ [APP]: { "acme/gadgets": named("web", "types") } });
    expect(updateChecks(next, APP, "acme/GADGETS")).toEqual(named("web", "types"));
    expect(updateChecks(next, "other.dev", "acme/gadgets")).toBeNull();
    expect([mergesAllowed(next, APP, "acme/gadgets"), next.merges]).toEqual([false, {}]);
    expect(
      updateChecks(nextMerges(running, "allow", APP, "acme/widgets"), APP, "acme/widgets"),
    ).toBeNull();
    expect(() => allow(running, "acme/gadgets")).toThrow("--check");
    expect(() => allow(running, "acme/gadgets", " ")).toThrow("--check");
    expect(() => allow(running, "acme/other", "web")).toThrow("wakectl repos allow acme/other");
  });

  test("goes one by one, and with the approval", () => {
    const both = allow(allow(running, "acme/widgets", "web"), "acme/gadgets", "ci");
    const one = nextUpdates(both, "remove", APP, "acme/widgets", []);
    expect(one.updates).toEqual({ [APP]: { "acme/gadgets": named("ci") } });
    expect(nextUpdates(one, "remove", APP, "acme/gadgets", []).updates).toEqual({});
    const without = { ...both, repos: withoutRepo(both.repos, APP, "acme/widgets") };
    expect(updateChecks(without, APP, "acme/widgets")).toBeNull();
    expect(consented(without).updates).toEqual({ [APP]: { "acme/gadgets": named("ci") } });
  });

  test("a line of the file that can't be read allows nothing, and not less than was said", () => {
    const web = named("web");
    const [one] = web;
    expect(
      readUpdates({
        [APP]: {
          "Acme/Widgets": web,
          ...{ "acme/gadgets": [], "../x": web, "acme/a": [7], "acme/b": ["web"] },
          // One of two: with the other left out, less would have to pass.
          "acme/c": [one, "types"],
          "acme/d": [one, { name: "types" }],
          "acme/e": [one, { name: "types", from: { id: "", name: "CI" } }],
        },
        "other.dev": ["acme/widgets"],
      }),
    ).toEqual({ [APP]: { "acme/widgets": web } });
    expect(readUpdates("yes")).toEqual({});
  });

  test("is shown with what has to pass", () => {
    const config = allow(running, "acme/widgets", "web");
    const lines = mergesLines(config, [], 0).join("\n");
    expect(lines).toContain("acme/widgets once passed: web (CI, GitHub Actions)");
    // It merges those, so not "nothing".
    expect(lines).toContain("Wake merges no live fixes here. To let it merge a fix");
    const input = { config, paused: false, state: null };
    expect(statusLines({ ...input, now: 0 }).join("\n")).toContain("Wake merges safe updates in");
    expect(statusJson(input).updates).toEqual({ [APP]: { "acme/widgets": ["web"] } });
  });
});

describe("what wakectl shows", () => {
  const last = { domain: APP, repo: "acme/widgets", at: 0 };
  const merged: Shown = { ...last, pull: 12, outcome: { merged: true, commit: MADE } };
  const now = 5 * 60_000;

  test("nothing yet: how to say so", () => {
    expect(mergesLines(running, [], now).join("\n")).toContain(
      "Wake merges nothing here. To let it merge a fix once it is live, one repository at a time: wakectl merges allow",
    );
  });

  test("where it may, the last ones first, and why one wasn't", () => {
    const next = nextMerges(running, "allow", APP, "acme/widgets");
    const later = "not merged yet, because this branch has a rule Wake doesn't know: SOMETHING_NEW";
    const lines = mergesLines(
      next,
      [
        merged,
        { ...last, pull: 13, outcome: { merged: false, why: "checks" } },
        { ...last, pull: 14, later },
      ],
      now,
    ).join("\n");
    expect(lines).toContain("acme.dev\n  ✓ acme/widgets");
    expect(lines).toContain(
      `acme/widgets#14 ${later} · 5 min\n    https://github.com/acme/widgets/pull/14`,
    );
    expect(lines).toMatch(/#13 not merged: GitHub's checks, reviews or rules hold it/);
    expect(lines).toContain("yours to do: https://github.com/acme/widgets/pull/13");
    expect(lines).toContain(`#12 merged as ${MADE.slice(0, 7)}`);
    expect(lines.indexOf("#13")).toBeLessThan(lines.indexOf("#12"));
  });

  test("every reason has its words", () => {
    for (const why of NOT_MERGED) {
      const one: Shown = { ...last, pull: 12, outcome: { merged: false, why } };
      const words = mergesLines(running, [one], now)[3];
      // Who can't see it can't say that it wasn't merged.
      if (why === "rights") expect(words).not.toContain("not merged");
      expect(words).toMatch(/(not merged: |#12 can't be seen )[a-zGi][^·]{20,}/);
    }
  });

  test("status says where, for a person and as JSON", () => {
    const config = nextMerges(running, "allow", APP, "acme/widgets");
    const input = { config, paused: false, state: null };
    expect(statusLines({ ...input, now }).join("\n")).toContain("Wake merges a live fix in");
    expect(statusJson(input).merges).toEqual({ [APP]: ["acme/widgets"] });
    expect(statusLines({ ...input, config: running, now }).join("\n")).not.toContain("merges");
  });
});
