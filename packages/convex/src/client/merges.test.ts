/// <reference types="vite/client" />
// The spec's `wake:toMerge` and `wake:merged` through a host's own
// functions: each machine hears only of its owner's live fixes, and the
// host keeps one outcome of each.
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { MERGE_COMMIT, mergeCases, mergeOrders, wrongReports } from "../../../merge-cases.js";
import { api, components } from "../../example/convex/_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "../component/keys.js";
import schema from "../component/schema.js";
import { exposeMerges } from "./merges.js";

const app = import.meta.glob("../../example/convex/**/*.*s");
const component = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const fix = {
  repo: "acme/widgets",
  pull: 12,
  head: "a".repeat(40),
  branch: "acme-7-incident-fix-1",
  base: "main",
};
const done = { merged: true, commit: MERGE_COMMIT };
/** What a report says it is about. */
const about = { pull: fix.pull, head: fix.head };

function harness() {
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  return t;
}
type Harness = ReturnType<typeof harness>;

async function paired(t: Harness, owner = "ada"): Promise<string> {
  const code = await hashSecret(newPairCode());
  const key = newPlaceKey("ex_");
  await t.run(async (ctx) => {
    await ctx.runMutation(components.wake.places.storeCode, {
      agent: `agent-${owner}`,
      agentName: "Claude",
      owner,
      codeHash: code,
      expiresAt: Date.now() + 600_000,
    });
    await ctx.runMutation(components.wake.places.pair, {
      codeHash: code,
      keyHash: await hashSecret(key),
      machine: `${owner}'s Mac`,
      platform: "darwin",
    });
  });
  return key;
}
const live = (t: Harness, owner = "ada"): Promise<string> =>
  t.run(async (ctx) => await ctx.db.insert("fixes" as never, { owner, fix } as never));

test("each outcome gets the answer the spec has for it", async () => {
  const t = harness();
  const key = await paired(t);
  for (const [outcome, fits] of mergeCases) {
    const id = await live(t);
    expect([outcome, await t.mutation(api.wake.merged, { key, id, ...about, outcome })]).toEqual([
      outcome,
      { taken: fits },
    ]);
  }
  const kept = await t.query(api.wake.toMerge, { key });
  expect(kept).toHaveLength(
    mergeCases.filter(([outcome, fits]) => !fits || (outcome as { why?: string }).why === "rights")
      .length,
  );
});

test("listed until its outcome is known, and one outcome each", async () => {
  const t = harness();
  const [key, second] = [await paired(t), await paired(t)];
  const id = await live(t);
  expect(await t.query(api.wake.toMerge, { key })).toEqual([{ id, ...fix }]);
  expect(await t.query(api.wake.toMerge, { key: second })).toEqual([{ id, ...fix }]);
  const tell = (by: string, outcome: unknown) =>
    t.mutation(api.wake.merged, { key: by, id, ...about, outcome });
  expect(await tell(key, done)).toEqual({ taken: true });
  // The owner's other machine found it merged, or an answer got lost.
  expect(await tell(second, done)).toEqual({ taken: true });
  expect(await tell(second, { merged: false, why: "rights" })).toEqual({ taken: false });
  expect(await t.query(api.wake.toMerge, { key })).toEqual([]);
});

test("`rights` settles nothing: the fix stays listed, and another machine's outcome counts", async () => {
  const t = harness();
  const [key, second] = [await paired(t), await paired(t)];
  const id = await live(t);
  const tell = (by: string, outcome: unknown) =>
    t.mutation(api.wake.merged, { key: by, id, ...about, outcome });
  const rights = { merged: false, why: "rights" };
  expect(await tell(key, rights)).toEqual({ taken: true });
  expect(await tell(second, rights)).toEqual({ taken: true });
  expect(await t.query(api.wake.toMerge, { key: second })).toEqual([{ id, ...fix }]);
  expect(await tell(second, done)).toEqual({ taken: true });
  expect(await t.query(api.wake.toMerge, { key })).toEqual([]);
  // One that comes late takes nothing back.
  expect(await tell(key, rights)).toEqual({ taken: false });
  expect(await tell(key, done)).toEqual({ taken: true });
});

