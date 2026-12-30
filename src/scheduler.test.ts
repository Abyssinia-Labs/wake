import { describe, expect, test } from "bun:test";
import type { Claim, Outcome, Summons } from "./contract";
import { dailyLedger } from "./daily-ledger";
import { PRIVATE_FAILURE, Shareable } from "./errors";
import { type Place, Scheduler, type SchedulerOptions } from "./scheduler";

const s = (id: string, at: number): Summons => ({
  id,
  app: "gatherd",
  kind: "assigned",
  target: { kind: "ticket", ref: id.toUpperCase(), url: `https://gatherd.dev/t/${id}` },
  at,
});

type FakePlace = Place & { claims: string[]; finished: Outcome[] };

function fakePlace(domain: string, answer: (id: string) => Claim | Error): FakePlace {
  const place: FakePlace = {
    domain,
    claims: [],
    finished: [],
    claim: async (id) => {
      place.claims.push(id);
      const a = answer(id);
      if (a instanceof Error) throw a;
      return a;
    },
    finish: async (o) => {
      place.finished.push(o);
    },
    started: async () => false,
    waiting: async () => false,
  };
  return place;
}

const won: Claim = { claimed: true, run: { prompt: "go" } };
const settle = () => Bun.sleep(5);

function scheduler(o: Partial<SchedulerOptions> & Pick<SchedulerOptions, "work">): Scheduler {
  return new Scheduler({ maxRuns: () => 2, isPaused: () => false, note: () => {}, ...o });
}

describe("Scheduler", () => {
  test("claims oldest first across apps, at most maxRuns at once", async () => {
    const order: string[] = [];
    const gates: Array<() => void> = [];
    let peak = 0;
    const sch = scheduler({
      maxRuns: () => 1,
      work: (_p, summons) => {
        order.push(summons.id);
        peak = Math.max(peak, sch.active);
        return new Promise((resolve) =>
          gates.push(() => resolve({ id: summons.id, outcome: "done" })),
        );
      },
    });
    const a = fakePlace("gatherd.dev", () => won);
    const b = fakePlace("antescript.dev", () => won);
    sch.offer(a, [s("a3", 3), s("a1", 1)]);
    sch.offer(b, [s("b2", 2)]);
    await settle();
    expect(order).toEqual(["a1"]);
    gates.shift()?.();
    await settle();
    gates.shift()?.();
    await settle();
    expect(order).toEqual(["a1", "b2", "a3"]);
    expect(peak).toBe(1);
  });

  test("a lost race is not claimed again until the app stops listing it", async () => {
    const place = fakePlace("gatherd.dev", () => ({ claimed: false }));
    const sch = scheduler({ work: async () => ({ id: "x", outcome: "done" }) });
    sch.offer(place, [s("x", 1)]);
    await settle();
    sch.poke();
    sch.offer(place, [s("x", 1)]);
    await settle();
    expect(place.claims).toEqual(["x"]);
    sch.offer(place, []);
    sch.offer(place, [s("x", 1)]);
    await settle();
    expect(place.claims).toEqual(["x", "x"]);
  });

  test("a run that throws is reported as failed, once", async () => {
    const place = fakePlace("gatherd.dev", () => won);
    const sch = scheduler({
      work: async () => {
        throw new Error("No clone of a/b");
      },
    });
    sch.offer(place, [s("x", 1)]);
    await settle();
    sch.offer(place, [s("x", 1)]);
    await settle();
    expect(place.finished).toEqual([{ id: "x", outcome: "failed", reason: PRIVATE_FAILURE }]);
  });

  test("only a reason written to be shared reaches the app", async () => {
    const place = fakePlace("gatherd.dev", () => won);
    const sch = scheduler({
      work: async () => {
        throw new Shareable("Wake won't run on main, the default branch.");
      },
    });
    sch.offer(place, [s("y", 1)]);
    await settle();
    expect(place.finished[0]?.reason).toBe("Wake won't run on main, the default branch.");
  });

  test("nothing is claimed while paused, and a poke after resuming claims", async () => {
    let paused = true;
    const place = fakePlace("gatherd.dev", () => won);
    const sch = scheduler({
      isPaused: () => paused,
      work: async (_p, x) => ({ id: x.id, outcome: "done" }),
    });
    sch.offer(place, [s("x", 1)]);
    await settle();
    expect(place.claims).toEqual([]);
    paused = false;
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["x"]);
  });

  test("a claim that cannot reach the app waits, then tries again", async () => {
    let now = 0;
    let fail = true;
    const place = fakePlace("gatherd.dev", () => (fail ? new Error("offline") : won));
    const sch = scheduler({
      now: () => now,
      retryMs: 60_000,
      work: async (_p, x) => ({ id: x.id, outcome: "done" }),
    });
    sch.offer(place, [s("x", 1)]);
    await settle();
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["x"]);
    fail = false;
    now = 61_000;
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["x", "x"]);
    expect(place.finished).toEqual([{ id: "x", outcome: "done" }]);
  });
});

// The 2026-12-03 review (C8): one app could spend the person's agent quota.
test("an app past its runs for the day waits, and the others don't", async () => {
  let now = 0;
  const sch = scheduler({
    now: () => now,
    perAppPerDay: () => 2,
    work: async (_p, summons) => ({ id: summons.id, outcome: "done" }),
  });
  const busy = fakePlace("busy.example/claude-1", () => won);
  const other = fakePlace("other.example/claude-1", () => won);
  sch.offer(busy, [s("b1", 1), s("b2", 2), s("b3", 3)]);
  sch.offer(other, [s("o1", 4)]);
  await settle();
  expect(busy.claims).toEqual(["b1", "b2"]);
  expect(other.claims).toEqual(["o1"]);
  now = 24 * 60 * 60_000 + 1;
  sch.poke();
  await settle();
  expect(busy.claims).toEqual(["b1", "b2", "b3"]);
});

// The PR 68 review (C8): the count lived in memory, so a restart reset it.
test("the day's count outlives a restart", async () => {
  let kept: Record<string, number[]> = {};
  const ledger = {
    load: () => kept,
    save: (day: Record<string, number[]>) => {
      kept = { ...day };
    },
  };
  const work = async (_p: Place, summons: Summons): Promise<Outcome> => ({
    id: summons.id,
    outcome: "done",
  });
  const first = scheduler({ now: () => 0, perAppPerDay: () => 1, ledger, work });
  const place = fakePlace("busy.example/claude-1", () => won);
  first.offer(place, [s("b1", 1)]);
  await settle();
  const again = scheduler({ now: () => 1, perAppPerDay: () => 1, ledger, work });
  const later = fakePlace("busy.example/claude-1", () => won);
  again.offer(later, [s("b2", 2)]);
  await settle();
  expect(later.claims).toEqual([]);
});

// The PR 68 review, round 2: a count that couldn't be kept was swallowed.
test("a day's count that can't be kept is said, once", () => {
  const said: string[] = [];
  const ledger = dailyLedger("/nonexistent-folder/daily.json", (line) => said.push(line));
  ledger.save({ a: [1] });
  ledger.save({ a: [1, 2] });
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("Could not keep the day's run count");
});
