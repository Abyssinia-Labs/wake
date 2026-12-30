/// <reference types="vite/client" />
// Pictures of a fix on staging, through a host's own route: only the machine
// running a check may send one, only a JPEG, and the proof that names them
// comes after.
import { httpRouter, type RoutableMethod } from "convex/server";
import { expect, test, vi } from "vitest";
import { NOT_PICTURES, pictureBytes, pictureCases } from "../../../proof-cases.js";
import { api, components, internal } from "../../example/convex/_generated/api.js";
import { pictures as example } from "../../example/convex/pictures.js";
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
import { exposeProve, type PictureHooks, registerRoutes } from "./index.js";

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
    const picture = async () =>
      ((await sender(t, key)(id)) as [number, { picture: string }])[1].picture;
    const ids = { before: await picture(), after: await picture() };
    const [proof] = pictureCases(FIX, BASE, ids)[i] ?? [];
    const plain = JSON.parse(JSON.stringify(proof));
    const answer = why ? { taken: false, why } : { taken: true };
    expect([proof, await t.mutation(api.wake.prove, { key, id, proof: plain })]).toEqual([
      proof,
      answer,
    ]);
  }
});

test("a check that ends while its picture is on the way gets none", async () => {
  const t = harness();
  const key = await paired(t);
  const id = await summon(t);
  await claim(t, key, id);
  const pull = async (to: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
    await t.mutation(api.wake.finish, { key, id, outcome: "failed", reason: "stopped" });
    to.enqueue(pictureBytes());
    to.close();
  };
  // Not before somebody reads it, which is after the first look at the check.
  const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 });
  const res = await t.fetch(`/wake/v1/prove/picture?id=${id}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body,
    duplex: "half",
  } as RequestInit);
  expect(await res.json()).toEqual({ taken: false, why: "over" });
  expect(await files(t)).toEqual([]);
});

test("pictures are taken with both hooks or not at all", () => {
  const mounted = (pictures?: PictureHooks): RoutableMethod | undefined => {
    const http = httpRouter();
    registerRoutes(http, components.wake, { app: "acme", ...(pictures ? { pictures } : {}) });
    return http.lookup("/wake/v1/prove/picture", "POST")?.[1];
  };
  const store = async () => "file";
  const keep = async () => true;
  expect(mounted({ store, keep })).toBe("POST");
  // What TypeScript would refuse, JavaScript lets through.
  for (const half of [undefined, { store }, { keep }]) {
    expect(mounted(half as unknown as PictureHooks)).toBeUndefined();
  }
  expect(exposeProve(components.wake, keep, { pictures: { store, keep } })).toBeDefined();
});

test("a picture no proof names goes a while after, and one that is named stays", async () => {
  vi.useFakeTimers();
  try {
    const t = harness();
    const key = await paired(t);
    const id = await summon(t);
    await claim(t, key, id);
    const [, one] = (await sender(t, key)(id)) as [number, { picture: string }];
    await sender(t, key)(id);
    const proof = {
      what: "picture",
      name: "/orders",
      after: { commit: FIX, picture: one.picture },
    };
    expect(await t.mutation(api.wake.prove, { key, id, proof })).toEqual({ taken: true });
    expect(await t.mutation(internal.pictures.sweep, {})).toBe(0);
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60_000);
    expect(await t.mutation(internal.pictures.sweep, {})).toBe(1);
    expect((await files(t)).map((file) => file._id)).toEqual([one.picture]);
    expect(await t.mutation(internal.pictures.sweep, {})).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("the example leaves no file behind whose row was never written", async () => {
  const there = new Set<string>();
  const ctx = {
    storage: {
      store: async () => {
        there.add("file");
        return "file";
      },
      delete: async (id: string) => void there.delete(id),
    },
    runMutation: async () => {
      throw new Error("the write failed");
    },
  } as unknown as Parameters<PictureHooks["store"]>[0];
  const check = { id: "a", subject: "b", agent: "c" };
  await expect(example.store(ctx, check, new Blob())).rejects.toThrow("the write failed");
  expect([...there]).toEqual([]);
});
