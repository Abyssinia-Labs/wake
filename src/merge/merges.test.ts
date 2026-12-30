// The listener's part of a merge (merges.ts): once, never twice, and only
// where this machine's owner said so.
import { describe, expect, test } from "bun:test";
import { fakeApp, fakeGitHub, fix, HEAD, MADE, NEWER } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, no, REPO, yes } from "../test-merge-machine";
import { MOST_REFUSED, WAIT_MS } from "./merges";

test("a live fix is merged once, at its commit, and the app hears of which one it is", async () => {
  const hub = fakeGitHub();
  const app = fakeApp();
  const one = machine(hub.github);
  for (let i = 0; i < 4; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
  expect(hub.made).toEqual([{ head: HEAD, method: "merge" }]);
  const outcome = { merged: true, commit: MADE } as const;
  expect(app.reports).toEqual([{ id: "row1", pull: 12, head: HEAD, outcome }]);
  expect(one.shown).toEqual([
    { domain: DOMAIN, repo: REPO, pull: 12, at: 1_000_000 + MINUTE, outcome },
  ]);
  expect(one.notes).toEqual([`acme.dev: acme/widgets#12 merged as ${MADE.slice(0, 7)}`]);
});

describe("consent", () => {
  test("off by default: the app isn't even asked", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    for (const config of [
      allowing({ merges: {} }),
      allowing({ merges: { "other.dev": [REPO] } }),
    ]) {
      const one = machine(hub.github, config);
      await one.tick({ [DOMAIN]: app.place });
      expect([app.watching(), one.notes]).toEqual([0, []]);
    }
    expect(hub.calls).toEqual([]);
  });

  test("another repository, or one whose incidents were taken back, isn't merged and the app hears nothing", async () => {
    for (const config of [
      allowing({ merges: { [DOMAIN]: ["acme/other"] } }),
      allowing({ incidents: {} }),
      allowing({ repos: {} }),
    ]) {
      const hub = fakeGitHub();
      const app = fakeApp();
      const one = machine(hub.github, config);
      await one.tick({ [DOMAIN]: app.place });
      expect([hub.calls, app.told]).toEqual([[], []]);
      expect(one.notes.join()).toContain(`wakectl merges allow ${REPO} --app ${DOMAIN}`);
    }
  });

  test("taken back while GitHub is asked, it holds before the merge", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    const one = machine(hub.github);
    hub.hooks.look = () => {
      one.state.config = allowing({ merges: {} });
    };
    await one.tick({ [DOMAIN]: app.place });
    expect(hub.calls).toEqual(["look"]);
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect([app.watching(), app.told]).toEqual([0, []]);
  });

  test("a paused Wake merges nothing, and goes on when it is resumed", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    const one = machine(hub.github);
    one.state.paused = true;
    await one.tick({ [DOMAIN]: app.place });
    expect(hub.calls).toEqual([]);
    one.state.paused = false;
    await one.tick({ [DOMAIN]: app.place });
    expect(hub.made).toHaveLength(1);
  });
});

test("a fix the app takes off its list while GitHub is asked isn't merged", async () => {
  const hub = fakeGitHub();
  const app = fakeApp();
  hub.hooks.look = () => app.list([]);
  await machine(hub.github).tick({ [DOMAIN]: app.place });
  expect(hub.calls).toEqual(["look"]);
});

describe("a list that is withdrawn", () => {
  const ways: [string, (app: ReturnType<typeof fakeApp>) => void][] = [
    ["by a 404", (app) => app.none(true)],
    ["by an answer that didn't come", (app) => app.none(false)],
    ["by one Wake can't read", (app) => app.list({ fixes: [fix] })],
    ["by a connection that went", (app) => Object.assign(app.app, { reachable: false })],
    ["without the subscription hearing of it", (app) => app.quietly([])],
    ["for another pull request under the same id", (app) => app.list([{ ...fix, pull: 14 }])],
    [
      "for another branch under the same id",
      (app) => app.list([{ ...fix, branch: "x-incident-fix-2" }]),
    ],
  ];
  for (const [how, withdraw] of ways) {
    test(`${how}: what was on it isn't merged once its checks pass`, async () => {
      const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
      const app = fakeApp();
      const one = machine(hub.github);
      await one.tick({ [DOMAIN]: app.place });
      withdraw(app);
      if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", checks: "SUCCESS" });
      for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
      if (!how.includes("under the same id")) expect(hub.calls).not.toContain("merge");
      // Only the one that is listed now is asked about: this GitHub has it on another branch.
      else if (how.includes("branch")) expect(app.told).toEqual(no("branch") as never);
      if (!how.includes("pull request")) expect(hub.made).toEqual([]);
    });

    test(`${how}, while GitHub is asked`, async () => {
      const hub = fakeGitHub();
      const app = fakeApp();
      hub.hooks.look = () => {
        if (hub.calls.length === 1) withdraw(app);
      };
      const asked: number[] = [];
      const { github } = hub;
      const one = machine({
        ...github,
        merge: async (which, method) => {
          asked.push(which.pull);
          return await github.merge(which, method);
        },
      });
      await one.tick({ [DOMAIN]: app.place });
      expect(asked).not.toContain(fix.pull);
    });
  }

  test("counts again once it is back", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    app.app.reachable = false;
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    app.app.reachable = true;
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect(hub.made).toHaveLength(1);
  });
});

