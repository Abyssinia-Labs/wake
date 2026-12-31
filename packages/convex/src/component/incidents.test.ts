/// <reference types="vite/client" />
// The spec's "Incidents" on the app's side: a list and a claim of their own,
// so a Wake from before them never sees one, and only a check's own run can
// answer it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerCases } from "../../../answer-cases.js";
import { api } from "./_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "./keys.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");
const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const app = "acme";

async function paired(t: ReturnType<typeof convexTest>): Promise<string> {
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
    machine: "Ada's Mac",
    platform: "darwin",
  });
  return key;
}

const ask = (over: Record<string, unknown> = {}) => ({
  agent: "agent-1",
  owner: "ada",
  askedBy: "ada",
  subject: "ticket-1",
  kind: "assigned",
  target: { kind: "incident", ref: "INC-1", url: "https://acme.dev/i/1" },
  repo: "acme/widgets",
  branch: "inc-1",
  prompt: "Read INC-1.",
  ...over,
});
const fix = (over: Record<string, unknown> = {}) =>
  ask({ subject: "inc-1", kind: "incident", commit: BASE, ...over });
const check = (over: Record<string, unknown> = {}) => {
  const { branch: _none, ...rest } = ask({ subject: "check-1", kind: "incident-check" });
  return { ...rest, commit: FIX, base: BASE, ...over };
};

async function ready() {
  const t = convexTest(schema, modules);
  const key = await paired(t);
  await t.mutation(api.wire.takesIncidents, { key });
  return { t, key };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("work an app called so before there were incidents stays ordinary work", async () => {
  const { t, key } = await ready();
  const { prompt, target, ...rest } = ask({ kind: "incident" });
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const row = { ...rest, target, state: "open" as const, at: now, updatedAt: now };
    const make = async (kind: string, subject: string) => {
      const id = await ctx.db.insert("summonses", { ...row, kind, subject });
      await ctx.db.insert("prompts", { summons: id, text: prompt });
      return id;
    };
    // More of them than one list of incidents holds.
    for (let i = 0; i < 10; i += 1) await make("incident", `old-${i}`);
    return [await make("incident", "a"), await make("incident-check", "b")] as const;
  });
  const real = await t.mutation(api.summonses.summon, fix());
  expect((await t.query(api.wire.incidents, { key, app })).map((one) => one.id)).toEqual([real]);
  expect((await t.query(api.wire.pending, { key, app })).map((one) => one.id)).toHaveLength(12);
  expect(await t.mutation(api.wire.claimIncident, { key, id: ids[0] })).toEqual({ claimed: false });
  expect(await t.mutation(api.wire.claim, { key, id: ids[1] })).toMatchObject({ claimed: true });
  // No answer for a commit is asked of it, and an hour doesn't end it.
  await t.mutation(api.wire.finish, { key, id: ids[1], outcome: "done", reason: "Looked." });
  const about = async (subject: string) =>
    (await t.query(api.summonses.forSubject, { subject })).map((one) => [one.state, one.reason]);
  expect(await about("b")).toEqual([["done", "Looked."]]);
  vi.advanceTimersByTime(2 * 3_600_000);
  expect(await t.mutation(api.wire.claim, { key, id: ids[0] })).toMatchObject({ claimed: true });
});

test("a fix and a check reach the place whole, in a list of their own", async () => {
  const { t, key } = await ready();
  const ordinary = await t.mutation(api.summonses.summon, ask());
  const id = await t.mutation(api.summonses.summon, fix());
  const staging = "https://pr-7.staging.acme.dev";
  const second = await t.mutation(api.summonses.summon, check({ staging, tools: ["replayEvent"] }));
  const listed = await t.query(api.wire.incidents, { key, app });
  expect(listed.map((one) => one.id).sort()).toEqual([id, second].sort());
  expect(listed.find((one) => one.id === id)).toMatchObject({ branch: "inc-1", commit: BASE });
  const checking = listed.find((one) => one.id === second);
  expect(checking).toMatchObject({ commit: FIX, base: BASE, staging, tools: ["replayEvent"] });
  expect(checking).not.toHaveProperty("branch");
  const rest = await t.query(api.wire.pending, { key, app });
  expect(rest.map((one) => one.id)).toEqual([ordinary]);
});

