// The spec's `prove` on the app's side: only the machine running a check
// says what it saw of it, about that check's own two commits, once.
import { describe, expect, test } from "bun:test";
import { proofCases } from "../../proof-cases";
import { wakeHandler } from "./handler";
import { type Proof, sameProof } from "./proof";
import { announce, ask, pairedKey, STORES, testWake } from "./test-db";

const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const YES = { incidents: true };
const check = { kind: "incident-check", branch: undefined, commit: FIX, base: BASE };
const [good] = proofCases(FIX, BASE)[0] ?? [];

for (const kind of STORES) {
  describe(kind, () => {
    async function ready() {
      const kept = new Map<string, Proof>();
      const made = await testWake(kind, {
        onProof: (row, proof) => {
          const before = kept.get(row.id);
          if (before) return sameProof(before, proof);
          kept.set(row.id, proof);
          return true;
        },
      });
      const key = await pairedKey(made.wake);
      await announce(made.wake, key);
      const handle = wakeHandler(made.wake);
      const send = async (by: string, body: unknown): Promise<[number, unknown]> => {
        const res = await handle(
          new Request("https://acme.dev/wake/v1/prove", {
            method: "POST",
            headers: { authorization: `Bearer ${by}`, "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        );
        return [res?.status ?? 404, await res?.json()];
      };
      return { ...made, key, kept, send };
    }

    test("each proof gets the answer the spec has for it", async () => {
      const { wake, key, kept, send } = await ready();
      let n = 0;
      for (const [proof, why] of proofCases(FIX, BASE)) {
        const id = await wake.summon(ask({ ...check, subject: `check-${n++}` }));
        await wake.claim(key, id, YES);
        const answer = why ? { taken: false, why } : { taken: true };
        expect([proof, await send(key, { id, proof })]).toEqual([proof, [200, answer]]);
        expect(kept.has(id)).toBe(why === null);
      }
    });

    test("one a run: the same again is taken, another isn't, and none once it is over", async () => {
      const { wake, key, kept, send } = await ready();
      const id = await wake.summon(ask(check));
      expect(await send(key, { id, proof: good })).toEqual([
        200,
        { taken: false, why: "not_yours" },
      ]);
      await wake.claim(key, id, YES);
      for (let i = 0; i < 2; i += 1) {
        expect(await send(key, { id, proof: good })).toEqual([200, { taken: true }]);
      }
      const other = { ...(good as Proof), detail: "something else" };
      expect(await send(key, { id, proof: other })).toEqual([
        200,
        { taken: false, why: "other_proof" },
      ]);
      expect(kept.get(id)).toEqual(good as Proof);
      // Its finish is as it always was: the proof is the app's to put beside it.
      await wake.finish(key, id, "done", `yes ${FIX} evidence=none: fine`);
      expect(await send(key, { id, proof: good })).toEqual([200, { taken: false, why: "over" }]);
    });

    test("another machine's check, another kind and another key get nothing", async () => {
      const { wake, key, kept, send } = await ready();
      const second = await pairedKey(wake, "Ada's other Mac");
      const id = await wake.summon(ask(check));
      await wake.claim(key, id, YES);
      const fix = await wake.summon(
        ask({ subject: "inc", kind: "incident", commit: BASE, branch: "inc-1" }),
      );
      await wake.claim(key, fix, YES);
      const ordinary = await wake.summon(ask({ subject: "other" }));
      await wake.claim(key, ordinary);
      const refused = [200, { taken: false, why: "not_yours" }] as [number, unknown];
      expect(await send(second, { id, proof: good })).toEqual(refused);
      for (const one of [fix, ordinary, "nothing"]) {
        expect(await send(key, { id: one, proof: good })).toEqual(refused);
      }
      expect((await send(`ak_${"0".repeat(64)}`, { id, proof: good }))[0]).toBe(401);
      expect((await send(key, { proof: good }))[0]).toBe(400);
      expect(kept.size).toBe(0);
    });

    test("an app that takes none doesn't serve it", async () => {
      const { wake } = await testWake(kind);
      const key = await pairedKey(wake);
      const request = new Request("https://acme.dev/wake/v1/prove", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ id: "x", proof: good }),
      });
      expect(await wakeHandler(wake)(request)).toBeNull();
    });
  });
}
