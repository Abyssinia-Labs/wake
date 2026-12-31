/// <reference types="vite/client" />
// Summonses from before 0.5.0 had no deadline and no `onEnded`. After
// `wake.migrate` they end on their own, and the host hears of none: it lets
// them end before it upgrades.
import type { GenericMutationCtx } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, components, internal } from "../../example/convex/_generated/api.js";
import type { DataModel } from "../component/_generated/dataModel.js";
import { LEASE_MS } from "../component/deadlines.js";
import schema from "../component/schema.js";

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
  await runInComponent("wake", async (ctx) => {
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
    ]);
  return { t, settle, ended };
}

const states = async (b: Awaited<ReturnType<typeof harness>>, subject: string) =>
  (
    await b.t.run(
      async (ctx) => await ctx.runQuery(components.wake.summonses.forSubject, { subject }),
    )
  ).map((one) => [one.state, one.lapsed]);

test("what is past its deadline ends with the migration, the rest at its own time", async () => {
  const b = await harness([old("t-late", "open", 30 * DAY), old("t-soon", "open", 6 * DAY)]);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(false);
  expect(await b.t.mutation(internal.tasks.upgrade, {})).toBe(true);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(false);
  await b.settle(1);
  expect(await b.t.query(internal.tasks.upgraded, {})).toBe(true);
  expect(await b.t.mutation(internal.tasks.upgrade, {})).toBe(false);
  expect([await states(b, "t-late"), await states(b, "t-soon")]).toEqual([
    [["dropped", "untaken"]],
    [["open", undefined]],
  ]);
  await b.settle(DAY);
  expect(await states(b, "t-soon")).toEqual([["dropped", "untaken"]]);
  expect(await b.ended()).toEqual([]);
});

test("an old claim keeps its run for as long as any wakectl lets one go on", async () => {
  // `wakectl limits stop-after` takes at most 24 hours, and so does the lease.
  expect(LEASE_MS).toBe(24 * HOUR);
  const b = await harness([old("t-runs", "claimed", 23 * HOUR), old("t-dead", "claimed", 2 * DAY)]);
  // Before the migration as well: the same work isn't given to a second machine.
  const again = { agent: "agent-1", owner: "ada", askedBy: "ada", subject: "t-runs" };
  await b.t.mutation(api.tasks.ask, again);
  expect(await states(b, "t-runs")).toEqual([["claimed", undefined]]);
  await b.t.mutation(internal.tasks.upgrade, {});
  await b.settle(1);
  expect(await states(b, "t-runs")).toEqual([["claimed", undefined]]);
  expect(await states(b, "t-dead")).toEqual([["failed", "quiet"]]);
  await b.settle(HOUR);
  expect(await states(b, "t-runs")).toEqual([["failed", "quiet"]]);
  // Only the one asked for again took the app's `onEnded`.
  expect(await b.ended()).toEqual([["t-runs", "failed", "quiet"]]);
});