test("the claim an older Wake makes never takes an incident", async () => {
  const { t, key } = await ready();
  const id = await t.mutation(api.summonses.summon, fix());
  expect(await t.mutation(api.wire.claim, { key, id })).toEqual({ claimed: false });
  expect(await t.mutation(api.wire.claimIncident, { key, id })).toEqual({
    claimed: true,
    run: { prompt: "Read INC-1." },
  });
  const ordinary = await t.mutation(api.summonses.summon, ask());
  expect(await t.mutation(api.wire.claimIncident, { key, id: ordinary })).toEqual({
    claimed: false,
  });
});

test("with no machine that takes incidents the app hears so, and nothing waits", async () => {
  const t = convexTest(schema, modules);
  const key = await paired(t);
  await t.query(api.wire.pending, { key, app });
  await expect(t.mutation(api.summonses.summon, fix())).rejects.toThrow("NO_INCIDENT_PLACE");
  await t.mutation(api.wire.takesIncidents, { key });
  await t.mutation(api.summonses.summon, fix());
  await t.mutation(api.places.forgetKey, { keyHash: await hashSecret(key) });
  await expect(t.mutation(api.summonses.summon, check())).rejects.toThrow("NO_INCIDENT_PLACE");
  expect(await t.query(api.summonses.forSubject, { subject: "check-1" })).toEqual([]);
});

test("only the owner's own ask starts one", async () => {
  const { t } = await ready();
  await expect(t.mutation(api.summonses.summon, fix({ askedBy: "bo" }))).rejects.toThrow(
    "askedBy is the owner",
  );
});

test("fifty older asks don't hide an incident", async () => {
  const { t, key } = await ready();
  for (let i = 0; i < 50; i++) {
    await t.mutation(api.summonses.summon, ask({ subject: `ticket-${i}` }));
  }
  const id = await t.mutation(api.summonses.summon, fix());
  const listed = await t.query(api.wire.incidents, { key, app });
  expect(listed.map((one) => one.id)).toEqual([id]);
  expect(await t.query(api.wire.pending, { key, app })).toHaveLength(50);
});

test("one no machine takes in an hour fails, and says why", async () => {
  const { t } = await ready();
  await t.mutation(api.summonses.summon, fix());
  vi.advanceTimersByTime(61 * 60_000);
  await t.finishInProgressScheduledFunctions();
  const [row] = await t.query(api.summonses.forSubject, { subject: "inc-1" });
  expect(row).toMatchObject({
    state: "failed",
    reason: expect.stringContaining("No machine that takes incidents"),
  });
});

// The second PR 81 review: one whose job was late stayed claimable.
test("past its hour it isn't claimed, though nothing has ended it yet", async () => {
  const { t, key } = await ready();
  const id = await t.mutation(api.summonses.summon, fix());
  // The clock alone moves: its job hasn't run.
  vi.setSystemTime(Date.now() + 70 * 60_000);
  expect(await t.mutation(api.wire.claimIncident, { key, id })).toEqual({ claimed: false });
  const [row] = await t.query(api.summonses.forSubject, { subject: "inc-1" });
  expect(row?.state).toBe("failed");
});

test("a check is done only with a yes or a no for its own commit", async () => {
  const { t, key } = await ready();
  for (const [reason, state] of answerCases(FIX, BASE)) {
    const subject = `check-${reason}`;
    const id = await t.mutation(api.summonses.summon, check({ subject }));
    await t.mutation(api.wire.claimIncident, { key, id });
    await t.mutation(api.wire.finish, {
      key,
      id,
      outcome: "done",
      ...(reason === undefined ? {} : { reason }),
    });
    const [row] = await t.query(api.summonses.forSubject, { subject });
    expect([reason, row?.state]).toEqual([reason, state]);
    if (state === "failed") expect(row?.reason).not.toMatch(/^yes/);
  }
});

test("settling a check never answers it", async () => {
  const { t } = await ready();
  await t.mutation(api.summonses.summon, check());
  const reason = `yes ${FIX} evidence=none: looks fine`;
  await t.mutation(api.summonses.settle, { subject: "check-1", state: "done", reason });
  const [row] = await t.query(api.summonses.forSubject, { subject: "check-1" });
  expect(row?.state).toBe("dropped");
});
