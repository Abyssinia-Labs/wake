// A dependency update that Wake merges with nobody looking (updates.ts), as
// the listener does it: only where its owner named what has to pass, only
// versions within their major, and only on top of the default branch.
import { describe, expect, test } from "bun:test";
import { asLiveFixes, type LiveFix } from "../contract-merge";
import { fakeApp, fakeGitHub, fix, HEAD, MADE } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, REPO } from "../test-merge-machine";
import {
  check,
  fakeAsked,
  fakeUpdates,
  MAJOR,
  named,
  OTHER,
  passed,
  REFRESHED,
  SAFE,
  update,
} from "../test-merge-updates";
import type { Asked } from "./asked";
import { NoAnswer } from "./gh";
import type { Pull } from "./judge";
import { WAIT_MS } from "./merges";
import { MOST_REFRESHED, REFRESH_MS } from "./updates";

const updates = { [DOMAIN]: { [REPO]: named("web") } };
/** Its owner allowed updates alone: no incidents, no live fixes. */
const alone = allowing({ incidents: {}, merges: {}, updates });

function scene(pull: Partial<Pull> = {}, start: Parameters<typeof fakeUpdates>[0] = {}) {
  const hub = fakeGitHub({ branch: update.branch, ...pull });
  const its = fakeUpdates(start);
  const app = fakeApp([update]);
  const one = machine(hub.github, alone, { updates: its.hub });
  const tick = (after = 0) => one.tick({ [DOMAIN]: app.place }, after);
  return { hub, its, app, one, tick };
}
const why = (reason: string) => [["up1", { merged: false, why: reason }]] as unknown;

test("a safe update is merged once, at its commit", async () => {
  const { hub, app, tick } = scene();
  await tick();
  await tick(MINUTE);
  expect(hub.made).toEqual([{ head: HEAD, method: "merge" }]);
  expect(app.told).toEqual([["up1", { merged: true, commit: MADE }]]);
});

describe("consent", () => {
  test("a live fix's doesn't bring it, and it doesn't bring a live fix's", async () => {
    const asked: [LiveFix, ReturnType<typeof allowing>, string][] = [
      [update, allowing(), "--updates --check"],
      [update, allowing({ updates, repos: {} }), "--updates --check"],
      [fix, alone, `wakectl merges allow ${REPO} --app ${DOMAIN}`],
    ];
    for (const [listed, config, line] of asked) {
      const hub = fakeGitHub({ branch: listed.branch });
      const app = fakeApp([listed]);
      const one = machine(hub.github, config);
      await one.tick({ [DOMAIN]: app.place });
      expect([hub.calls, app.told]).toEqual([[], []]);
      expect(one.notes.join()).toContain(line);
    }
  });

  test("taken back while GitHub is asked, it holds before the merge", async () => {
    const { hub, one, tick } = scene();
    hub.hooks.look = () => {
      one.state.config = allowing({ incidents: {}, merges: {} });
    };
    await tick();
    expect(hub.made).toEqual([]);
  });
});

describe("one is never the other", () => {
  test("a fix's branch isn't an update's, and an update's isn't a fix's", async () => {
    for (const listed of [
      { ...update, branch: fix.branch },
      { ...fix, branch: update.branch },
    ]) {
      const hub = fakeGitHub({ branch: listed.branch });
      const app = fakeApp([listed]);
      const one = machine(hub.github, allowing({ updates }), { updates: fakeUpdates().hub });
      await one.tick({ [DOMAIN]: app.place });
      expect(hub.made).toEqual([]);
      expect(app.told).toEqual([[listed.id, { merged: false, why: "branch" }]]);
    }
  });

  test("a rule this Wake doesn't know is read as nothing, never as a fix", () => {
    expect(asLiveFixes([{ ...fix, rule: "anything" }])).toEqual({ fixes: [], rejected: 1 });
    expect(asLiveFixes([update]).fixes).toEqual([update]);
  });
});

