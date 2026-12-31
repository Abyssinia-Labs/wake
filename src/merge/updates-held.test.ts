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
import { fakeAsked, fakeUpdates, named, OTHER, update } from "../test-merge-updates";
import { askedIn } from "./asked";
import { MOST_REFRESHED } from "./updates";

const consent = (updates: Config["updates"]): Config =>
  allowing({ incidents: {}, merges: {}, updates });
const alone = consent({ [DOMAIN]: { [REPO]: named("web") } });
const home = mkdtempSync(join(tmpdir(), "wake-held-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function scene(behind: number, asked: ReturnType<typeof askedIn> = fakeAsked()) {
  const hub = fakeGitHub({ branch: update.branch });
  const its = fakeUpdates({ behind });
  const app = fakeApp([update]);
  const one = machine(hub.github, alone, { updates: its.hub, asked });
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

  test("with what was kept of it unreadable, GitHub isn't asked, and that is said once", async () => {
    writeFileSync(join(home, "refreshes.json"), "{");
    const s = scene(1, askedIn({ home }));
    await s.tick();
    await Bun.sleep(20);
    await s.tick(60 * MINUTE);
    await Bun.sleep(20);
    expect([s.asks(), s.hub.made, s.app.told]).toEqual([0, [], []]);
    expect(s.one.notes.filter((line) => line.includes("can't be read"))).toHaveLength(1);
  });
});
