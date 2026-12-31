// What holds an update at the last moment, before Wake asks GitHub to bring it
// up to date or to merge it, and how often it asks at all (merges.ts,
// updates.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config";
import { fakeApp, fakeGitHub, NEWER } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, REPO } from "../test-merge-machine";
import {
  check,
  fakeAsked,
  fakeUpdates,
  named,
  OTHER,
  published,
  update,
} from "../test-merge-updates";
import { type Asked, askedIn } from "./asked";
import { NoAnswer } from "./gh";
import type { Registry } from "./registry";
import { MOST_REFRESHED } from "./updates";

const consent = (updates: Config["updates"]): Config =>
  allowing({ incidents: {}, merges: {}, updates });
const alone = consent({ [DOMAIN]: { [REPO]: named("web") } });
const home = mkdtempSync(join(tmpdir(), "wake-held-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function scene(behind: number, asked: Asked = fakeAsked(), registry: Registry = published) {
  const hub = fakeGitHub({ branch: update.branch });
  const its = fakeUpdates({ behind });
  const app = fakeApp([update]);
  const one = machine(hub.github, alone, { updates: its.hub, asked, registry });
  const tick = (after = 0) => one.tick({ [DOMAIN]: app.place }, after);
  const asks = () => its.calls.filter((call) => call === "refresh").length;
  return { hub, its, app, one, tick, asks };
}
type Scene = ReturnType<typeof scene>;

describe("while GitHub is looked at, and before anything changes there", () => {
  const cases: [what: string, change: (s: Scene) => void][] = [
    ["the app takes it back, and the list last heard doesn't say so", ({ app }) => app.quietly([])],
    [
      "the app lists another commit",
      ({ app }) => app.quietly([{ ...update, id: "up2", head: NEWER }]),
    ],
    ["the app can't be reached", ({ app }) => void Object.assign(app.app, { reachable: false })],
    ["Wake is paused", ({ one }) => void Object.assign(one.state, { paused: true })],
    [
      "the consent is taken back",
      ({ one }) => void Object.assign(one.state, { config: consent({}) }),
    ],
    [
      "another check has to pass",
      ({ one }) =>
        void Object.assign(one.state, {
          config: consent({ [DOMAIN]: { [REPO]: named("web", "types") } }),
        }),
    ],
    [
      "the check has to come from somebody else",
      ({ one }) =>
        void Object.assign(one.state, {
          config: consent({ [DOMAIN]: { [REPO]: [{ name: "web", from: OTHER }] } }),
        }),
    ],
  ];
  test.each(cases)("%s: neither brought up to date nor merged", async (_, change) => {
    for (const behind of [1, 0]) {
      const s = scene(behind);
      s.hub.hooks.look = () => change(s);
      await s.tick();
      expect([behind, s.asks(), s.hub.made, s.app.told]).toEqual([behind, 0, [], []]);
    }
  });

  test.each(cases)(
    "%s, as it is written down that GitHub is asked: it isn't",
    async (_, change) => {
      const asked = fakeAsked();
      const s = scene(1, {
        of: asked.of,
        add: async (...one) => {
          await asked.add(...one);
          change(s);
        },
      });
      await s.tick();
      expect([s.asks(), asked.all.size, s.app.told]).toEqual([0, 1, []]);
    },
  );

  test.each(cases)("%s: nothing is refused by what held before", async (_, change) => {
    const s = scene(0);
    s.its.at.checks = [check("web", "failed")];
    s.hub.hooks.look = () => change(s);
    await s.tick();
    expect([s.app.reports, s.one.shown.filter((one) => "outcome" in one)]).toEqual([[], []]);
  });

  test("the same refusal is said when all that still holds", async () => {
    const s = scene(0);
    s.its.at.checks = [check("web", "failed")];
    await s.tick();
    expect(s.app.told).toEqual([["up1", { merged: false, why: "checks" }]]);
  });

  test("with nothing in the way it is", async () => {
    const [late, ready] = [scene(1), scene(0)];
    await late.tick();
    await ready.tick();
    expect([late.asks(), ready.hub.made.length]).toEqual([1, 1]);
  });
});

describe("how often one is brought up to date", () => {
  test("counts for the pull request, also when its branch was written anew each time", async () => {
    const s = scene(1);
    for (let i = 0; i <= MOST_REFRESHED; i += 1) {
      const head = String(i).repeat(40);
      if (s.hub.at.pull) s.hub.at.pull = { ...s.hub.at.pull, head };
      s.app.list([{ ...update, id: `up${i}`, head }]);
      await s.tick(MINUTE);
    }
    expect(s.asks()).toBe(MOST_REFRESHED);
    expect(s.app.told).toEqual([[`up${MOST_REFRESHED}`, { merged: false, why: "behind" }]]);
  });

  test("isn't counted twice, by GitHub and here", async () => {
    const asked = fakeAsked();
    // Four that GitHub did, as this machine asked for them.
    const asks = [1, 2, 3, 4].map((at) => ({ head: String(at).repeat(40), at }));
    asked.all.set(`${REPO}#${update.pull}`, asks);
    const s = scene(1, asked);
    s.its.at.refreshed = 4;
    await s.tick();
    expect([s.asks(), s.app.told]).toEqual([1, []]);
  });

  test("says neither more than it did, nor who did it", async () => {
    const s = scene(1);
    s.its.at.refreshed = MOST_REFRESHED;
    await s.tick();
    expect([s.asks(), s.app.told]).toEqual([0, [["up1", { merged: false, why: "behind" }]]]);
    expect(s.one.notes.join()).toContain("still behind the default branch after five tries");
  });
});

describe("what was kept of it can't be read, or is of an earlier Wake", () => {
  const file = join(home, "refreshes.json");
  test.each([
    ["cut off", "{"],
    ["times alone", JSON.stringify({ [`${REPO}#12 ${update.head}`]: [1, 2] })],
  ])("%s: wakectl merges says what to do, and GitHub is left alone", async (_, text) => {
    writeFileSync(file, text);
    const s = scene(1, askedIn({ home }));
    const tick = async (after = 0) => {
      await s.tick(after);
      await Bun.sleep(15);
    };
    await tick();
    const looked = s.hub.calls.length;
    for (let i = 0; i < 4; i += 1) await tick(120 * MINUTE);
    expect([s.asks(), s.hub.made, s.app.told, s.hub.calls.length]).toEqual([0, [], [], looked]);
    expect(s.one.shown.map((one) => "later" in one && one.later)).toContainEqual(
      expect.stringContaining(`Remove ${file}`),
    );
    expect(s.one.notes.filter((line) => line.includes(`Remove ${file}`))).toHaveLength(1);

    rmSync(file);
    await tick(120 * MINUTE);
    expect(s.asks()).toBe(1);
  });

  test("one that has all of the default branch needs none of it", async () => {
    writeFileSync(file, "{");
    const s = scene(0, askedIn({ home }));
    await s.tick();
    expect(s.hub.made).toHaveLength(1);
  });
});

test("a second lockfile that the update leaves behind: a person looks at it", async () => {
  const s = scene(0);
  s.its.at.there = ["package-lock.json"];
  await s.tick();
  expect([s.hub.made, s.app.told]).toEqual([[], [["up1", { merged: false, why: "diff" }]]]);
});

test("a lockfile with no manifest beside it: a person looks at it, and nothing waits", async () => {
  const s = scene(0);
  s.its.at.files = s.its.at.files.filter((one) => one.path !== "package.json");
  await s.tick();
  expect([s.hub.made, s.app.told]).toEqual([[], [["up1", { merged: false, why: "diff" }]]]);
});

describe("npm's registry", () => {
  test("says something else than the lockfile: a person looks at it", async () => {
    const s = scene(0, fakeAsked(), async (name, version) => {
      const its = await published(name, version);
      return { published: { ...Object(its?.published), dependencies: { evil: "*" } } };
    });
    await s.tick();
    expect([s.hub.made, s.app.told]).toEqual([[], [["up1", { merged: false, why: "diff" }]]]);
  });

  test("doesn't answer: nothing is merged or refused, and it is tried again", async () => {
    const at = { isDown: true };
    const s = scene(0, fakeAsked(), async (name, version) => {
      if (at.isDown) throw new NoAnswer("npm's registry didn't say what zod@4.6.7 is");
      return await published(name, version);
    });
    await s.tick();
    expect([s.hub.made, s.app.told]).toEqual([[], []]);
    expect(s.one.notes.join()).toContain("not known yet: npm's registry didn't say");
    at.isDown = false;
    await s.tick(2 * MINUTE);
    expect(s.hub.made).toHaveLength(1);
  });
});
