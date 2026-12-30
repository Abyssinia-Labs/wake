// What must not change a merge's outcome (merges.ts): an answer that gets
// lost, one that never comes, a restart, what this machine wrote down, and
// another machine or agent of the same owner.
import { describe, expect, test } from "bun:test";
import { fakeApp, fakeGitHub, fix, HEAD, MADE, NEWER } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine, no, yes } from "../test-merge-machine";
import { NoAnswer } from "./github";

describe("GitHub's answer gets lost", () => {
  test("it is looked at before a word is said, and merged once", async () => {
    const hub = fakeGitHub();
    hub.hooks.answer = () => ({ refused: "unsure", says: "timeout" });
    const app = fakeApp();
    await machine(hub.github).tick({ [DOMAIN]: app.place });
    expect(hub.calls).toEqual(["look", "merge", "look"]);
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });

  test("and it can't be looked at either: nothing is said until it can", async () => {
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
    expect(app.told).toEqual([]);
    // Not "not merged": it was.
    expect(one.shown).toMatchObject([{ later: "not known yet: no network" }]);
    down = false;
    await one.tick({ [DOMAIN]: app.place }, 2 * MINUTE);
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });
});

describe("the app's answer gets lost", () => {
  test("the next look finds it merged and says so, a restart in between or not", async () => {
    for (const restart of [false, true]) {
      const hub = fakeGitHub();
      const app = fakeApp();
      app.hooks.tell = () => {
        app.app.reachable = false;
      };
      const one = machine(hub.github);
      await one.tick({ [DOMAIN]: app.place });
      expect([hub.made.length, app.told]).toEqual([1, []]);
      expect(one.notes.join()).toContain("hasn't confirmed what became of acme/widgets#12");
      app.hooks.tell = undefined;
      app.app.reachable = true;
      const after = restart ? machine(hub.github) : one;
      await after.tick({ [DOMAIN]: app.place }, MINUTE);
      expect(hub.calls).toEqual(["look", "merge", "look"]);
      expect([hub.made.length, app.told]).toEqual([1, yes as never]);
    }
  });

  test("and the app had kept it: it lists the fix no more, and that is the end", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    app.app.deaf = true;
    const one = machine(hub.github);
    for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, 60 * MINUTE);
    expect([hub.calls, app.told]).toEqual([["look", "merge"], yes as never]);
  });

  test("what GitHub says by then is what the app hears", async () => {
    const hub = fakeGitHub({ status: "DIRTY" });
    const app = fakeApp();
    app.app.reachable = false;
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    app.app.reachable = true;
    if (hub.at.pull) hub.at.pull.status = "CLEAN";
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect([hub.made.length, app.told]).toEqual([1, yes as never]);
  });

  test("an app that never confirms it is told less and less often, down to once an hour", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    let tells = 0;
    app.hooks.tell = () => {
      tells += 1;
      app.app.reachable = false;
    };
    const one = machine(hub.github);
    for (let i = 0; i < 24 * 60; i += 1) {
      one.state.now += MINUTE;
      if (i % 30 === 0 || i < 60) await one.tick({ [DOMAIN]: app.place });
    }
    expect(tells).toBeGreaterThan(20);
    expect(tells).toBeLessThan(32);
    expect(hub.made).toHaveLength(1);
  });
});

