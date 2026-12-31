/// <reference types="vite/client" />
// Revoking an agent and forgetting a place, however much work they hold: the
// key is refused from that transaction on, and all of the work ends after it,
// inside what Convex reads and writes in one transaction (16 MiB each). The
// same limit holds for deleting a scope.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api.js";
import { hashSecret, newPlaceKey } from "./keys.js";
import schema from "./schema.js";
import { MAX_PROMPT } from "./shape.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const LARGEST = "\u6f22".repeat(MAX_PROMPT); // three bytes each
const target = { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

type Kept = "on its row" | "apart";

/** A place with `count` summonses of its agent: `state`, and their prompts kept as 0.4 or as now. */
async function scene(count: number, state: "open" | "claimed", text: string, kept: Kept) {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const key = newPlaceKey("ex_");
  const keyHash = await hashSecret(key);
  const now = Date.now();
  const who = { agent: "agent-1", owner: "ada", scope: "ws-1" };
  const place = await t.run(
    async (ctx) =>
      await ctx.db.insert("places", {
        ...{ ...who, keyHash, machine: "m", platform: "darwin", pairedAt: now },
      }),
  );
  const ids: string[] = [];
  for (let from = 0; from < count; from += 25) {
    await t.run(async (ctx) => {
      for (let i = from; i < Math.min(from + 25, count); i += 1) {
        const id = await ctx.db.insert("summonses", {
          ...{ ...who, askedBy: "ada", subject: `t-${i}`, kind: "assigned", target, state },
          ...{ at: now, updatedAt: now, dueAt: now + 1e9 },
          ...(state === "claimed" ? { place, claimedAt: now } : {}),
          ...(kept === "on its row" ? { prompt: text } : {}),
        });
        ids.push(id);
        if (kept === "apart") await ctx.db.insert("prompts", { summons: id, text, scope: "ws-1" });
      }
    });
  }
  /** Each step the last one scheduled, one at a time; how many there were. */
  const steps = async () => {
    let ran = 0;
    for (; ran < 50; ran += 1) {
      const due = await t.run(
        async (ctx) =>
          (await ctx.db.system.query("_scheduled_functions").collect()).filter(
            (job) => job.state.kind === "pending" && job.scheduledTime <= Date.now() + 1,
          ).length,
      );
      if (due === 0) break;
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
    }
    return ran;
  };
  const states = async () => {
    const seen = new Map<string, number>();
    for (const id of ids) {
      const row = await t.run(async (ctx) => {
        const own = ctx.db.normalizeId("summonses", id);
        return own ? await ctx.db.get(own) : null;
      });
      const about = `${row?.state}: ${row?.reason}`;
      seen.set(about, (seen.get(about) ?? 0) + 1);
    }
    return Object.fromEntries(seen);
  };
  const refused = async (id = ids[0] ?? "") => {
    await expect(t.query(api.wire.pending, { key, app: "example" })).rejects.toThrow("UNPAIRED");
    await expect(t.mutation(api.wire.claim, { key, id })).rejects.toThrow("UNPAIRED");
    const finish = { key, id, outcome: "done" as const };
    await expect(t.mutation(api.wire.finish, finish)).rejects.toThrow("UNPAIRED");
  };
  return { t, key, keyHash, ids, steps, states, refused };
}

const REVOKED = "failed: The agent was revoked.";
const FORGOTTEN = "failed: The machine was forgotten.";

describe.each<Kept>(["on its row", "apart"])("a hundred of the largest prompts, %s", (kept) => {
  test("a revoked agent's waiting work is dropped", async () => {
    const s = await scene(100, "open", LARGEST, kept);
    await s.t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    await s.refused();
    expect(await s.states()).toEqual({ "open: undefined": 100 });
    await s.steps();
    expect(await s.states()).toEqual({ "dropped: The agent was revoked.": 100 });
  });

  test("a revoked agent's runs fail, and a forgotten place's", async () => {
    const revoked = await scene(100, "claimed", LARGEST, kept);
    await revoked.t.mutation(api.places.revokeAgent, { agent: "agent-1" });
    await revoked.refused();
    await revoked.steps();
    expect(await revoked.states()).toEqual({ [REVOKED]: 100 });

    const forgotten = await scene(100, "claimed", LARGEST, kept);
    await forgotten.t.mutation(api.places.forget, { keyHash: forgotten.keyHash });
    await forgotten.refused();
    await forgotten.steps();
    expect(await forgotten.states()).toEqual({ [FORGOTTEN]: 100 });
  });
});

test.each<Kept>(["on its row", "apart"])("a scope with them is deleted whole, %s", async (kept) => {
  const s = await scene(100, "open", LARGEST, kept);
  let calls = 0;
  while (!(await s.t.mutation(api.scopes.deleteScope, { scope: "ws-1" })).done) calls += 1;
  expect(calls).toBeLessThan(10);
  expect(await s.states()).toEqual({ "undefined: undefined": 100 });
});

test("a hundred and one small runs all end, whichever way their place stops working", async () => {
  const forgets = [
    async (s: Awaited<ReturnType<typeof scene>>) =>
      await s.t.mutation(api.places.forgetKey, { keyHash: s.keyHash }),
    async (s: Awaited<ReturnType<typeof scene>>) => {
      const [place] = await s.t.query(api.places.list, { agent: "agent-1" });
      await s.t.mutation(api.places.remove, { agent: "agent-1", place: place?.id ?? "" });
    },
  ];
  for (const forget of forgets) {
    const s = await scene(101, "claimed", "Read it.", "apart");
    await forget(s);
    await s.refused();
    expect(await s.states()).toEqual({ "claimed: undefined": 101 });
    await s.steps();
    expect(await s.states()).toEqual({ [FORGOTTEN]: 101 });
  }
  const s = await scene(101, "claimed", "Read it.", "apart");
  await s.t.mutation(api.places.revokeAgent, { agent: "agent-1" });
  await s.steps();
  expect(await s.states()).toEqual({ [REVOKED]: 101 });
});

test("revoked or forgotten twice, in between or with nothing to end, it ends each once", async () => {
  const s = await scene(30, "claimed", "Read it.", "apart");
  await s.t.mutation(api.places.forget, { keyHash: s.keyHash });
  await s.t.mutation(api.places.revokeAgent, { agent: "agent-1" });
  await s.t.mutation(api.places.revokeAgent, { agent: "agent-1" });
  await s.steps();
  const states = await s.states();
  expect((states[REVOKED] ?? 0) + (states[FORGOTTEN] ?? 0)).toBe(30);
  // Nothing goes on by itself once all of it ended.
  await s.t.mutation(internal.revoke.retire, { agent: "agent-1" });
  expect(await s.steps()).toBe(0);
});
