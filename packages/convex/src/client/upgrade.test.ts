/// <reference types="vite/client" />
// Summonses from before 0.5.0 had no deadline and no `onEnded`. After
// `wake.migrate` they end on their own, and the host hears of it.

import type { GenericMutationCtx } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, components, internal } from "../../example/convex/_generated/api.js";
import type { DataModel } from "../component/_generated/dataModel.js";
import { LEASE_MS } from "../component/deadlines.js";
import { hashSecret, newPlaceKey } from "../component/keys.js";
import schema from "../component/schema.js";
import { Wake } from "./index.js";

const app = import.meta.glob("../../example/convex/**/*.*s");
const component = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

/** A summons as 0.3 kept it: its prompt on the row, and nothing that would end it. */
const old = (subject: string, state: "open" | "claimed", age: number) => ({
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject,
  kind: "assigned",
  target: { kind: "ticket", ref: subject, url: "https://app.example.com/t/1" },
  prompt: "Read it.",
  state,
  at: NOW - age,
  updatedAt: NOW - age,
});

async function harness(rows: ReturnType<typeof old>[]) {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  // convex-test has it, and its types don't.
  type Inside = (ctx: GenericMutationCtx<DataModel>) => Promise<void>;
  const { runInComponent } = t as unknown as {
    runInComponent: (path: string, inside: Inside) => Promise<void>;
  };
  const inside = async (work: Inside) => await runInComponent("wake", work);
  await inside(async (ctx) => {
    for (const row of rows) await ctx.db.insert("summonses", row);
  });
  const settle = async (ms: number) => {
    vi.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i += 1) {
      await t.finishInProgressScheduledFunctions();
      vi.advanceTimersByTime(1);
    }
  };
  const ended = async () =>
    (await t.run(async (ctx) => await ctx.db.query("ended").collect())).map((one) => [
      one.subject,
      one.state,
      one.lapsed ?? one.reason,
      ...(one.old ? ["old"] : []),
    ]);
  /** `migrate` as an app calls it: with no mutation at all, or with another than its own. */
  const migrate = async (told?: typeof internal.tasks.onOldEnded) =>
    await t.run(
      async (ctx) => await new Wake(components.wake, { app: "example" }).migrate(ctx, told),
    );
  return { t, inside, settle, ended, migrate };
}

test("what is past its deadline ends with the migration, the rest at its own time, each told", async () => {
  const b = await harness([old("t-late", "open", 30 * DAY), old("t-soon", "open", 6 * DAY)]);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(false);
  expect(await b.t.mutation(internal.tasks.upgrade, {})).toBe(true);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(false);
  await b.settle(1);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(true);
  expect(await b.ended()).toEqual([["t-late", "dropped", "untaken"]]);
  await b.settle(DAY);
  expect(await b.ended()).toEqual([
    ["t-late", "dropped", "untaken"],
    ["t-soon", "dropped", "untaken"],
  ]);
});

test("an old claim keeps its run for as long as any wakectl lets one go on", async () => {
  // `wakectl limits stop-after` takes at most 24 hours, and so does the lease.
  expect(LEASE_MS).toBe(24 * HOUR);
  const b = await harness([old("t-runs", "claimed", 23 * HOUR), old("t-dead", "claimed", 2 * DAY)]);
  // Before the migration as well: the same work isn't given to a second machine.
  const again = { agent: "agent-1", owner: "ada", askedBy: "ada", subject: "t-runs" };
  await b.t.mutation(api.tasks.ask, again);
  const about = async () =>
    (
      await b.t.run(
        async (ctx) =>
          await ctx.runQuery(components.wake.summonses.forSubject, { subject: "t-runs" }),
      )
    ).map((one) => one.state);
  expect(await about()).toEqual(["claimed"]);
  await b.t.mutation(internal.tasks.upgrade, {});
  await b.settle(1);
  expect(await about()).toEqual(["claimed"]);
  expect(await b.ended()).toEqual([["t-dead", "failed", "quiet"]]);
  await b.settle(HOUR);
  expect(await b.ended()).toHaveLength(2);
});

const asked = { agent: "agent-1", owner: "ada", askedBy: "ada" };