test("what a person has to look at is said at once, while the checks still run", async () => {
  for (const [files, reason] of [
    [MAJOR, "major"],
    [[...SAFE, { path: "src/auth.ts", before: "a", after: "b", isPlain: true }], "diff"],
  ] as const) {
    const { hub, its, app, tick } = scene({ status: "BLOCKED" }, { files: [...files] });
    its.at.checks = [check("web", "runs")];
    await tick();
    expect(app.told as unknown).toEqual(why(reason));
    expect(hub.made).toEqual([]);
  }
  // Added, removed or renamed: not versions alone either.
  const { its, app, tick } = scene();
  its.at.status = "added";
  await tick();
  expect(app.told as unknown).toEqual(why("diff"));
});

describe("the checks", () => {
  test("one reported by anybody else than who the owner named it from is the owner's to see", async () => {
    const { its, hub, app, tick } = scene();
    its.at.checks = [passed("web"), check("web", "passed", { from: OTHER })];
    await tick();
    expect(app.told as unknown).toEqual(why("checks"));
    expect(hub.made).toEqual([]);
  });

  test("one that never comes is waited for, then it is the owner's", async () => {
    const { its, hub, app, tick } = scene();
    its.at.checks = [];
    await tick();
    expect(app.told).toEqual([]);
    await tick(WAIT_MS);
    expect(app.told as unknown).toEqual(why("checks"));
    expect(hub.made).toEqual([]);
  });

  test("GitHub's word for all of them doesn't hold what passed, and a missing review does", async () => {
    const unstable = scene({ status: "UNSTABLE", checks: "FAILURE" });
    await unstable.tick();
    expect(unstable.hub.made).toHaveLength(1);
    for (const pull of [{ status: "BLOCKED" }, { review: "REVIEW_REQUIRED" }, { draft: true }]) {
      const held = scene(pull);
      await held.tick();
      expect([pull, held.app.told, held.hub.made] as unknown).toEqual([pull, why("checks"), []]);
    }
  });
});

