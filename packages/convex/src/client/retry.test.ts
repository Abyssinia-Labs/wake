/// <reference types="vite/client" />
// A host's `onEnded` that throws is tried again through the scheduler, a
// few times with growing waits, each failure logged; the end itself stands
// (review of PR 69, round 3, #1).
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import schema from "../component/schema.js";

const app = import.meta.glob("../../test-app/convex/**/*.ts");
const component = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const ask = makeFunctionReference<"mutation", { subject: string }, string>("hosts:ask");
const close = makeFunctionReference<"mutation", { subject: string }, number>("hosts:close");
const MINUTE = 60_000;
const NOW = 1_800_000_000_000;

function harness() {
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  return t;
}

async function wait(t: ReturnType<typeof harness>, ms: number): Promise<void> {
  for (let step = 0; step < ms; step += MINUTE / 2) {
    vi.advanceTimersByTime(MINUTE / 2);
    await t.finishInProgressScheduledFunctions();
  }
}

const told = (t: ReturnType<typeof harness>) =>
  t.run(async (ctx) => await ctx.db.query("ended").collect());

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a host's onEnded that fails is tried again until it takes, and the end stands", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const t = harness();
  // Down for 90 seconds: the end, and the retry a minute on, fail; the next takes.
  const subject = `flaky-${NOW + 90_000}`;
  const id = await t.mutation(ask, { subject });
  expect(await t.mutation(close, { subject })).toBe(1);
  expect(await told(t)).toEqual([]);
  await wait(t, 5 * MINUTE);
  expect(await told(t)).toEqual([
    expect.objectContaining({ id, subject, state: "dropped", reason: "Closed." }),
  ]);
  expect(logged.mock.calls.map((call) => String(call[0]))).toEqual([
    expect.stringContaining("onEnded failed"),
    expect.stringContaining("onEnded failed"),
  ]);
});

test("it gives up after five tries, a log line each, and leaves no job behind", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const t = harness();
  const subject = `flaky-${NOW + 365 * 24 * 60 * MINUTE}`;
  await t.mutation(ask, { subject });
  await t.mutation(close, { subject });
  await wait(t, 90 * MINUTE);
  expect(await told(t)).toEqual([]);
  // The end, then five tries again: 1, 2, 4, 8 and 16 minutes apart.
  expect(logged).toHaveBeenCalledTimes(6);
  expect(String(logged.mock.calls.at(-1)?.[0])).toContain("gave up");
  const pending = await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name.includes("retryEnded") && job.state.kind === "pending",
    ),
  );
  expect(pending).toEqual([]);
});