// The second PR 88 review, point 1: the list last heard can be an old one.
describe("the list is asked for anew right before the merge", () => {
  test("and a fix that isn't on it any more stays as it is", async () => {
    for (const now of [[], [{ ...fix, id: "row2" }], [{ ...fix, head: NEWER }], "nothing"]) {
      const hub = fakeGitHub();
      const app = fakeApp();
      hub.hooks.look = () => app.quietly(now);
      const one = machine(hub.github);
      await one.tick({ [DOMAIN]: app.place });
      expect([hub.calls, app.app.asked, app.told]).toEqual([["look"], 1, []]);
    }
  });

  test("no answer, a late one or an error is no merge, and it is tried again later", async () => {
    const answers = [
      () => new Promise(() => {}),
      () => Bun.sleep(60).then(() => [fix]),
      () => Promise.reject(new Error("offline")),
    ];
    for (const list of answers) {
      const hub = fakeGitHub();
      const app = fakeApp();
      app.hooks.list = list;
      const one = machine(hub.github);
      await one.tick({ [DOMAIN]: app.place });
      await Bun.sleep(80);
      expect([hub.calls, app.told]).toEqual([["look"], []]);
      expect(one.shown).toMatchObject([
        { later: "not merged yet, because acme.dev didn't answer whether it is still live" },
      ]);
      app.hooks.list = undefined;
      await one.tick({ [DOMAIN]: app.place }, MINUTE);
      expect(app.told).toEqual(yes as never);
    }
  });

  test("Wake paused, or the consent taken back, while the app answers", async () => {
    for (const change of ["pause", "consent"]) {
      const hub = fakeGitHub();
      const app = fakeApp();
      const one = machine(hub.github);
      app.hooks.list = () => {
        if (change === "pause") one.state.paused = true;
        else one.state.config = allowing({ merges: {} });
        return [fix];
      };
      await one.tick({ [DOMAIN]: app.place });
      expect([hub.calls, app.told]).toEqual([["look"], []]);
      // Taken back during the pause as well: resumed, it asks again.
      app.hooks.list = () => [];
      Object.assign(one.state, { paused: false, config: allowing() });
      await one.tick({ [DOMAIN]: app.place }, MINUTE);
      expect(hub.calls).toEqual(["look", "look"]);
    }
  });
});

// The third PR 88 review: a conflict was reported after the consent was gone.
describe("the consent taken back, or Wake paused, during a look", () => {
  const away = {
    consent: (one: ReturnType<typeof machine>) => {
      one.state.config = allowing({ merges: {} });
    },
    pause: (one: ReturnType<typeof machine>) => {
      one.state.paused = true;
    },
  };
  for (const [what, take] of Object.entries(away)) {
    test(`${what}: the app hears nothing of what was found`, async () => {
      for (const start of [{ status: "DIRTY" }, { state: "MERGED", commit: MADE }] as const) {
        const hub = fakeGitHub(start);
        const app = fakeApp();
        const one = machine(hub.github);
        hub.hooks.look = () => take(one);
        await one.tick({ [DOMAIN]: app.place });
        expect([hub.calls, app.told]).toEqual([["look"], []]);
      }
    });

    test(`${what}: but of a merge Wake has just made it does, its answer lost or not`, async () => {
      for (const lost of [false, true]) {
        const hub = fakeGitHub();
        const app = fakeApp();
        const one = machine(hub.github);
        hub.hooks.before = () => take(one);
        if (lost) hub.hooks.answer = () => ({ refused: "unsure", says: "timeout" });
        await one.tick({ [DOMAIN]: app.place });
        expect(app.told).toEqual(yes as never);
      }
    });
  }
});