test("one that ends before the migration reaches it is told all the same", async () => {
  const b = await harness([
    old("t-run", "open", HOUR),
    old("t-closed", "open", HOUR),
    old("t-again", "open", 8 * DAY),
  ]);
  const key = newPlaceKey("ex_");
  const place = {
    agent: "agent-1",
    owner: "ada",
    machine: "Ada's Mac",
    platform: "darwin",
    keyHash: await hashSecret(key),
    pairedAt: NOW,
  };
  let id = "";
  await b.inside(async (ctx) => {
    await ctx.db.insert("places", place);
    id = (await ctx.db.query("summonses").first())?._id ?? "";
  });
  await b.t.mutation(internal.tasks.upgrade, {});
  // All of it in the moment between the start and the first page.
  expect(await b.t.mutation(api.wake.claim, { key, id })).toMatchObject({ claimed: true });
  await b.t.mutation(api.wake.finish, { key, id, outcome: "done", reason: "Read." });
  await b.t.mutation(api.tasks.close, { subject: "t-closed" });
  await b.t.mutation(api.tasks.ask, { ...asked, subject: "t-again" });
  const told = [
    ["t-run", "done", "Read."],
    ["t-closed", "dropped", "Closed."],
    ["t-again", "dropped", "untaken"],
  ];
  expect(await b.ended()).toEqual(told);
  await b.settle(1);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(true);
  expect(await b.ended()).toEqual(told);
});

test("a mutation given later counts, also for rows the migration went through already", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => old(`t-${i}`, "open", 6 * DAY));
  const b = await harness(rows);
  expect(await b.migrate()).toBe(true);
  // Its first page of 100, and then the job of the second is lost.
  vi.advanceTimersByTime(1);
  await b.t.finishInProgressScheduledFunctions();
  await b.inside(async (ctx) => {
    const run = await ctx.db.query("migrations").first();
    if (!run?.job) throw new Error("no second page");
    await ctx.scheduler.cancel(run.job);
  });
  expect(await b.migrate(internal.tasks.onOldEnded)).toBe(true);
  await b.settle(1);
  await b.settle(DAY);
  const ended = await b.ended();
  expect(ended).toHaveLength(101);
  expect(new Set(ended.map((one) => one.slice(1).join(" ")))).toEqual(
    new Set(["dropped untaken old"]),
  );
});

test("another mutation takes the place of the first once it is done; none leaves it", async () => {
  const b = await harness([old("t-1", "open", 6 * DAY), old("t-2", "open", 5 * DAY)]);
  await b.t.mutation(internal.tasks.upgrade, {});
  await b.settle(1);
  expect(await b.migrate(internal.tasks.onOldEnded)).toBe(false);
  await b.settle(DAY);
  expect(await b.migrate()).toBe(false);
  await b.settle(DAY);
  expect(await b.ended()).toEqual([
    ["t-1", "dropped", "untaken", "old"],
    ["t-2", "dropped", "untaken", "old"],
  ]);
});

test("a summons with a mutation of its own is told there alone, and a new one without to nobody", async () => {
  const b = await harness([old("t-old", "open", 6 * DAY)]);
  // Made before the migration, with the app's own.
  await b.t.mutation(api.tasks.ask, { ...asked, subject: "t-own" });
  vi.advanceTimersByTime(1);
  await b.migrate(internal.tasks.onOldEnded);
  await b.settle(1);
  await b.t.run(async (ctx) => {
    await new Wake(components.wake, { app: "example" }).summon(ctx, {
      ...asked,
      subject: "t-new",
      kind: "assigned",
      target: { kind: "ticket", ref: "EX-1", url: "https://example.com/t/EX-1" },
      prompt: "Read EX-1.",
    });
  });
  await b.settle(8 * DAY);
  expect(await b.ended()).toEqual([
    ["t-old", "dropped", "untaken", "old"],
    ["t-own", "dropped", "untaken"],
  ]);
  const [last] = await b.t.run(
    async (ctx) => await ctx.runQuery(components.wake.summonses.forSubject, { subject: "t-new" }),
  );
  expect(last).toMatchObject({ state: "dropped", lapsed: "untaken" });
});

test("one that ends in the same moment as its page is told once", async () => {
  const b = await harness([old("t-1", "open", 7 * DAY)]);
  await b.migrate(internal.tasks.onOldEnded);
  // The page finds it due and schedules its end; the app closes it in that same millisecond.
  vi.advanceTimersByTime(0);
  await b.t.finishInProgressScheduledFunctions();
  await b.inside(async (ctx) => {
    expect(await ctx.db.query("summonses").first()).toMatchObject({ state: "open", dueAt: NOW });
  });
  await b.t.mutation(api.tasks.close, { subject: "t-1" });
  await b.settle(1);
  expect(await b.ended()).toEqual([["t-1", "dropped", "Closed.", "old"]]);
});
