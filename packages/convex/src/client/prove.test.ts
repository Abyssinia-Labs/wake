/// <reference types="vite/client" />
// The spec's `wake:prove` through a host's own function: only the machine
// running a check says what it saw of it, about that check's two commits,
// and the host keeps the first one.
import { expect, test } from "vitest";
import { proofCases, requestCases } from "../../../proof-cases.js";
import { api, components } from "../../example/convex/_generated/api.js";
import {
  BASE,
  claim,
  FIX,
  type Harness,
  harness,
  paired,
  summon,
} from "../../example/test-host.js";
import { newPlaceKey } from "../component/keys.js";
import { exposeProve } from "./prove.js";

const [good] = proofCases(FIX, BASE)[0] ?? [];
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
