/// <reference types="vite/client" />
// Pictures of a fix on staging, through a host's own route: only the machine
// running a check may send one, only a JPEG, and the proof that names them
// comes after.
import { expect, test } from "vitest";
import { NOT_PICTURES, pictureBytes, pictureCases } from "../../../proof-cases.js";
import { api } from "../../example/convex/_generated/api.js";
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

const sender =
  (t: Harness, key: string) =>
  async (id: string | null, body: BodyInit = pictureBytes(), by = key): Promise<unknown[]> => {
    const at = `/wake/v1/prove/picture${id === null ? "" : `?id=${encodeURIComponent(id)}`}`;
    const headers = { authorization: `Bearer ${by}` };
    const res = await t.fetch(at, { method: "POST", headers, body });
    return [res.status, await res.json()];
  };
const no = (why: string) => [200, { taken: false, why }];
const files = async (t: Harness) =>
  await t.run(async (ctx) => await ctx.db.system.query("_storage").collect());

test("a running check's picture is taken, and named by its proof", async () => {
  const t = harness();
  const key = await paired(t);
  const send = sender(t, key);
  const id = await summon(t);
  expect(await send(id)).toEqual(no("not_yours"));
  await claim(t, key, id);
  expect(await send(id, pictureBytes(), await paired(t))).toEqual(no("not_yours"));
  expect(await send("nothing")).toEqual(no("not_yours"));
  expect((await send(id, pictureBytes(), newPlaceKey("ex_")))[0]).toBe(401);
  expect((await send(null))[0]).toBe(400);
  for (const bad of NOT_PICTURES) expect(await send(id, bad)).toEqual(no("shape"));
  expect(await files(t)).toEqual([]);

  const [, one] = (await send(id)) as [number, { picture: string }];
  const [, two] = (await send(id, pictureBytes(1024 * 1024))) as [number, { picture: string }];
  // The host's own limit, and nothing of the third is left.
  expect(await send(id)).toEqual(no("other_proof"));
  expect(await files(t)).toHaveLength(2);

  const [good] = pictureCases(FIX, BASE, { before: one.picture, after: two.picture })[0] ?? [];
  // A name nobody gave out is no picture of this check's.
  const [other] = pictureCases(FIX, BASE)[0] ?? [];
  const prove = (proof: unknown) => t.mutation(api.wake.prove, { key, id, proof });
  expect(await prove(other)).toEqual({ taken: false, why: "other_proof" });
  expect(await prove(good)).toEqual({ taken: true });
  expect(await prove(good)).toEqual({ taken: true });
  await t.mutation(api.wake.finish, {
    key,
    id,
    outcome: "done",
    reason: `yes ${FIX} evidence=none: fine`,
  });
  expect(await send(id)).toEqual(no("over"));
});

test("each proof gets the answer the spec has for it", async () => {
  const t = harness();
  const key = await paired(t);
  let n = 0;
  for (const [i, [, why]] of pictureCases(FIX, BASE).entries()) {
    const id = await summon(t, { subject: `check-${n++}` });
    await claim(t, key, id);
    const [, sent] = (await sender(t, key)(id)) as [number, { picture: string }];
    const ids = { before: sent.picture, after: sent.picture };
    const [proof] = pictureCases(FIX, BASE, ids)[i] ?? [];
    const plain = JSON.parse(JSON.stringify(proof));
    const answer = why ? { taken: false, why } : { taken: true };
    expect([proof, await t.mutation(api.wake.prove, { key, id, proof: plain })]).toEqual([
      proof,
      answer,
    ]);
  }
});
