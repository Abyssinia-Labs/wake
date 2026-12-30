// The owner's own consent to merges, and what `wakectl` shows of them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mergesLines, nextMerges } from "../commands/merges";
import { withoutRepo } from "../commands/repos";
import { statusLines } from "../commands/status";
import { type Config, defaults, mergesAllowed } from "../config";
import { consented } from "../consent";
import { NOT_MERGED } from "../contract-merge";
import { statusJson } from "../json";
import { HEAD, MADE } from "../test-merge";
import { type KeptMerge, TELL_MS } from "./kept";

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

describe("what wakectl shows", () => {
  const kept = (id: string, over: Partial<KeptMerge>): KeptMerge => ({
    domain: APP,
    id,
    repo: "acme/widgets",
    pull: 12,
    head: HEAD,
    branch: "acme-7-incident-fix-1",
    base: "main",
    at: 0,
    outcome: { merged: true, commit: MADE },
    told: true,
    ...over,
  });
  const now = 5 * 60_000;

  test("nothing yet: how to say so", () => {
    expect(mergesLines(running, [], now).join("\n")).toContain(
      "Wake merges nothing here. To let it merge a fix once it is live, one repository at a time: wakectl merges allow",
    );
  });

  test("where it may, the last ones first, and why one wasn't", () => {
    const next = nextMerges(running, "allow", APP, "acme/widgets");
    const lines = mergesLines(
      next,
      [
        kept("one", {}),
        kept("two", { pull: 13, outcome: { merged: false, why: "checks" }, told: false }),
      ],
      now,
    ).join("\n");
    expect(lines).toContain("acme.dev\n  ✓ acme/widgets");
    expect(lines).toMatch(/#13 not merged: GitHub's checks, reviews or rules hold it/);
    expect(lines).toContain("acme.dev: delivery not confirmed");
    // A day on, Wake has stopped telling it.
    const later = mergesLines(next, [kept("two", { told: false })], TELL_MS).join("\n");
    expect(later).toContain("acme.dev never confirmed it");
    expect(lines).toContain("https://github.com/acme/widgets/pull/13");
    expect(lines).toContain(`#12 merged as ${MADE.slice(0, 7)}`);
    expect(lines.indexOf("#13")).toBeLessThan(lines.indexOf("#12"));
  });

  test("every reason has its words", () => {
    for (const why of NOT_MERGED) {
      const [, , , line] = mergesLines(
        running,
        [kept("x", { outcome: { merged: false, why } })],
        now,
      );
      expect(line).toMatch(/not merged: [a-zGi][^·]{20,}/);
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
