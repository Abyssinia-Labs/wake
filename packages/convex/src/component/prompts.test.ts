/// <reference types="vite/client" />
// A prompt is up to 64 KiB, and the summons row is read by every reactive
// list (review S6): the prompt sits in its own table, read only by a
// winning claim.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;
const prompt = `Read ACME-1 with getticket. ${"x".repeat(60_000)}`;
const ask = {
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "ticket-1",
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
  prompt,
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

describe("a summons's prompt", () => {
  test("is kept off the summons row, and only the winning claim reads it", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const id = await t.mutation(api.summonses.summon, ask);
    const row = await t.run(async (ctx) => await ctx.db.query("summonses").first());
    expect(row?.prompt).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain("getticket");
    expect(await t.mutation(api.wire.claim, { key, id })).toEqual({
      claimed: true,
      run: { prompt },
    });
  });

  test("a summons made before 0.5 keeps its prompt on the row, and the claim still reads it", async () => {
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const now = Date.now();
    const id = await t.run(
      async (ctx) =>
        await ctx.db.insert("summonses", { ...ask, state: "open", at: now, updatedAt: now }),
    );
    expect(await t.mutation(api.wire.claim, { key, id })).toEqual({
      claimed: true,
      run: { prompt },
    });
  });
});
