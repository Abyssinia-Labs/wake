/// <reference types="vite/client" />
// Rows a release before 0.5.0 made, as a host upgrading has them: they
// validate against the new schema, and `migrate.run` brings them under
// upkeep (prompts off the row, deadlines and deletions scheduled).
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";
import { MAX_PROMPT } from "./shape.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const DAY = 24 * 3_600_000;

afterEach(() => {
  vi.useRealTimers();
});

test("0.4's rows take the new upkeep after one migrate", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  const t = convexTest(schema, modules);
  const now = Date.now();
  const base = {
    agent: "agent-1",
    owner: "ada",
    askedBy: "ada",
    kind: "assigned",
    target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
    prompt: "Read it.",
  };
  const ids = await t.run(async (ctx) => {
    const open = await ctx.db.insert("summonses", {
      ...base,
      subject: "open",
      state: "open",
      at: now - DAY,
      updatedAt: now - DAY,
    });
    const claimed = await ctx.db.insert("summonses", {
      ...base,
      subject: "claimed",
      state: "claimed",
      at: now - 3 * DAY,
      updatedAt: now - 3 * DAY,
      claimedAt: now - 3 * DAY,
    });
    await ctx.db.insert("summonses", {
      ...base,
      subject: "done",
      state: "done",
      at: now - 100 * DAY,
      updatedAt: now - 100 * DAY,
    });
    await ctx.db.insert("codes", {
      agent: "agent-1",
      agentName: "Claude",
      owner: "ada",
      codeHash: "old",
      expiresAt: now - DAY,
      usedAt: now - DAY,
    });
    await ctx.db.insert("places", {
      agent: "agent-1",
      owner: "ada",
      machine: "m",
      platform: "darwin",
      keyHash: "k",
      pairedAt: now - 60 * DAY,
      lastSeenAt: now - 60 * DAY,
      forgottenAt: now - 40 * DAY,
    });
    return { open, claimed };
  });
  await t.mutation(api.migrate.run, {});
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
  const after = await t.run(async (ctx) => ({
    summonses: await ctx.db.query("summonses").take(10),
    prompts: await ctx.db.query("prompts").take(10),
    codes: await ctx.db.query("codes").take(10),
    places: await ctx.db.query("places").take(10),
  }));
  expect(after.summonses.map((row) => [row.subject, row.state, row.prompt])).toEqual([
    ["open", "open", undefined],
    ["claimed", "failed", undefined],
  ]);
  expect(after.prompts).toEqual([expect.objectContaining({ summons: ids.open, text: "Read it." })]);
  expect(after.codes).toEqual([]);
  expect(after.places).toEqual([]);
});

test("a hundred of the largest prompts go through, a page of so many bytes at a time", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  // As a deployment has them: 16 MiB read and 16 MiB written in one transaction.
  const t = convexTest({ schema, modules, transactionLimits: true });
  const now = Date.now();
  const prompt = "\u6f22".repeat(MAX_PROMPT); // three bytes each
  for (let from = 0; from < 100; from += 25) {
    await t.run(async (ctx) => {
      for (let i = from; i < from + 25; i++) {
        await ctx.db.insert("summonses", {
          agent: "agent-1",
          owner: "ada",
          askedBy: "ada",
          subject: `t-${i}`,
          kind: "assigned",
          target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
          prompt,
          state: "open",
          at: now,
          updatedAt: now,
        });
      }
    });
  }
  await t.mutation(api.migrate.run, {});
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
  expect(await t.query(api.migrate.isDone, {})).toBe(true);
  const left = await t.run(async (ctx) => {
    const rows = await ctx.db.query("summonses").collect();
    return rows.filter((row) => row.prompt !== undefined || row.dueAt === undefined).length;
  });
  expect(left).toBe(0);
  const kept = await t.run(async (ctx) => (await ctx.db.query("prompts").take(5)).length);
  expect(kept).toBe(5);
});
