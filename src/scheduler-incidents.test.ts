// Incidents in the queue (WAK-31): first in it, with a slot of their own
// once the machine's owner consents, and refused with a reason without.
import { describe, expect, test } from "bun:test";
import { type Config, defaults, type PairedApp } from "./config";
import { type Claim, isIncidentKind, type Outcome, type Summons } from "./contract";
import { incidentRefusal, incidentSlots } from "./incidents";
import { type Place, Scheduler, type SchedulerOptions } from "./scheduler";

const DOMAIN = "app.example/claude-1";
const REPO = "acme/widgets";
const app: PairedApp = {
  domain: "app.example",
  app: "example",
  agent: { id: "a1", name: "Claude" },
  tool: "claude",
  httpBase: "https://app.example",
  pairedAt: 1,
};
const consented: Config = {
  ...defaults(),
  apps: { [DOMAIN]: app },
  repos: { "app.example": [REPO] },
  incidents: { "app.example": [REPO] },
};
const unasked: Config = { ...consented, incidents: {} };

const ordinary = (id: string, at: number): Summons => ({
  id,
  app: "example",
  kind: "assigned",
  target: { kind: "ticket", ref: id.toUpperCase(), url: `https://app.example/t/${id}` },
  repo: REPO,
  branch: `${id}-x`,
  at,
});
const incident = (id: string, at: number): Summons => ({
  ...ordinary(id, at),
  kind: "incident",
  commit: "a".repeat(40),
});

type FakePlace = Place & { claims: string[]; finished: Outcome[] };
function fakePlace(answer: Claim = { claimed: true, run: { prompt: "go" } }): FakePlace {
  const place: FakePlace = {
    domain: DOMAIN,
    claims: [],
    finished: [],
    claim: async (id) => {
      place.claims.push(id);
      return answer;
    },
    finish: async (outcome) => {
      place.finished.push(outcome);
    },
    started: async () => false,
    prove: async () => null,
    picture: async () => null,
    waiting: async () => false,
  };
  return place;
}

const settle = () => Bun.sleep(5);

/** A scheduler wired to the config as the listener wires it; a run goes until its `end` is called. */
function scheduler(config: Config, o: Partial<SchedulerOptions> = {}) {
  const going: string[] = [];
  const ends = new Map<string, () => void>();
  const sch = new Scheduler({
    maxRuns: () => config.maxRuns,
    isPaused: () => false,
    note: () => {},
    work: (_place, summons) => {
      going.push(summons.id);
      return new Promise((resolve) =>
        ends.set(summons.id, () => resolve({ id: summons.id, outcome: "done" })),
      );
    },
    incidents: {
      is: (summons) => isIncidentKind(summons.kind),
      slots: () => incidentSlots(config),
      perAppPerDay: () => config.incidentRunsPerAppPerDay,
      refusal: (_domain, summons) => incidentRefusal(config, app, summons),
      refuseAfterMs: 20_000,
    },
    ...o,
  });
  return { sch, going, end: (id: string) => ends.get(id)?.() };
}

