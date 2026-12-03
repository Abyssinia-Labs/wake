/// <reference types="vite/client" />
// A person's runs list reads by state through an index, so any number of
// dropped summonses, or another scope's, can't hide what ran (review of
// PR 69, #6).
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const row = {
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "s",
  kind: "assigned",
  target: { kind: "ticket", ref: "ACME-1", url: "https://app.example.com/t/1" },
};

test("what ran shows past 600 newer dropped ones and another scope's", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("summonses", { ...row, scope: "w1", state: "done", at: 1, updatedAt: 1 });
    for (let i = 0; i < 600; i++) {
      await ctx.db.insert("summonses", { ...row, state: "dropped", at: 2, updatedAt: 2 + i });
    }
    for (let i = 0; i < 600; i++) {
      await ctx.db.insert("summonses", { ...row, scope: "w2", state: "done", at: 2, updatedAt: 2 });
    }
  });
  const mine = await t.query(api.runs.forOwner, { owner: "ada", scope: "w1" });
  expect(mine.map((one) => [one.scope, one.state])).toEqual([["w1", "done"]]);
  const all = await t.query(api.runs.forOwner, { owner: "ada", limit: 3 });
  expect(all.map((one) => one.state)).toEqual(["done", "done", "done"]);
});
