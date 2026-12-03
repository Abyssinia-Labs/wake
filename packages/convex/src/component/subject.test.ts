/// <reference types="vite/client" />
// A subject's live summons is found by its state, never past a page of
// ended ones (review S4), and shown over an ended one that changed in the
// same millisecond.
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;
const target = { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" };
const ask = {
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "ticket-1",
  kind: "assigned",
  target,
  prompt: "Read it.",
};

async function ended(t: T, count: number, at: number, agent = "agent-1"): Promise<void> {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("summonses", {
        ...ask,
        agent,
        state: "dropped",
        at,
        updatedAt: at,
        reason: "Closed.",
      });
    }
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a subject's live summons", () => {
  test("is joined, not doubled, after 200 ended ones", async () => {
    const t = convexTest(schema, modules);
    await ended(t, 200, 1);
    const id = await t.mutation(api.summonses.summon, ask);
    expect(await t.mutation(api.summonses.summon, ask)).toBe(id);
  });

  test("joining it writes nothing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const t = convexTest(schema, modules);
    const id = await t.mutation(api.summonses.summon, ask);
    vi.setSystemTime(1_800_000_060_000);
    await t.mutation(api.summonses.summon, ask);
    const row = await t.run(async (ctx) => await ctx.db.query("summonses").first());
    expect(row).toMatchObject({ _id: id, updatedAt: 1_800_000_000_000 });
  });

  test("is settled after 200 ended ones, for one agent or every agent", async () => {
    const t = convexTest(schema, modules);
    await ended(t, 200, 1);
    await ended(t, 300, 1, "agent-2");
    await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.summonses.summon, { ...ask, agent: "agent-2" });
    const settle = { subject: "ticket-1", state: "dropped" as const, reason: "Closed." };
    expect(await t.mutation(api.summonses.settle, { ...settle, agent: "agent-1" })).toBe(1);
    expect(await t.mutation(api.summonses.settle, settle)).toBe(1);
  });

  test("shows in forSubject, past 500 ended ones and over one ended the same millisecond", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const t = convexTest(schema, modules);
    await ended(t, 501, 1, "agent-2");
    const id = await t.mutation(api.summonses.summon, ask);
    await ended(t, 1, Date.now());
    const rows = await t.query(api.summonses.forSubject, { subject: "ticket-1" });
    expect(rows.find((row) => row.agent === "agent-1")).toMatchObject({ id, state: "open" });
    expect(rows.find((row) => row.agent === "agent-2")?.state).toBe("dropped");
  });
});