test("another head is refused, also when it moves just before the merge", async () => {
  const early = fakeGitHub({ head: NEWER });
  const app = fakeApp();
  await machine(early.github).tick({ [DOMAIN]: app.place });
  expect([early.calls, app.told]).toEqual([["look"], no("head") as never]);

  const late = fakeGitHub();
  late.hooks.before = () => {
    if (late.at.pull) late.at.pull.head = NEWER;
  };
  const other = fakeApp();
  await machine(late.github).tick({ [DOMAIN]: other.place });
  expect([late.made, other.told]).toEqual([[], no("head") as never]);
});

test("one that can't be done is said once, with its reason", async () => {
  const hub = fakeGitHub({ status: "DIRTY" });
  const app = fakeApp();
  const one = machine(hub.github);
  for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
  expect([hub.calls, app.told]).toEqual([["look"], no("conflict") as never]);
  // Nothing of the app's matters for that: it isn't asked for its list again.
  expect(app.app.asked).toBe(0);
  expect(one.notes).toEqual([
    "acme.dev: acme/widgets#12 not merged: it no longer applies to the default branch without a conflict",
  ]);
});

describe("what may still change", () => {
  test("checks that run are waited for, and then it is merged", async () => {
    const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
    const app = fakeApp();
    const one = machine(hub.github);
    for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect([hub.made, app.told]).toEqual([[], []]);
    expect(one.notes).toEqual([
      "acme.dev: acme/widgets#12 not merged yet, because its checks still run",
    ]);
    if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", checks: "SUCCESS" });
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect(app.told).toEqual(yes as never);
  });

  test("but not for ever", async () => {
    const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
    const app = fakeApp();
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    await one.tick({ [DOMAIN]: app.place }, WAIT_MS - MINUTE);
    expect(app.told).toEqual([]);
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect([hub.made, app.told]).toEqual([[], no("checks") as never]);
  });

  test("a refusal that passes is asked again, and one that stays is a rule's", async () => {
    for (const stays of [false, true]) {
      const hub = fakeGitHub();
      let refusals = 0;
      const { github } = hub;
      const one = machine({
        ...github,
        merge: async (...args) => {
          if (!stays && refusals === 1) return await github.merge(...args);
          refusals += 1;
          return { refused: "rules", says: "Base branch was modified (HTTP 405)" };
        },
      });
      const app = fakeApp();
      for (let i = 0; i < 10; i += 1) await one.tick({ [DOMAIN]: app.place }, 60 * MINUTE);
      expect(refusals).toBe(stays ? MOST_REFUSED : 1);
      expect(app.told).toEqual((stays ? no("checks") : yes) as never);
    }
  });

  test("a rule Wake doesn't know is named, and the app hears nothing", async () => {
    const hub = fakeGitHub({ unknownRule: "REQUIRED_SIGNATURES" });
    const app = fakeApp();
    const one = machine(hub.github);
    for (let i = 0; i < 5; i += 1) await one.tick({ [DOMAIN]: app.place }, 60 * MINUTE);
    expect([hub.calls, app.told]).toEqual([Array(5).fill("look"), []]);
    const later =
      "not merged yet, because this branch has a rule Wake doesn't know: REQUIRED_SIGNATURES";
    expect(one.notes).toEqual([`acme.dev: acme/widgets#12 ${later}`]);
    expect(one.shown.at(-1)).toMatchObject({ pull: 12, later });
  });
});

test("an app without it, or with a list Wake can't read, is said once and is no error", async () => {
  const hub = fakeGitHub();
  const without = fakeApp();
  without.app.missing = true;
  const one = machine(hub.github);
  await one.tick({ [DOMAIN]: without.place });
  await one.tick({ [DOMAIN]: without.place }, MINUTE);
  expect(one.notes).toEqual(["acme.dev doesn't say which fixes are live, so Wake merges none."]);
  const odd = fakeApp([{ ...fix, head: "main" }]);
  const two = machine(hub.github);
  await two.tick({ [DOMAIN]: odd.place });
  odd.list("nothing");
  expect(two.notes[0]).toContain("listed 1 fix to merge that Wake cannot read");
  expect(two.notes[1]).toContain("wake:toMerge");
  expect(hub.calls).toEqual([]);
});

test("a place that reconnects is watched anew, and one that is gone no more", async () => {
  const hub = fakeGitHub({ status: "UNKNOWN" });
  const one = machine(hub.github);
  const [before, after] = [fakeApp(), fakeApp()];
  await one.tick({ [DOMAIN]: before.place });
  await one.tick({ [DOMAIN]: after.place });
  expect([before.watching(), after.watching()]).toEqual([0, 1]);
  await one.tick({});
  expect(after.watching()).toBe(0);
});
