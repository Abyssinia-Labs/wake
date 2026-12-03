/// <reference types="vite/client" />
// One wake-up chain per summons (review of 49185b5, #5, #7, #9): a claim,
// each "done waiting" and a rerun of `migrate` must not start more.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;
const HOUR = 3_600_000;
const ask = {
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "ticket-1",
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
  prompt: "Read it.",
};

async function placeKey(t: T): Promise<string> {
  const code = newPairCode();
  await t.mutation(api.places.storeCode, {
    agent: "agent-1",
    agentName: "Claude",
    owner: "ada",
    codeHash: await hashSecret(code),
    expiresAt: Date.now() + 600_000,
  });
  const key = newPlaceKey("ex_");
  await t.mutation(api.places.pair, {
    codeHash: await hashSecret(code),
    keyHash: await hashSecret(key),
    machine: "m",
    platform: "darwin",
  });
  return key;
}

async function wait(t: T, ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}

/** Pending `upkeep.due` jobs: each is a chain that will wake again. */
const dueChains = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) =>
        job.name.includes("upkeep") && job.name.includes("due") && job.state.kind === "pending",
    ),
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

test("a long run that waits and goes on keeps one wake-up chain", async () => {
  const t = convexTest(schema, modules);
  const key = await placeKey(t);
  const id = await t.mutation(api.summonses.summon, ask);
  await t.mutation(api.wire.claim, { key, id });
  for (let i = 0; i < 4; i++) {
    await t.mutation(api.wire.waiting, { key, id, waiting: true });
    await t.mutation(api.wire.waiting, { key, id, waiting: false });
  }
  const run = { name: "amber-heron", tool: "claude" as const };
  for (let hour = 0; hour < 9 * 24; hour += 4) {
    await t.mutation(api.wire.started, { key, id, run });
    await wait(t, 4 * HOUR);
  }
  expect((await t.query(api.summonses.forSubject, { subject: "ticket-1" }))[0]?.state).toBe(
    "claimed",
  );
  expect(await dueChains(t)).toHaveLength(1);
});

test("migrate runs once, and leaves rows made after it alone", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  await t.run(async (ctx) => {
    const { prompt, ...row } = ask;
    await ctx.db.insert("summonses", { ...row, prompt, state: "open", at: now, updatedAt: now });
  });
  expect(await t.mutation(api.migrate.run, {})).toBe(true);
  await t.mutation(api.summonses.summon, { ...ask, subject: "ticket-2" });
  expect(await t.mutation(api.migrate.run, {})).toBe(false);
  for (let i = 0; i < 10; i++) await wait(t, 1);
  // One chain for the old row, one for the new: none doubled.
  expect(await dueChains(t)).toHaveLength(2);
});

test("a migrate whose step died resumes where it was, and only then", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  await t.run(async (ctx) => {
    const { prompt, ...row } = ask;
    await ctx.db.insert("summonses", { ...row, prompt, state: "open", at: now, updatedAt: now });
  });
  expect(await t.mutation(api.migrate.run, {})).toBe(true);
  // Still running: a second call starts nothing.
  expect(await t.mutation(api.migrate.run, {})).toBe(false);
  // The step dies (as a throw would leave it): nothing else will run it.
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.name.includes("migrate") && job.state.kind === "pending") {
        await ctx.scheduler.cancel(job._id);
      }
    }
  });
  for (let i = 0; i < 5; i++) await wait(t, 1);
  expect(await t.mutation(api.migrate.run, {})).toBe(true);
  for (let i = 0; i < 10; i++) await wait(t, 1);
  const prompts = await t.run(async (ctx) => await ctx.db.query("prompts").collect());
  expect(prompts).toHaveLength(1);
  expect(await dueChains(t)).toHaveLength(1);
  expect(await t.mutation(api.migrate.run, {})).toBe(false);
});

test("a Web Push endpoint kept before the push-host rule gets no alerts", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const endpoint of ["https://internal.example/hook", "https://fcm.googleapis.com/x"]) {
      await ctx.db.insert("devices", {
        agent: "agent-1",
        agentName: "Claude",
        owner: "ada",
        name: "Browser",
        platform: "web",
        keyHash: endpoint,
        madeAt: 1,
        push: {
          kinds: ["ask"],
          webPush: { endpoint, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } },
        },
      });
    }
  });
  const targets = await t.query(api.devices.alertTargets, { agent: "agent-1", kind: "ask" });
  expect(targets.map((one) => one.webPush?.endpoint)).toEqual(["https://fcm.googleapis.com/x"]);
});
