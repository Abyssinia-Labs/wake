/// <reference types="vite/client" />
// Rows a release before 0.5.0 made, as a host upgrading has them: they
// validate against the new schema, and `migrate.run` brings them under
// upkeep (prompts off the row, deadlines and deletions scheduled).
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";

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