describe("behind the default branch", () => {
  /** GitHub merges the default branch into it: another head, with the listed one in it. */
  const refreshes = ({ hub, its }: ReturnType<typeof scene>, head = REFRESHED) => {
    if (hub.at.pull) hub.at.pull = { ...hub.at.pull, head, status: "CLEAN" };
    its.at.made = head;
    its.at.refreshed += 1;
  };
  const asks = ({ its }: ReturnType<typeof scene>) =>
    its.calls.filter((call) => call === "refresh").length;

  test("it is brought up to date first, and merged at the commit that made", async () => {
    const s = scene({ status: "BEHIND" }, { behind: 3 });
    const { hub, its, app, one, tick } = s;
    its.hooks.refresh = () => {
      refreshes(s);
      its.at.behind = 0;
    };
    await tick();
    expect(asks(s)).toBe(1);
    // The app hasn't heard of the new commit yet: nothing is said of the old one.
    await tick(MINUTE);
    expect([app.told, hub.made]).toEqual([[], []]);
    expect(one.notes.join("\n")).toContain("waits for the app to list its new commit");
    app.list([{ ...update, id: "up2", head: REFRESHED }]);
    await tick();
    expect(hub.made).toEqual([{ head: REFRESHED, method: "merge" }]);
    expect(app.told).toEqual([["up2", { merged: true, commit: MADE }]]);
  });

  test("the same when GitHub's answer got lost, or Wake was restarted since", async () => {
    const lost = scene({}, { behind: 3 });
    lost.its.hooks.refresh = () => {
      refreshes(lost);
      throw new NoAnswer("connection reset");
    };
    await lost.tick();
    await lost.tick(MINUTE);
    expect([asks(lost), lost.app.told]).toEqual([1, []]);

    const restarted = scene({}, { behind: 3 });
    refreshes(restarted);
    await restarted.tick();
    expect([asks(restarted), restarted.app.told]).toEqual([0, []]);
    expect(restarted.one.notes.join()).toContain("waits for the app to list its new commit");
  });

  /** Wake is started again on the same machine: its memory is gone, its disk is not. */
  const restart = async (s: ReturnType<typeof scene>, asked: Asked, old?: typeof s.one) => {
    await old?.tick({});
    return machine(s.hub.github, alone, { updates: s.its.hub, asked });
  };

  test("asked once, it has ten minutes, also when Wake is restarted or its answer got lost", async () => {
    const s = scene({}, { behind: 1 });
    const asked = fakeAsked();
    s.its.hooks.refresh = () => {
      throw new NoAnswer("connection reset");
    };
    let one = await restart(s, asked);
    for (let i = 0; i < 4; i += 1) {
      await one.tick({ [DOMAIN]: s.app.place }, MINUTE);
      const { now } = one.state;
      one = await restart(s, asked, one);
      one.state.now = now;
    }
    expect([asks(s), s.app.told]).toEqual([1, []]);
    await one.tick({ [DOMAIN]: s.app.place }, REFRESH_MS);
    expect(asks(s)).toBe(2);
  });

  test("it is written down before GitHub is asked, and not asked when it can't be", async () => {
    const s = scene({}, { behind: 1 });
    const asked = fakeAsked();
    const kept: unknown[] = [];
    s.its.hooks.refresh = () => void kept.push(...asked.all);
    await (await restart(s, asked)).tick({ [DOMAIN]: s.app.place });
    expect(kept).toEqual([[`${REPO}#${update.pull}`, [{ head: HEAD, at: expect.any(Number) }]]]);

    const full = { ...fakeAsked(), add: () => Promise.reject(new Error("disk full")) };
    const next = scene({}, { behind: 1 });
    const one = await restart(next, full);
    await one.tick({ [DOMAIN]: next.app.place });
    expect([asks(next), next.hub.made, one.notes.join()]).toEqual([
      ...[0, []],
      expect.stringContaining("disk full"),
    ]);
  });

  test("GitHub says yes and does nothing: asked five times, then it is the owner's", async () => {
    for (const restarts of [false, true]) {
      const s = scene({}, { behind: 1 });
      const asked = fakeAsked();
      let one = await restart(s, asked);
      for (let i = 0; i < 12; i += 1) {
        await one.tick({ [DOMAIN]: s.app.place }, 60 * MINUTE);
        if (!restarts) continue;
        const { now } = one.state;
        one = await restart(s, asked, one);
        one.state.now = now;
      }
      expect(asks(s)).toBe(MOST_REFRESHED);
      expect(s.app.told.slice(0, 1) as unknown).toEqual(why("behind"));
    }
  });

  test("a default branch that never rests makes it the owner's, also across restarts", async () => {
    for (const restarts of [false, true]) {
      const s = scene({}, { behind: 1 });
      const asked = fakeAsked();
      let one = await restart(s, asked);
      for (let i = 0; i <= MOST_REFRESHED; i += 1) {
        const head = String(i).repeat(40);
        if (i > 0) refreshes(s, head);
        else if (s.hub.at.pull) s.hub.at.pull = { ...s.hub.at.pull, head };
        if (restarts) one = await restart(s, asked, one);
        s.app.list([{ ...update, id: `up${i}`, head }]);
        await one.tick({ [DOMAIN]: s.app.place });
      }
      expect(asks(s)).toBe(MOST_REFRESHED);
      expect(s.app.told).toEqual([[`up${MOST_REFRESHED}`, { merged: false, why: "behind" }]]);
    }
  });

  test("another push to it isn't that", async () => {
    const { app, tick } = scene({ head: REFRESHED });
    await tick();
    expect(app.told as unknown).toEqual(why("head"));
  });
});

test("the files are read once for the same two commits, however long the checks run", async () => {
  const { its, tick } = scene();
  its.at.checks = [check("web", "runs")];
  for (let i = 0; i < 3; i += 1) await tick(MINUTE);
  expect(its.calls.filter((call) => call === "change")).toHaveLength(3);
  expect(its.calls.filter((call) => call === "file package.json")).toHaveLength(1);
});
