import { expect, test } from "bun:test";
import type { Claim, Outcome, Summons } from "./contract";
import { type Place, Scheduler, type SchedulerOptions } from "./scheduler";

const s = (id: string, at: number, kind: Summons["kind"] = "assigned"): Summons => ({
  id,
  app: "gatherd",
  kind,
  target: { kind: "ticket", ref: id.toUpperCase(), url: `https://gatherd.dev/t/${id}` },
  at,
});

/** A gate a test opens by hand. */
function gate<T>() {
  let open: (value: T) => void = () => {};
  const passed = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { passed, open };
}

const place = (over: Partial<Place>): Place => ({
  domain: "gatherd.dev",
  claim: async () => ({ claimed: true, run: { prompt: "go" } }),
  finish: async () => {},
  started: async () => false,
  prove: async () => null,
  picture: async () => null,
  waiting: async () => false,
  ...over,
});

const scheduler = (o: Partial<SchedulerOptions>): Scheduler =>
  new Scheduler({
    maxRuns: () => 1,
    isPaused: () => false,
    note: () => {},
    work: async (_place, summons) => ({ id: summons.id, outcome: "done" }),
    ...o,
  });

const settle = () => Bun.sleep(5);

test("it is idle neither while it claims, nor while it runs, nor while it reports", async () => {
  const claim = gate<Claim>();
  const work = gate<Outcome>();
  const finish = gate<void>();
  const sch = scheduler({ work: () => work.passed });
  expect(sch.isIdle).toBe(true);
  sch.offer(place({ claim: () => claim.passed, finish: () => finish.passed }), [s("a", 1)]);
  expect(sch.isIdle).toBe(false);
  claim.open({ claimed: true, run: { prompt: "go" } });
  await settle();
  expect(sch.isIdle).toBe(false);
  work.open({ id: "a", outcome: "done" });
  await settle();
  expect(sch.isIdle).toBe(false);
  finish.open();
  await settle();
  expect(sch.isIdle).toBe(true);
});

test("a listener that stops as the last run ends leaves the next one unclaimed", async () => {
  const claimed: string[] = [];
  let stopping = false;
  let told = 0;
  const sch = scheduler({
    isPaused: () => stopping,
    onIdle: () => {
      told += 1;
      stopping = true;
    },
  });
  const claim = async (id: string): Promise<Claim> => {
    claimed.push(id);
    return { claimed: true, run: { prompt: "go" } };
  };
  sch.offer(place({ claim }), [s("a", 1), s("b", 2)]);
  await settle();
  expect(claimed).toEqual(["a"]);
  expect(told).toBe(1);
  expect(sch.isIdle).toBe(true);
});

test("it is told once a refusal was given, too", async () => {
  let told = 0;
  const refused: Outcome[] = [];
  const sch = scheduler({
    onIdle: () => {
      told += 1;
    },
    incidents: {
      is: () => true,
      slots: () => 0,
      perAppPerDay: () => 5,
      refusal: () => "Not here.",
      refuseAfterMs: 1,
    },
  });
  sch.offer(place({ finish: async (outcome) => void refused.push(outcome) }), [s("a", 1)]);
  await Bun.sleep(20);
  expect(refused).toEqual([{ id: "a", outcome: "failed", reason: "Not here." }]);
  expect(told).toBe(1);
});

test("it isn't told while another run goes on", async () => {
  const slow = gate<Outcome>();
  let told = 0;
  const sch = scheduler({
    maxRuns: () => 2,
    onIdle: () => {
      told += 1;
    },
    work: async (_place, summons) =>
      summons.id === "a" ? await slow.passed : { id: summons.id, outcome: "done" },
  });
  sch.offer(place({}), [s("a", 1), s("b", 2)]);
  await settle();
  expect(told).toBe(0);
  slow.open({ id: "a", outcome: "done" });
  await settle();
  expect(told).toBe(1);
});
