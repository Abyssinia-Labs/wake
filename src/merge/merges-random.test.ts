// Merges in orders nobody thought of: everything that can change while Wake
// works does, between its steps too, on one machine or two. The seeds are
// fixed, so a failure is the same one again.
import { expect, test } from "bun:test";
import type { MergeOutcome, Named } from "../contract-merge";
import { fakeApp, fakeGitHub, fix, HEAD, MADE, NEWER } from "../test-merge";
import { allowing, DOMAIN, MINUTE, machine } from "../test-merge-machine";

/** A small generator of its own (mulberry32), for the same numbers each time. */
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

async function play(seed: number): Promise<number> {
  const next = numbers(seed);
  const chance = (of: number): boolean => next() < of;
  const hub = fakeGitHub(chance(0.5) ? {} : { status: "BLOCKED", checks: "PENDING" });
  const app = fakeApp();
  const wrong: string[] = [];
  const free = ({ state }: ReturnType<typeof machine>): boolean =>
    !state.paused && state.config.merges[DOMAIN] !== undefined;
  /** A machine, and the app as it calls it: both watched for what it may not do. */
  const start = () => {
    // Whether the app's last answer to it had the fix, which is good for one
    // merge. The app can change its mind between that answer and the merge:
    // the spec says so.
    let answered = false;
    const one = machine({
      ...hub.github,
      merge: async (which, method) => {
        if (!answered) wrong.push("a merge without the app's word right before");
        answered = false;
        if (!free(one)) wrong.push("a merge its owner doesn't allow");
        return await hub.github.merge(which, method);
      },
    });
    const tell = async (which: Named, outcome: MergeOutcome) => {
      if (!outcome.merged && !free(one)) wrong.push("a report its owner doesn't allow");
      return await app.place.merges.tell(which, outcome);
    };
    const list = async () => {
      const now = await app.place.merges.list();
      answered = Array.isArray(now) && now.includes(fix);
      return now;
    };
    return { ...one, place: { merges: { ...app.place.merges, list, tell } } };
  };
  const machines = chance(0.5) ? [start()] : [start(), start()];

  const events: (() => void)[] = [
    () => app.list(app.kept.get("row1")?.merged ? [] : [fix]),
    () => app.list([]),
    () => app.quietly([]),
    () => Object.assign(app.app, { reachable: !app.app.reachable }),
    () => Object.assign(app.app, { deaf: !app.app.deaf }),
    () => app.none(false),
    // An old word that was held up on its way.
    () => void app.take(fix, { merged: false, why: "conflict" }),
    () => {
      const { pull } = hub.at;
      if (pull?.state !== "OPEN") return;
      const ways = [
        { status: "CLEAN", checks: "SUCCESS" },
        { status: "DIRTY" },
        { head: NEWER },
        { head: HEAD },
        // By a person, at whatever commit it is.
        { state: "MERGED", commit: MADE },
      ] as const;
      Object.assign(pull, ways[Math.floor(next() * ways.length)]);
    },
    () => {
      const lost = hub.hooks.answer === undefined;
      hub.hooks.answer = lost ? () => ({ refused: "unsure", says: "timeout" }) : undefined;
    },
    () => {
      const one = machines[Math.floor(next() * machines.length)];
      if (one) one.state.paused = !one.state.paused;
    },
    () => {
      const one = machines[Math.floor(next() * machines.length)];
      if (one) one.state.config = allowing(free(one) ? { merges: {} } : {});
    },
    () => {
      // A restart: what it knew is gone, and its old subscription with it.
      const at = Math.floor(next() * machines.length);
      const [before, after] = [machines[at], start()];
      // One that is stopping holds back as a paused one does.
      if (before) Object.assign(before.state, { paused: true });
      after.state.now = before?.state.now ?? 0;
      machines[at] = after;
    },
  ];
  const something = (of: number): void => {
    if (chance(of)) events[Math.floor(next() * events.length)]?.();
  };
  hub.hooks.look = () => something(0.3);
  app.hooks.list = () => {
    something(0.3);
    if (!app.app.reachable) throw new Error("offline");
    return app.app.fixes;
  };
  app.hooks.tell = () => something(0.2);

  for (let i = 0; i < 15; i += 1) {
    something(0.7);
    const wait = Math.floor(next() * 90) * MINUTE;
    await Promise.all(machines.map((one) => one.tick({ [DOMAIN]: one.place }, wait)));
    const [pull, kept] = [hub.at.pull, app.kept.get("row1")];
    const merged = pull?.state === "MERGED" && pull.head === HEAD;
    if (hub.made.length > 1) wrong.push("merged twice");
    if (hub.made.some((one) => one.head !== HEAD)) wrong.push("another commit merged");
    if (kept?.merged && !merged) wrong.push("said to be merged and it isn't");
  }

  // Once all is well again, the app hears of a merge that was made, whoever made it.
  Object.assign(hub.hooks, { look: undefined, answer: undefined });
  Object.assign(app.hooks, { list: undefined, tell: undefined });
  Object.assign(app.app, { reachable: true, deaf: false });
  const last = start();
  if (!app.kept.get("row1")?.merged) app.list([fix]);
  for (let i = 0; i < 2; i += 1) await last.tick({ [DOMAIN]: last.place }, 60 * MINUTE);
  const { pull } = hub.at;
  if (pull?.state === "MERGED" && pull.head === HEAD && !app.kept.get("row1")?.merged) {
    wrong.push("merged, and the app never heard");
  }
  expect([seed, wrong]).toEqual([seed, []]);
  return hub.made.length;
}

test("no order of events makes a wrong merge, a second one or a wrong word about it", async () => {
  let made = 0;
  // Side by side: each has its own GitHub, app and clock.
  for (let from = 0; from < 300; from += 50) {
    const games = await Promise.all(Array.from({ length: 50 }, (_, i) => play(from + i)));
    made += games.reduce((sum, one) => sum + one, 0);
  }
  // And it isn't quiet because nothing happens.
  expect(made).toBeGreaterThan(50);
});
