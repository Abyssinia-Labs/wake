// The listener's part of a merge (merges.ts): once, never twice, and only
// where this machine's owner said so.
import { describe, expect, test } from "bun:test";
import { type Config, defaults } from "../config";
import { fakeApp, fakeGitHub, fix, HEAD, MADE, NEWER, open } from "../test-merge";
import { NoAnswer } from "./github";
import { fixKey, type KeptMerge, TELL_MS } from "./kept";
import { type MergePlace, Merges, type MergesDeps, MOST_REFUSED, WAIT_MS } from "./merges";

const DOMAIN = "acme.dev";
const REPO = fix.repo;
const pairing = {
  domain: DOMAIN,
  app: "acme",
  agent: { id: "a1", name: "Claude" },
  httpBase: "https://acme.dev",
  pairedAt: 1,
};
const allowing = (over: Partial<Config> = {}): Config => ({
  ...defaults(),
  apps: { [DOMAIN]: pairing, [`${DOMAIN}/codex`]: pairing },
  repos: { [DOMAIN]: [REPO] },
  incidents: { [DOMAIN]: [REPO] },
  merges: { [DOMAIN]: [REPO] },
  ...over,
});

/** A machine whose clock the test moves, with its own file of what it said. */
function machine(github: MergesDeps["github"], config = allowing(), file: KeptMerge[] = []) {
  const state = { now: 1_000_000, config, paused: false, file };
  const notes: string[] = [];
  const merges = new Merges({
    github,
    readConfig: async () => state.config,
    isPaused: () => state.paused,
    kept: async () => state.file,
    keep: async (one) => {
      state.file = [
        ...state.file.filter((other) => fixKey(other.domain, other) !== fixKey(one.domain, one)),
        one,
      ];
    },
    note: (line) => notes.push(line),
    now: () => state.now,
  });
  /** The listener's tick, `after` that long, and all that comes of it. */
  const tick = async (live: Record<string, MergePlace>, after = 0): Promise<void> => {
    state.now += after;
    merges.look(state.config, new Map(Object.entries(live)));
    await Bun.sleep(2);
  };
  return { state, notes, tick };
}

const MINUTE = 60_000;
const no = (why: string) => [["row1", { merged: false, why }]] as unknown;
const yes = [["row1", { merged: true, commit: MADE }]] as unknown;

test("a live fix is merged once, at its commit, and the app hears it once", async () => {
  const hub = fakeGitHub();
  const app = fakeApp();
  const one = machine(hub.github);
  for (let i = 0; i < 4; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
  expect(hub.made).toEqual([{ head: HEAD, method: "merge" }]);
  expect(app.told).toEqual(yes as never);
  expect(one.state.file).toMatchObject([{ told: true, outcome: { merged: true, commit: MADE } }]);
  expect(one.notes).toEqual([
    `acme/widgets#12 is merged, as ${MADE.slice(0, 7)}: the version that went live on acme.dev.`,
  ]);
  // Nor after a restart, while the app still lists it.
  app.list([fix]);
  const again = machine(hub.github, allowing(), one.state.file);
  await again.tick({ [DOMAIN]: app.place });
  expect(app.told).toHaveLength(1);
  expect(again.notes).toEqual([]);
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
    ["by a connection that went", (app) => Object.assign(app.app, { connected: false })],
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
      const seen = hub.calls.length;
      if (hub.at.pull) Object.assign(hub.at.pull, { status: "CLEAN", checks: "SUCCESS" });
      // Only the one that is listed now may be asked about: this GitHub has it on another branch.
      for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
      if (!how.includes("under the same id")) expect(hub.calls).toHaveLength(seen);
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
    app.app.connected = false;
    const one = machine(hub.github);
    await one.tick({ [DOMAIN]: app.place });
    app.none(false);
    app.app.connected = true;
    await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect(hub.calls).toEqual([]);
    app.list([fix]);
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
  expect(one.notes).toEqual([
    "Not merged: acme/widgets#12. Live on acme.dev, but it no longer applies to the default branch without a conflict.",
  ]);
});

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

describe("what may still change", () => {
  test("checks that run are waited for, and then it is merged", async () => {
    const hub = fakeGitHub({ status: "BLOCKED", checks: "PENDING" });
    const app = fakeApp();
    const one = machine(hub.github);
    for (let i = 0; i < 3; i += 1) await one.tick({ [DOMAIN]: app.place }, MINUTE);
    expect([hub.made, app.told]).toEqual([[], []]);
    expect(one.notes).toEqual(["acme/widgets#12 waits to be merged: its checks still run"]);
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
