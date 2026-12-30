// The spec's `prove` on the app's side: only the machine running a check
// says what it saw of it, about that check's own two commits, once.
import { describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { proofCases, requestCases } from "../../proof-cases";
import { claimHeld as pgHeld } from "./drizzle";
import { wakeHandler } from "./handler";
import { type AnyProof, type Proof, sameProof } from "./proof";
import type { ProofHook } from "./proving";
import { claimHeld as sqliteHeld } from "./sqlite";
import { announce, ask, databaseOf, pairedKey, STORES, testWake } from "./test-db";

const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const YES = { incidents: true };
const check = { kind: "incident-check", branch: undefined, commit: FIX, base: BASE };
const [good] = proofCases(FIX, BASE)[0] ?? [];

for (const kind of STORES) {
  describe(kind, () => {
    async function ready() {
      const kept = new Map<string, AnyProof>();
      const requests = new Map<string, AnyProof>();
      const into = (all: Map<string, AnyProof>) => (row: { id: string }, proof: AnyProof) => {
        const before = all.get(row.id);
        if (before) return sameProof(before, proof) ? "kept" : "other_proof";
        all.set(row.id, proof);
        return "kept";
      };
      const made = await testWake(kind, { onProof: into(kept), onRequestProof: into(requests) });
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
      return { ...made, key, kept, requests, send };
    }

    test("each proof gets the answer the spec has for it", async () => {
      const { wake, key, kept, requests, send } = await ready();
      let n = 0;
      for (const [proof, why] of [...proofCases(FIX, BASE), ...requestCases(FIX, BASE)]) {
        const id = await wake.summon(ask({ ...check, subject: `check-${n++}` }));
        await wake.claim(key, id, YES);
        const answer = why ? { taken: false, why } : { taken: true };
        expect([proof, await send(key, { id, proof })]).toEqual([proof, [200, answer]]);
        expect(kept.has(id) || requests.has(id)).toBe(why === null);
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

    test("one of each kind a run, and none of a kind the app doesn't take", async () => {
      const { wake, key, send } = await ready();
      const id = await wake.summon(ask(check));
      await wake.claim(key, id, YES);
      const [request] = requestCases(FIX, BASE)[0] ?? [];
      const other = { ...(request as object), detail: "something else" };
      for (const [proof, answer] of [
        [good, { taken: true }],
        [request, { taken: true }],
        [request, { taken: true }],
        [other, { taken: false, why: "other_proof" }],
      ]) {
        expect(await send(key, { id, proof })).toEqual([200, answer]);
      }
      const testsOnly = await testWake(kind, { onProof: () => "kept" });
      const second = await pairedKey(testsOnly.wake);
      await announce(testsOnly.wake, second);
      const its = await testsOnly.wake.summon(ask(check));
      await testsOnly.wake.claim(second, its, YES);
      const refused = { taken: false, why: "shape" };
      expect(await testsOnly.wake.prove(second, its, request)).toEqual(refused as never);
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

    // The PR 82 review: the claim was checked, the run ended, and then the proof was stored.
    test("a run that ends while its proof is stored: the app's own statement keeps none", async () => {
      const { store, run, rows } = await databaseOf(kind);
      await run("CREATE TABLE proofs (check_id text PRIMARY KEY, proof text NOT NULL)");
      const claimHeld = kind === "postgres" ? pgHeld : sqliteHeld;
      let between: (() => Promise<unknown>) | null = null;
      const onProof: ProofHook = async (row, proof) => {
        await between?.();
        await rows(sql`insert into proofs select ${row.id}, ${JSON.stringify(proof)}
          where ${claimHeld(row)} on conflict do nothing`);
        const kept = await rows(sql`select proof from proofs where check_id = ${row.id}`);
        return kept.length > 0 ? "kept" : "over";
      };
      const { wake } = await testWake(kind, { onProof }, store);
      const key = await pairedKey(wake);
      await announce(wake, key);
      const claimed = async (subject: string): Promise<string> => {
        const id = await wake.summon(ask({ ...check, subject }));
        await wake.claim(key, id, YES);
        return id;
      };
      const first = await claimed("check-1");
      expect(await wake.prove(key, first, good)).toEqual({ taken: true });
      const second = await claimed("check-2");
      between = () => wake.finish(key, second, "done", `yes ${FIX} evidence=none: fine`);
      expect(await wake.prove(key, second, good)).toEqual({ taken: false, why: "over" });
      expect(await rows(sql`select check_id from proofs`)).toHaveLength(1);
      // Only for the place that has it, too.
      const other = { id: await claimed("check-3"), place: "another" };
      expect(await rows(sql`select 1 where ${claimHeld(other)}`)).toEqual([]);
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
