// Pictures of a fix on staging: only the machine running a check may send
// one, only a JPEG, and the proof that names them comes after.
import { describe, expect, test } from "bun:test";
import { NOT_PICTURES, pictureBytes, pictureCases } from "../../proof-cases";
import { wakeHandler } from "./handler";
import { announce, ask, pairedKey, STORES, testWake } from "./test-db";

const FIX = "a".repeat(40);
const BASE = "b".repeat(40);
const YES = { incidents: true };
const check = { kind: "incident-check", branch: undefined, commit: FIX, base: BASE };

for (const kind of STORES) {
  describe(kind, () => {
    async function ready() {
      const files = new Map<string, { check: string; size: number }>();
      const proofs: unknown[] = [];
      const { wake } = await testWake(kind, {
        onPicture: (row, jpeg) => {
          const its = [...files.values()].filter((one) => one.check === row.id);
          if (its.length >= 2) return null;
          const id = `file-${files.size}`;
          files.set(id, { check: row.id, size: jpeg.byteLength });
          return id;
        },
        onPictureProof: (_row, proof) => {
          proofs.push(proof);
          return "kept";
        },
      });
      const key = await pairedKey(wake);
      await announce(wake, key);
      const handle = wakeHandler(wake);
      const send = async (
        by: string,
        id: string | null,
        body: BodyInit = pictureBytes(),
      ): Promise<[number, unknown]> => {
        const res = await handle(
          new Request(
            `https://acme.dev/wake/v1/prove/picture${id === null ? "" : `?id=${encodeURIComponent(id)}`}`,
            { method: "POST", headers: { authorization: `Bearer ${by}` }, body },
          ),
        );
        return [res?.status ?? 404, await res?.json()];
      };
      return { wake, key, send, files, proofs };
    }

    test("a running check's picture is taken, and named by its proof", async () => {
      const { wake, key, send, files, proofs } = await ready();
      const id = await wake.summon(ask(check));
      const no = (why: string) => [200, { taken: false, why }] as [number, unknown];
      expect(await send(key, id)).toEqual(no("not_yours"));
      await wake.claim(key, id, YES);
      const second = await pairedKey(wake, "Ada's other Mac");
      expect(await send(second, id)).toEqual(no("not_yours"));
      expect(await send(key, "nothing")).toEqual(no("not_yours"));
      expect((await send(`ak_${"0".repeat(64)}`, id))[0]).toBe(401);
      expect((await send(key, null))[0]).toBe(400);
      for (const bad of NOT_PICTURES) expect(await send(key, id, bad)).toEqual(no("shape"));
      expect(files.size).toBe(0);
      expect(await send(key, id)).toEqual([200, { picture: "file-0" }]);
      expect(await send(key, id, pictureBytes(1024 * 1024))).toEqual([200, { picture: "file-1" }]);
      expect(await send(key, id)).toEqual(no("other_proof"));
      expect([...files.values()]).toEqual([
        { check: id, size: 64 },
        { check: id, size: 1024 * 1024 },
      ]);
      const [good] = pictureCases(FIX, BASE, { before: "file-0", after: "file-1" })[0] ?? [];
      expect(await wake.prove(key, id, good)).toEqual({ taken: true });
      expect(proofs).toEqual([good]);
      await wake.finish(key, id, "done", `yes ${FIX} evidence=none: fine`);
      expect(await send(key, id)).toEqual(no("over"));
    });

    test("each proof gets the answer the spec has for it", async () => {
      const { wake, key } = await ready();
      let n = 0;
      for (const [proof, why] of pictureCases(FIX, BASE)) {
        const id = await wake.summon(ask({ ...check, subject: `check-${n++}` }));
        await wake.claim(key, id, YES);
        const answer = why ? { taken: false, why } : { taken: true };
        expect([proof, await wake.prove(key, id, proof)]).toEqual([proof, answer as never]);
      }
    });

    test("a check that ends while its picture is on the way gets none", async () => {
      const { wake, key, files } = await ready();
      const id = await wake.summon(ask(check));
      await wake.claim(key, id, YES);
      const read = async (): Promise<Uint8Array> => {
        await wake.finish(key, id, "failed", "stopped");
        return pictureBytes();
      };
      expect(await wake.picture(key, id, read)).toEqual({ taken: false, why: "over" });
      expect(files.size).toBe(0);
    });

    test("an app with one of the two hooks, or none, takes none", async () => {
      for (const o of [{}, { onProof: () => "kept" as const, onPicture: () => "file" }]) {
        const { wake } = await testWake(kind, o);
        const key = await pairedKey(wake);
        const request = new Request("https://acme.dev/wake/v1/prove/picture?id=x", {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
          body: pictureBytes(),
        });
        expect(await wakeHandler(wake)(request)).toBeNull();
      }
    });
  });
}
