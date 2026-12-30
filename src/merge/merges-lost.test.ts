// What must not change a merge's outcome (merges.ts): an answer that gets
// lost, a restart, and another machine or agent of the same owner.
import { describe, expect, test } from "bun:test";
import { fakeApp, fakeGitHub, MADE, open } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, no, yes } from "../test-merge-machine";
import { NoAnswer } from "./github";
import { TELL_MS } from "./kept";

describe("an answer that gets lost", () => {
  test("GitHub's: it is looked at before a word is said, and merged once", async () => {
    const hub = fakeGitHub();
    hub.hooks.answer = () => ({ refused: "unsure", says: "timeout" });
    const app = fakeApp();
    await machine(hub.github).tick({ [DOMAIN]: app.place });
    expect(hub.calls).toEqual(["look", "merge", "look"]);
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });

  test("GitHub's, and it can't be looked at either: nothing is said until it can", async () => {
    const hub = fakeGitHub();
    hub.hooks.answer = () => ({ refused: "unsure", says: "timeout" });
    let down = false;
    hub.hooks.before = () => {
      down = true;
    };
    hub.hooks.look = () => {
      if (down) throw new NoAnswer("no network");
    };
    const app = fakeApp();
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    expect([app.told, one.state.file]).toEqual([[], []]);
    expect(one.notes.join()).toContain("can't tell yet how acme/widgets#12 stands");
    down = false;
    await one.tick({ [DOMAIN]: app.place }, 2 * MINUTE);
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });

  test("the app's: the merge isn't made again, only told again", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    app.app.reachable = false;
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    expect(one.state.file).toMatchObject([{ told: false, outcome: { merged: true } }]);
    app.app.reachable = true;
    // The listener restarted in between.
    const after = machine(hub.github, allowing(), one.state.file);
    await after.tick({ [DOMAIN]: app.place });
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });

  // The PR 88 review, point 2: a merge that was kept became `rights` after a restart.
  test("what was decided is what is told, whatever GitHub says by then", async () => {
    for (const [start, said] of [
      [{}, yes],
      [{ status: "DIRTY" }, no("conflict")],
    ] satisfies [object, unknown][]) {
      const hub = fakeGitHub(start);
      const app = fakeApp();
      app.app.reachable = false;
      const one = machine(hub.github);
      await one.tick({ [DOMAIN]: app.place });
      const asked = hub.calls.length;
      app.app.reachable = true;
      // Signed out by now, or free to merge by now.
      hub.at.pull = hub.made.length > 0 ? null : { ...open };
      const after = machine(hub.github, allowing(), one.state.file);
      await after.tick({ [DOMAIN]: app.place });
      expect(app.told).toEqual(said as never);
      expect(hub.calls).toHaveLength(asked);
      expect(after.state.file).toHaveLength(1);
    }
  });

  test("an app that never answers is told for a day, a restart in between or not", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    app.app.reachable = false;
    let tells = 0;
    const { tell } = app.place.merges;
    app.place.merges.tell = async (id, outcome) => {
      tells += 1;
      return await tell(id, outcome);
    };
    let one = machine(hub.github);
    let now = one.state.now;
    const until = now + TELL_MS;
    let last = now;
    for (let i = 0; i < 7 * 24 * 2; i += 1) {
      if (i % 5 === 0) {
        one = machine(hub.github, allowing(), one.state.file);
        one.state.now = now;
      }
      const before = tells;
      await one.tick({ [DOMAIN]: app.place }, 30 * MINUTE);
      now = one.state.now;
      if (tells > before) last = now;
    }
    expect(tells).toBeGreaterThan(5);
    expect(tells).toBeLessThan(60);
    expect(last).toBeLessThan(until + 30 * MINUTE);
    expect(hub.calls).toEqual(["look", "merge"]);
    expect(one.state.file).toMatchObject([{ told: false, outcome: { merged: true } }]);
    expect(one.notes.join()).toContain("never confirmed what became of acme/widgets#12");
  });
});

describe("two machines of one owner", () => {
  test("at the same moment: both see it open, one merges, the other finds it done", async () => {
    const hub = fakeGitHub();
    // Neither goes on before both have looked: each has its own turns, as two processes have.
    const both = Promise.withResolvers<void>();
    hub.hooks.look = async () => {
      if (hub.calls.filter((one) => one === "look").length >= 2) both.resolve();
      await both.promise;
    };
    const app = fakeApp();
    const [mine, other] = [machine(hub.github), machine(hub.github)];
    await Promise.all([mine.tick({ [DOMAIN]: app.place }), other.tick({ [DOMAIN]: app.place })]);
    expect(hub.calls.slice(0, 2)).toEqual(["look", "look"]);
    expect(hub.calls.filter((one) => one === "merge")).toHaveLength(2);
    expect(hub.made).toHaveLength(1);
    // Both say the same of it, which the app takes.
    expect(app.told).toEqual([...(yes as never[]), ...(yes as never[])]);
    for (const one of [mine, other]) expect(one.state.file).toMatchObject([{ told: true }]);
  });

  // The PR 88 review, point 5: `rights` of one took the fix from the other, whose checks still ran.
  test("one that can't merge says so once, and the other still does", async () => {
    const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
    const app = fakeApp();
    const able = machine(hub.github);
    const unable = machine({ ...hub.github, look: async () => null });
    const tick = async () => {
      await able.tick({ [DOMAIN]: app.place }, MINUTE);
      await unable.tick({ [DOMAIN]: app.place }, MINUTE);
    };
    for (let i = 0; i < 3; i += 1) await tick();
    expect(app.told).toEqual(no("rights") as never);
    if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", checks: "SUCCESS" });
    for (let i = 0; i < 3; i += 1) await tick();
    expect(hub.made).toHaveLength(1);
    expect(app.told).toEqual([...(no("rights") as never[]), ...(yes as never[])]);
    expect(app.kept.get("row1")).toEqual({ merged: true, commit: MADE });
  });
});

test("two agents of this machine paired with the app: one asks GitHub", async () => {
  const hub = fakeGitHub();
  const [claude, codex] = [fakeApp(), fakeApp()];
  const live = { [DOMAIN]: claude.place, [`${DOMAIN}/codex`]: codex.place };
  await machine(hub.github).tick(live);
  expect(hub.calls).toEqual(["look", "merge"]);
  expect(claude.told.length + codex.told.length).toBe(1);
});