test("one the app took back is looked at less and less often while the subscription is behind", async () => {
  const hub = fakeGitHub();
  const app = fakeApp();
  app.hooks.list = () => [];
  const one = machine(hub.github);
  for (let i = 0; i < 60; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
  // After 0, 1, 3, 7, 15 and 31 minutes.
  expect([hub.calls.length, app.app.asked, hub.made.length]).toEqual([6, 6, 0]);
});

test("a call that hangs holds up no other fix, in the same repository either", async () => {
  for (const hanging of ["list", "tell"] as const) {
    const other = { ...fix, id: "row2" };
    const [hub, app, second] = [fakeGitHub(), fakeApp(), fakeApp([other])];
    app.hooks[hanging] = () => new Promise(() => {});
    const config = allowing();
    const [pairing] = Object.values(config.apps);
    if (!pairing) throw new Error("no pairing");
    config.apps["other.dev"] = { ...pairing, domain: "other.dev" };
    for (const of of [config.repos, config.incidents, config.merges]) of["other.dev"] = [fix.repo];
    const one = machine(hub.github, config);
    await one.tick({ [DOMAIN]: app.place, "other.dev": second.place });
    await Bun.sleep(40);
    expect([hanging, second.told]).toEqual([hanging, [["row2", { merged: true, commit: MADE }]]]);
    expect(hub.made).toHaveLength(1);
  }
});

// The same review, point 2: the corrected fix got the first one's outcome.
test("another pull request under the same id is its own fix", async () => {
  const hub = fakeGitHub({ status: "DIRTY" });
  const app = fakeApp();
  app.hooks.tell = () => {
    if (app.app.fixes !== first) return;
    // Replaced while the word about the first one is on its way.
    if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", head: NEWER });
    app.list([{ ...fix, pull: 22, head: NEWER }]);
  };
  const first = app.app.fixes;
  await machine(hub.github).tick({ [DOMAIN]: app.place });
  const said = app.reports.map(({ pull, head, outcome }) => [pull, head, outcome.merged]);
  expect(said.sort()).toEqual([
    [12, HEAD, false],
    [22, NEWER, true],
  ]);
  expect(app.kept.get("row1")).toEqual({ merged: true, commit: MADE });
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
    // What the app lists doesn't change under them: both had their answer.
    app.hooks.list = () => [fix];
    const [mine, other] = [machine(hub.github), machine(hub.github)];
    await Promise.all([mine.tick({ [DOMAIN]: app.place }), other.tick({ [DOMAIN]: app.place })]);
    expect(hub.calls.slice(0, 2)).toEqual(["look", "look"]);
    expect(hub.calls.filter((one) => one === "merge")).toHaveLength(2);
    expect(hub.made).toHaveLength(1);
    // Both say the same of it, which the app takes.
    expect(app.told).toEqual([...(yes as never[]), ...(yes as never[])]);
  });

  test("a word of the other's from before the merge comes last, and changes nothing", async () => {
    const hub = fakeGitHub();
    const app = fakeApp();
    await machine(hub.github).tick({ [DOMAIN]: app.place });
    expect(app.take(fix, { merged: false, why: "conflict" })).toBe(false);
    expect(app.kept.get("row1")).toEqual({ merged: true, commit: MADE });
  });

  test("one that can't merge looks less and less often, and the other still merges it", async () => {
    const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
    const app = fakeApp();
    const able = machine(hub.github);
    let looks = 0;
    const blind = async () => {
      looks += 1;
      return null;
    };
    const unable = machine({ ...hub.github, look: blind });
    for (let i = 0; i < 60; i += 1) await unable.tick({ [DOMAIN]: app.place }, MINUTE);
    // After 0, 1, 3, 7, 15 and 31 minutes.
    expect(looks).toBe(6);
    expect(new Set(app.told.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(app.kept.get("row1")).toEqual({ merged: false, why: "rights" });
    if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", checks: "SUCCESS" });
    await able.tick({ [DOMAIN]: app.place });
    expect(app.kept.get("row1")).toEqual({ merged: true, commit: MADE });
  });
});

test("a machine that is signed in by now merges what it couldn't before", async () => {
  const hub = fakeGitHub();
  const app = fakeApp();
  let signedIn = false;
  const look: typeof hub.github.look = async (one) =>
    signedIn ? await hub.github.look(one) : null;
  const one = machine({ ...hub.github, look });
  await one.tick({ [DOMAIN]: app.place });
  expect(app.told).toEqual(no("rights") as never);
  signedIn = true;
  await one.tick({ [DOMAIN]: app.place }, MINUTE);
  expect(app.told).toEqual([...(no("rights") as never[]), ...(yes as never[])]);
});

test("two agents of this machine paired with the app: one asks GitHub", async () => {
  const hub = fakeGitHub();
  const [claude, codex] = [fakeApp(), fakeApp()];
  const live = { [DOMAIN]: claude.place, [`${DOMAIN}/codex`]: codex.place };
  await machine(hub.github).tick(live);
  expect(hub.calls).toEqual(["look", "merge"]);
  expect(claude.told.length + codex.told.length).toBe(1);
});