describe("the incident slot", () => {
  test("two ordinary runs can't take it, and an incident starts while a long one goes", async () => {
    const { sch, going } = scheduler(consented);
    const place = fakePlace();
    const long = [ordinary("t1", 1), ordinary("t2", 2)];
    sch.offer(place, long);
    await settle();
    expect(going).toEqual(["t1"]);
    sch.offer(place, [...long, incident("i1", 3)]);
    await settle();
    expect(going).toEqual(["t1", "i1"]);
    expect(sch.active).toBe(2);
  });

  test("the ordinary one that waited goes when the ordinary one ends, not the incident", async () => {
    const { sch, going, end } = scheduler(consented);
    sch.offer(fakePlace(), [ordinary("t1", 1), ordinary("t2", 2), incident("i1", 3)]);
    await settle();
    expect(going).toEqual(["i1", "t1"]);
    end("i1");
    await settle();
    expect(going).toEqual(["i1", "t1"]);
    end("t1");
    await settle();
    expect(going).toEqual(["i1", "t1", "t2"]);
  });

  test("three incidents leave a slot to other work, and with one slot none", async () => {
    const three = [incident("i1", 1), incident("i2", 2), incident("i3", 3)];
    const { sch, going } = scheduler(consented);
    const place = fakePlace();
    sch.offer(place, three);
    await settle();
    expect(going).toEqual(["i1"]);
    sch.offer(place, [...three, ordinary("t1", 4)]);
    await settle();
    expect(going).toEqual(["i1", "t1"]);
    const four = scheduler({ ...consented, maxRuns: 4 });
    four.sch.offer(fakePlace(), [...three, incident("i4", 4)]);
    await settle();
    expect(four.going).toEqual(["i1", "i2", "i3"]);
    const one = scheduler({ ...consented, maxRuns: 1 });
    one.sch.offer(fakePlace(), three);
    await settle();
    expect(one.going).toEqual(["i1"]);
  });

  test("nobody consented: both slots are ordinary runs', as before", async () => {
    const { sch, going } = scheduler(unasked);
    sch.offer(fakePlace(), [ordinary("t1", 1), ordinary("t2", 2)]);
    await settle();
    expect(going).toEqual(["t1", "t2"]);
  });

  test("one run at once: an incident is next, before older work", async () => {
    const { sch, going, end } = scheduler({ ...consented, maxRuns: 1 });
    const place = fakePlace();
    sch.offer(place, [ordinary("t1", 1)]);
    await settle();
    sch.offer(place, [ordinary("t1", 1), ordinary("t2", 2), incident("i1", 3)]);
    end("t1");
    await settle();
    expect(going).toEqual(["t1", "i1"]);
  });

  // The third PR 81 review: a row of incidents kept everything else waiting.
  test("one run at once: after an incident the oldest other work goes, and then an incident again", async () => {
    const { sch, going, end } = scheduler({ ...consented, maxRuns: 1 });
    sch.offer(fakePlace(), [
      ordinary("t2", 5),
      ordinary("t1", 4),
      incident("i1", 1),
      incident("i2", 2),
      incident("i3", 3),
    ]);
    for (const id of ["i1", "t1", "i2", "t2", "i3"]) {
      await settle();
      expect(going.at(-1)).toBe(id);
      end(id);
    }
    // Nothing else waits: incidents follow one another.
    const only = scheduler({ ...consented, maxRuns: 1 });
    only.sch.offer(fakePlace(), [incident("i1", 1), incident("i2", 2)]);
    await settle();
    only.end("i1");
    await settle();
    expect(only.going).toEqual(["i1", "i2"]);
  });
});

describe("an incident this machine won't run", () => {
  test("is refused with a reason, with both slots taken, after others had their chance", async () => {
    let now = 0;
    const { sch, going } = scheduler(unasked, { now: () => now });
    const place = fakePlace();
    const all = [ordinary("t1", 1), ordinary("t2", 2), incident("i1", 3)];
    sch.offer(place, all);
    await settle();
    now = 19_000;
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["t1", "t2"]);
    now = 21_000;
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["t1", "t2", "i1"]);
    expect(place.finished).toHaveLength(1);
    expect(place.finished[0]).toMatchObject({ id: "i1", outcome: "failed" });
    expect(place.finished[0]?.reason).toContain(
      "wakectl incidents allow acme/widgets --app app.example",
    );
    expect(going).toEqual(["t1", "t2"]);
    // Said once, however long the app goes on listing it.
    sch.offer(place, all);
    now = 90_000;
    sch.poke();
    await settle();
    expect(place.finished).toHaveLength(1);
  });

  test("another machine took it first: nothing is reported over its run", async () => {
    let now = 0;
    const { sch } = scheduler(unasked, { now: () => now });
    const place = fakePlace({ claimed: false });
    sch.offer(place, [incident("i1", 1)]);
    now = 21_000;
    sch.poke();
    await settle();
    expect(place.claims).toEqual(["i1"]);
    expect(place.finished).toEqual([]);
  });

  test("consent given while it waits: it runs", async () => {
    let now = 0;
    let config = unasked;
    const { sch, going } = scheduler(unasked, {
      now: () => now,
      incidents: {
        is: (summons) => isIncidentKind(summons.kind),
        slots: () => incidentSlots(config),
        perAppPerDay: () => config.incidentRunsPerAppPerDay,
        refusal: (_domain, summons) => incidentRefusal(config, app, summons),
      },
    });
    const place = fakePlace();
    sch.offer(place, [incident("i1", 1)]);
    config = consented;
    now = 91_000;
    sch.poke();
    await settle();
    expect(going).toEqual(["i1"]);
    expect(place.finished).toEqual([]);
  });
});

test("incidents and other work are counted apart for the day", async () => {
  const { sch, going } = scheduler(
    { ...consented, maxRuns: 9, incidentRunsPerAppPerDay: 1 },
    { now: () => 0, perAppPerDay: () => 1 },
  );
  sch.offer(fakePlace(), [
    ordinary("t1", 1),
    ordinary("t2", 2),
    incident("i1", 3),
    incident("i2", 4),
  ]);
  await settle();
  expect(going).toEqual(["i1", "t1"]);
});
