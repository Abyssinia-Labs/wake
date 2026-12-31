/// <reference types="vite/client" />
// The component ends summonses on its own (a deadline, a lease, a forgotten
// place, a revoked agent) as well as when told to, and the host hears
// each end through `onEnded`, in the same transaction (review of PR 69, #1).

import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, components } from "../../example/convex/_generated/api.js";
import schema from "../component/schema.js";

const app = import.meta.glob("../../example/convex/**/*.*s");
const component = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const DAY = 24 * 3_600_000;
const asked = { agent: "agent-1", owner: "ada", askedBy: "ada" };

function harness() {
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  return t;
}

afterEach(() => {
  vi.useRealTimers();
});

test("the host hears a summons it settled, and one a deadline ended", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const t = harness();
  const closed = await t.mutation(api.tasks.ask, { ...asked, subject: "t-1" });
  const late = await t.mutation(api.tasks.ask, { ...asked, subject: "t-2" });
  await t.mutation(api.tasks.close, { subject: "t-1" });
  vi.advanceTimersByTime(8 * DAY);
  await t.finishInProgressScheduledFunctions();
  const ended = await t.run(async (ctx) => await ctx.db.query("ended").collect());
  expect(ended).toEqual([
    expect.objectContaining({
      id: closed,
      subject: "t-1",
      agent: "agent-1",
      state: "dropped",
      reason: "Closed.",
    }),
    expect.objectContaining({
      id: late,
      subject: "t-2",
      state: "dropped",
      reason: "No machine took it in 7 days.",
      lapsed: "untaken",
    }),
  ]);
});

test("the same words from the app or a machine don't make it a wait that ran out", async () => {
  const t = harness();
  const reason = "No machine took it in 7 days.";
  await t.mutation(api.tasks.ask, { ...asked, subject: "t-1" });
  await t.run(
    async (ctx) =>
      await ctx.runMutation(components.wake.summonses.settle, {
        subject: "t-1",
        state: "dropped",
        reason,
      }),
  );
  const [ended] = await t.run(async (ctx) => await ctx.db.query("ended").collect());
  expect(ended).toMatchObject({ reason });
  expect(ended).not.toHaveProperty("lapsed");
  const forged = { subject: "t-1", state: "dropped" as const, reason, lapsed: "untaken" };
  await expect(
    t.run(async (ctx) => await ctx.runMutation(components.wake.summonses.settle, forged)),
  ).rejects.toThrow();
});
