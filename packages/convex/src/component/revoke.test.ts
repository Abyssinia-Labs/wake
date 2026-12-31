/// <reference types="vite/client" />
// Revoking an agent (review S5): it is kept as revoked, so no key of its
// opens anything and no code of its pairs, however many rows it has.
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;

async function code(t: T, table: "places" | "devices", agent = "agent-1"): Promise<string> {
  const one = newPairCode();
  await t.mutation(api[table].storeCode, {
    agent,
    agentName: "Claude",
    owner: "ada",
    codeHash: await hashSecret(one),
    expiresAt: Date.now() + 600_000,
  });
  return one;
}

async function placeKey(t: T, agent = "agent-1"): Promise<string> {
  const key = newPlaceKey("ex_");
  await t.mutation(api.places.pair, {
    codeHash: await hashSecret(await code(t, "places", agent)),
    keyHash: await hashSecret(key),
    machine: "m",
    platform: "darwin",
  });
  return key;
}

async function watchKey(t: T, agent = "agent-1"): Promise<string> {
  const key = newPlaceKey("ex_");
  await t.mutation(api.devices.watch, {
    codeHash: await hashSecret(await code(t, "devices", agent)),
    keyHash: await hashSecret(key),
    name: "Phone",
    platform: "ios",
  });
  return key;
}

describe("a revoked agent", () => {
  test("none of its devices is told anything from that moment, also past the first hundred", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const push = {
        kinds: ["ask" as const],
        apns: { token: "ab", environment: "production" as const },
      };
      for (let i = 0; i < 101; i += 1) {
        const row = { agent: "agent-1", owner: "ada", keyHash: `d-${i}`, agentName: "Claude" };
        await ctx.db.insert("devices", { ...row, name: "d", platform: "ios", madeAt: 1, push });
      }
    });
    const targets = () => t.query(api.devices.alertTargets, { agent: "agent-1", kind: "ask" });
    expect(await targets()).toHaveLength(100);
    await t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    // Before the step that forgets the last one.
    expect(await targets()).toEqual([]);
  });

  test("its keys open nothing, even past 500 forgotten places and devices", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        const row = { agent: "agent-1", owner: "ada", keyHash: `old-${i}`, forgottenAt: 1 };
        await ctx.db.insert("places", { ...row, machine: "m", platform: "darwin", pairedAt: 1 });
        await ctx.db.insert("devices", {
          ...row,
          agentName: "Claude",
          name: "d",
          platform: "ios",
          madeAt: 1,
        });
      }
    });
    const place = await placeKey(t);
    const device = await watchKey(t);
    await t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    await expect(t.query(api.wire.pending, { key: place, app: "example" })).rejects.toThrow(
      "UNPAIRED",
    );
    await expect(t.query(api.watch.device, { key: device })).rejects.toThrow("UNPAIRED");
  });

  test("a code made for it after is spent, and answers agent_unavailable", async () => {
    const t = convexTest(schema, modules);
    await placeKey(t);
    await t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    const late = await code(t, "places");
    const pairing = { keyHash: "k", machine: "m", platform: "darwin" };
    const codeHash = await hashSecret(late);
    expect(await t.mutation(api.places.pair, { ...pairing, codeHash })).toEqual({
      refused: "agent_unavailable",
    });
    expect(await t.mutation(api.places.pair, { ...pairing, codeHash })).toEqual({
      refused: "code_invalid",
    });
    const watching = { keyHash: "w", name: "Phone", platform: "ios" as const };
    const watchHash = await hashSecret(await code(t, "devices"));
    expect(await t.mutation(api.devices.watch, { ...watching, codeHash: watchHash })).toEqual({
      refused: "agent_unavailable",
    });
    // Another agent is untouched.
    await expect(
      t.query(api.wire.pending, { key: await placeKey(t, "agent-2"), app: "example" }),
    ).resolves.toEqual([]);
  });

  test("it can't be summoned", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    const target = { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" };
    const ask = { agent: "agent-1", owner: "ada", askedBy: "ada", subject: "s", kind: "assigned" };
    await expect(
      t.mutation(api.summonses.summon, { ...ask, target, prompt: "Read it." }),
    ).rejects.toThrow("AGENT_UNAVAILABLE");
  });

  test("what waits is dropped and what runs fails, in batches past the first", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const key = await placeKey(t);
    const target = { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" };
    const ask = (subject: string) => ({
      agent: "agent-1",
      owner: "ada",
      askedBy: "ada",
      subject,
      kind: "assigned",
      target,
      prompt: "Read it.",
    });
    const claimed = await t.mutation(api.summonses.summon, ask("claimed"));
    await t.mutation(api.wire.claim, { key, id: claimed });
    for (let i = 0; i < 120; i++) await t.mutation(api.summonses.summon, ask(`t-${i}`));
    await t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    // The batches after the first, each scheduled to run at once; nothing later.
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
    }
    const states = await t.run(async (ctx) =>
      (await ctx.db.query("summonses").collect()).map((row) => row.state),
    );
    expect(states.filter((state) => state === "dropped")).toHaveLength(120);
    expect(states.filter((state) => state === "failed")).toHaveLength(1);
    vi.useRealTimers();
  });
});
