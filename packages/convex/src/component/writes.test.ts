/// <reference types="vite/client" />
// Writes that change nothing anyone reads (review S8), and text people
// read (S9).
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";
import { cleanReason } from "./shape.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const ask = {
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "ticket-1",
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
  prompt: "Read it.",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("a place's last sight", () => {
  test("is written at most every five minutes, so pending isn't re-run by each call", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const t = convexTest(schema, modules);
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
    const id = await t.mutation(api.summonses.summon, ask);
    await t.mutation(api.wire.claim, { key, id });
    const place = () => t.run(async (ctx) => await ctx.db.query("places").first());
    const claimed = await place();
    vi.setSystemTime(1_800_000_060_000);
    await t.mutation(api.wire.started, { key, id, run: { name: "amber-heron", tool: "claude" } });
    await t.mutation(api.wire.waiting, { key, id, waiting: true });
    expect(await place()).toEqual(claimed);
    vi.setSystemTime(1_800_000_400_000);
    await t.mutation(api.wire.waiting, { key, id, waiting: false });
    expect((await place())?.lastSeenAt).toBe(1_800_000_400_000);
    // finish says whether it ended anything: never throws for another's.
    const finish = { key, id, outcome: "done" as const };
    expect(await t.mutation(api.wire.finish, { ...finish, id: "nope" })).toBe(false);
    expect(await t.mutation(api.wire.finish, finish)).toBe(true);
    expect(await t.mutation(api.wire.finish, finish)).toBe(false);
  });
});

describe("a finish's reason", () => {
  test("loses control and format characters, keeping lines", () => {
    expect(cleanReason("Tests\u001b[31m failed​\nsee CI\tlog")).toBe(
      "Tests [31m failed\nsee CI\tlog",
    );
    expect(cleanReason("x".repeat(400))).toHaveLength(300);
  });
});
