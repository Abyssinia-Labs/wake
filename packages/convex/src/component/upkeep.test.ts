/// <reference types="vite/client" />
// Nothing waits for ever and nothing is kept for ever (review S3, S7): a
// claim whose machine went quiet fails, an ask nobody answers and an open
// summons nobody takes are dropped, and what is done with is deleted.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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

/** Moves the clock and runs what was due by then, and nothing later. */
async function wait(t: T, ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}

const stateOf = async (t: T) =>
  (await t.query(api.summonses.forSubject, { subject: "ticket-1" }))[0];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a claim", () => {
  test("fails a day after its machine last said anything, and frees its subject", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const id = await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.wire.claim, { key, id });
    await wait(t, 20 * HOUR);
    await t.mutation(api.wire.started, { key, id, run: { name: "amber-heron", tool: "claude" } });
    await wait(t, 5 * HOUR);
    expect((await stateOf(t))?.state).toBe("claimed");
    await wait(t, 20 * HOUR);
    expect(await stateOf(t)).toMatchObject({
      state: "failed",
      reason: "No word from the machine in 24 hours.",
    });
    expect(await t.mutation(api.summonses.summon, ask)).not.toBe(id);
  });

  test("waiting on its owner, it may wait a week", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const id = await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.wire.claim, { key, id });
    await t.mutation(api.wire.waiting, { key, id, waiting: true });
    await wait(t, 3 * DAY);
    expect((await stateOf(t))?.state).toBe("claimed");
    await wait(t, 5 * DAY);
    expect(await stateOf(t)).toMatchObject({
      state: "failed",
      reason: "No word from the machine in 7 days.",
    });
  });

  test("made before leases, it is ended when the subject is asked about again", async () => {
    const t = convexTest(schema, modules);
    const old = Date.now() - 2 * DAY;
    const { prompt: _, ...row } = ask;
    const id = await t.run(
      async (ctx) =>
        await ctx.db.insert("summonses", {
          ...row,
          state: "claimed",
          at: old,
          updatedAt: old,
          claimedAt: old,
        }),
    );
    expect(await t.mutation(api.summonses.summon, ask)).not.toBe(id);
  });

  test("fails when its place is forgotten", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const id = await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.wire.claim, { key, id });
    await t.mutation(api.places.forgetKey, { keyHash: await hashSecret(key) });
    await wait(t, 1);
    expect(await stateOf(t)).toMatchObject({
      state: "failed",
      reason: "The machine was forgotten.",
    });
  });

  test("of a place just forgotten doesn't take a new ask with it", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const id = await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.wire.claim, { key, id });
    await t.mutation(api.places.forget, { keyHash: await hashSecret(key) });
    // Before the step that fails its runs.
    const again = await t.mutation(api.summonses.summon, ask);
    expect(again).not.toBe(id);
    await wait(t, 1);
    expect(await stateOf(t)).toMatchObject({ id: again, state: "open" });
  });
});

describe("what waits", () => {
  test("an ask nobody answers is dropped after a week", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.summonses.summon, { ...ask, askedBy: "bob" });
    await wait(t, 6 * DAY);
    expect((await stateOf(t))?.state).toBe("asking");
    await wait(t, 2 * DAY);
    expect(await stateOf(t)).toMatchObject({
      state: "dropped",
      reason: "Nobody answered in 7 days.",
    });
  });

  test("an open summons nobody takes says so at half an hour and is dropped after a week", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.summonses.summon, ask);
    await wait(t, 31 * 60_000);
    expect(await stateOf(t)).toMatchObject({ state: "open", unclaimed: true });
    await wait(t, 7 * DAY);
    expect(await stateOf(t)).toMatchObject({
      state: "dropped",
      reason: "No machine took it in 7 days.",
    });
  });
});

describe("what is kept", () => {
  test("codes, rate-limit windows, forgotten places and ended summonses are deleted in time", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    await t.mutation(api.places.pair, {
      codeHash: "nobody",
      keyHash: "k",
      machine: "m",
      platform: "darwin",
      limit: { perIp: 10, failuresPerIp: 30 },
      ipHash: "an-address",
    });
    await t.mutation(api.summonses.summon, { ...ask, subject: "ticket-2" });
    await t.mutation(api.summonses.settle, { subject: "ticket-2", state: "done", reason: "x" });
    await t.mutation(api.places.forgetKey, { keyHash: await hashSecret(key) });
    const count = (table: "codes" | "limits" | "places" | "summonses") =>
      t.run(async (ctx) => (await ctx.db.query(table).take(10)).length);
    expect(await count("codes")).toBe(1);
    expect(await count("limits")).toBe(2);
    await wait(t, 2 * HOUR);
    expect(await count("codes")).toBe(0);
    expect(await count("limits")).toBe(0);
    await wait(t, 31 * DAY);
    expect(await count("places")).toBe(0);
    expect(await count("summonses")).toBe(1);
    await wait(t, 60 * DAY);
    expect(await count("summonses")).toBe(0);
  });

  test("an agent's newest places and devices show first, past a hundred older ones", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 120; i++) {
        const row = { agent: "agent-1", owner: "ada", keyHash: `k-${i}` };
        await ctx.db.insert("places", {
          ...row,
          machine: `mac-${i}`,
          platform: "darwin",
          pairedAt: i,
        });
        await ctx.db.insert("devices", {
          ...row,
          agentName: "Claude",
          name: `phone-${i}`,
          platform: "ios",
          madeAt: i,
          push: { kinds: ["ask"], apns: { token: "8d3f".repeat(16), environment: "production" } },
        });
      }
    });
    const places = await t.query(api.places.list, { agent: "agent-1" });
    expect(places[0]?.machine).toBe("mac-119");
    const targets = await t.query(api.devices.alertTargets, { agent: "agent-1", kind: "ask" });
    expect(targets).toHaveLength(100);
    const newest = await t.run(
      async (ctx) => (await ctx.db.query("devices").order("desc").first())?._id,
    );
    expect(targets.map((one) => one.device)).toContain(newest);
  });
});