test("`merged` wins in whatever order the reports come, and nothing takes its place", async () => {
  const t = harness();
  const key = await paired(t);
  for (const [told, kept] of mergeOrders) {
    const id = await live(t);
    for (const [outcome, taken] of told) {
      const said = await t.mutation(api.wake.merged, { key, id, ...about, outcome });
      expect([told, outcome, said]).toEqual([told, outcome, { taken }]);
    }
    const row = await t.run(async (ctx) => await ctx.db.get(id as never));
    expect(row).toMatchObject({ outcome: kept, settled: true });
  }
});

test("a report about another pull request or commit under that id says nothing about this fix", async () => {
  const t = harness();
  const key = await paired(t);
  const id = await live(t);
  for (const wrong of wrongReports) {
    const report = { key, id, ...about, ...wrong, outcome: done };
    expect([wrong, await t.mutation(api.wake.merged, report)]).toEqual([wrong, { taken: false }]);
  }
  expect(await t.query(api.wake.toMerge, { key })).toEqual([{ id, ...fix }]);
});

test("another owner's machine sees and says nothing, and a key that opens nothing is UNPAIRED", async () => {
  const t = harness();
  const [key, stranger] = [await paired(t), await paired(t, "eve")];
  const id = await live(t);
  expect(await t.query(api.wake.toMerge, { key: stranger })).toEqual([]);
  const refused = { taken: false };
  expect(await t.mutation(api.wake.merged, { key: stranger, id, ...about, outcome: done })).toEqual(
    refused,
  );
  expect(await t.mutation(api.wake.merged, { key, id: "none", ...about, outcome: done })).toEqual(
    refused,
  );
  const nobody = newPlaceKey("ex_");
  await expect(t.query(api.wake.toMerge, { key: nobody })).rejects.toThrow("UNPAIRED");
  // Asked before the outcome is read: a stranger learns nothing of its shape.
  await expect(
    t.mutation(api.wake.merged, { key: nobody, id, ...about, outcome: "x" }),
  ).rejects.toThrow("UNPAIRED");
  expect(await t.query(api.wake.toMerge, { key })).toHaveLength(1);
});

test("a report of another shape doesn't reach the host", async () => {
  const t = harness();
  const key = await paired(t);
  const heard: unknown[] = [];
  const { merged } = exposeMerges(components.wake, {
    list: async () => [],
    merged: async (_, __, one) => heard.push(one) > 0,
  }) as unknown as { merged: { _handler: (ctx: unknown, args: unknown) => Promise<unknown> } };
  const tell = (over: object) =>
    t.run((ctx) => merged._handler(ctx, { key, id: "f1", ...about, ...over, outcome: done }));
  for (const wrong of wrongReports.slice(2)) {
    expect([wrong, await tell(wrong)]).toEqual([wrong, { taken: false }]);
  }
  expect(heard).toEqual([]);
  expect(await tell({})).toEqual({ taken: true });
  expect(heard).toEqual([{ id: "f1", ...about, outcome: done }]);
});

test("at most 20 of them, whatever the host lists", async () => {
  const t = harness();
  const key = await paired(t);
  const { toMerge } = exposeMerges(components.wake, {
    list: async (_, who) =>
      Array.from({ length: 30 }, (_, i) => ({ id: `${who.agent}${i}`, ...fix })),
    merged: async () => false,
  }) as unknown as { toMerge: { _handler: (ctx: unknown, args: unknown) => Promise<unknown[]> } };
  const listed = await t.run((ctx) => toMerge._handler(ctx, { key }));
  expect(listed).toHaveLength(20);
  expect(listed[0]).toMatchObject({ id: "agent-ada0" });
});
