/// <reference types="vite/client" />
// The spec's `wake:prove` through a host's own function: only the machine
// running a check says what it saw of it, about that check's two commits,
// and the host keeps the first one.
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { proofCases, requestCases } from "../../../proof-cases.js";
import { api, components } from "../../example/convex/_generated/api.js";
import { hashSecret, newPairCode, newPlaceKey } from "../component/keys.js";
import schema from "../component/schema.js";
import { exposeProve } from "./prove.js";

const app = import.meta.glob("../../example/convex/**/*.*s");
const component = import.meta.glob(["../component/**/*.ts", "!../component/**/*.test.ts"]);
const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const [good] = proofCases(FIX, BASE)[0] ?? [];

function harness() {
  const t = convexTest(undefined, app);
  t.registerComponent("wake", schema, component);
  return t;
}
type Harness = ReturnType<typeof harness>;

async function paired(t: Harness): Promise<string> {
  const code = await hashSecret(newPairCode());
  const key = newPlaceKey("ex_");
  await t.run(async (ctx) => {
    await ctx.runMutation(components.wake.places.storeCode, {
      agent: "agent-1",
      agentName: "Codex",
      owner: "ada",
      codeHash: code,
      expiresAt: Date.now() + 600_000,
    });
    await ctx.runMutation(components.wake.places.pair, {
      codeHash: code,
      keyHash: await hashSecret(key),
      machine: "Ada's Mac",
      platform: "darwin",
    });
    await ctx.runMutation(components.wake.wire.takesIncidents, { key });
  });
  return key;
}

const summon = async (t: Harness, over: Record<string, unknown> = {}): Promise<string> =>
  await t.run(
    async (ctx) =>
      await ctx.runMutation(components.wake.summonses.summon, {
        agent: "agent-1",
        owner: "ada",
        askedBy: "ada",
        subject: "check-1",
        kind: "incident-check",
        target: { kind: "incident", ref: "INC-1", url: "https://acme.dev/i/1" },
        repo: "acme/widgets",
        commit: FIX,
        base: BASE,
        prompt: "Read INC-1.",
        ...over,
      }),
  );
const claim = async (t: Harness, key: string, id: string) =>
  await t.run(
    async (ctx) => await ctx.runMutation(components.wake.wire.claimIncident, { key, id }),
  );
const kept = async (t: Harness) =>
  await t.run(async (ctx) => await ctx.db.query("proofs").collect());

test("each proof gets the answer the spec has for it", async () => {
  const t = harness();
  const key = await paired(t);
  let n = 0;
  for (const [proof, why] of [...proofCases(FIX, BASE), ...requestCases(FIX, BASE)]) {
    const id = await summon(t, { subject: `check-${n++}` });
    await claim(t, key, id);
    const answer = why ? { taken: false, why } : { taken: true };
    // Convex carries no `undefined`: such a field is left out on its way.
    const sent = JSON.parse(JSON.stringify(proof));
    expect([proof, await t.mutation(api.wake.prove, { key, id, proof: sent })]).toEqual([
      proof,
      answer,
    ]);
  }
  expect(await kept(t)).toHaveLength(proofCases(FIX, BASE).filter(([, why]) => !why).length);
});

test("one a run: the same again is taken, another isn't, and none once it is over", async () => {
  const t = harness();
  const key = await paired(t);
  const id = await summon(t);
  const prove = (proof: unknown, by = key) => t.mutation(api.wake.prove, { key: by, id, proof });
  expect(await prove(good)).toEqual({ taken: false, why: "not_yours" });
  await claim(t, key, id);
  expect(await prove(good)).toEqual({ taken: true });
  expect(await prove(good)).toEqual({ taken: true });
  expect(await prove({ ...(good as object), detail: "something else" })).toEqual({
    taken: false,
    why: "other_proof",
  });
  expect(await kept(t)).toMatchObject([{ check: id, proof: good }]);
  await expect(prove(good, newPlaceKey("ex_"))).rejects.toThrow("UNPAIRED");
  await t.mutation(api.wake.finish, {
    key,
    id,
    outcome: "done",
    reason: `yes ${FIX} evidence=none: fine`,
  });
  expect(await prove(good)).toEqual({ taken: false, why: "over" });
});

test("one of each kind a run, and none of a kind the host doesn't take", async () => {
  const t = harness();
  const key = await paired(t);
  const id = await summon(t);
  await claim(t, key, id);
  const [request] = requestCases(FIX, BASE)[0] ?? [];
  const other = { ...(request as object), detail: "something else" };
  const prove = (proof: unknown) => t.mutation(api.wake.prove, { key, id, proof });
  expect(await prove(good)).toEqual({ taken: true });
  expect(await prove(request)).toEqual({ taken: true });
  expect(await prove(request)).toEqual({ taken: true });
  expect(await prove(other)).toEqual({ taken: false, why: "other_proof" });
  const testsOnly = exposeProve(components.wake, async () => true) as unknown as {
    _handler: (ctx: unknown, args: unknown) => Promise<unknown>;
  };
  const answer = await t.run((ctx) => testsOnly._handler(ctx, { key, id, proof: request }));
  expect(answer).toEqual({ taken: false, why: "shape" });
});

test("another machine's check, another kind and no summons get nothing", async () => {
  const t = harness();
  const [key, second] = [await paired(t), await paired(t)];
  const id = await summon(t);
  await claim(t, key, id);
  const fix = await summon(t, {
    subject: "inc-1",
    kind: "incident",
    branch: "inc-1",
    commit: BASE,
    base: undefined,
  });
  await claim(t, key, fix);
  const refused = { taken: false, why: "not_yours" };
  expect(await t.mutation(api.wake.prove, { key: second, id, proof: good })).toEqual(refused);
  for (const one of [fix, "nothing"]) {
    expect(await t.mutation(api.wake.prove, { key, id: one, proof: good })).toEqual(refused);
  }
  expect(await kept(t)).toEqual([]);
});
