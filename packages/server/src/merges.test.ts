// The spec's `merges` and `merged` on the app's side: each machine hears
// only of its owner's live fixes, and the app keeps one outcome of each.
import { describe, expect, test } from "bun:test";
import { MERGE_COMMIT, mergeCases } from "../../merge-cases";
import { wakeHandler } from "./handler";
import { type LiveFix, type MergeHooks, type MergeOutcome, sameOutcome, settles } from "./merges";
import { pairedKey, STORES, testWake } from "./test-db";

const fix: LiveFix = {
  id: "f1",
  repo: "acme/widgets",
  pull: 12,
  head: "a".repeat(40),
  branch: "acme-7-incident-fix-1",
  base: "main",
};
const done = { merged: true, commit: MERGE_COMMIT };

for (const kind of STORES) {
  describe(kind, () => {
    async function ready(owner?: string) {
      const kept = new Map<string, MergeOutcome>();
      const fixes: LiveFix[] = [fix];
      const asked: unknown[] = [];
      const settled = (id: string): boolean => {
        const outcome = kept.get(id);
        return outcome !== undefined && settles(outcome);
      };
      let mine = owner;
      const merges: MergeHooks = {
        list: (who) => {
          asked.push(who);
          mine ??= who.owner;
          return who.owner === mine ? fixes.filter((one) => !settled(one.id)) : [];
        },
        merged: (who, { id, outcome }) => {
          mine ??= who.owner;
          if (who.owner !== mine || !fixes.some((one) => one.id === id)) return false;
          const before = kept.get(id);
          if (before && settles(before)) return sameOutcome(before, outcome);
          kept.set(id, outcome);
          return true;
        },
      };
      const { wake } = await testWake(kind, { merges });
      const key = await pairedKey(wake);
      const handle = wakeHandler(wake);
      const call = async (by: string, path: string, body?: unknown): Promise<[number, unknown]> => {
        const res = await handle(
          new Request(`https://acme.dev/wake/v1/${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { authorization: `Bearer ${by}`, "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        );
        return [res?.status ?? 404, await res?.json()];
      };
      return { wake, key, call, fixes, asked };
    }

    test("each outcome gets the answer the spec has for it", async () => {
      const { key, call, fixes } = await ready();
      let n = 0;
      for (const [outcome, fits] of mergeCases) {
        const id = `case${n++}`;
        fixes.push({ ...fix, id });
        expect([outcome, await call(key, "merged", { id, outcome })]).toEqual([
          outcome,
          [200, { taken: fits }],
        ]);
      }
    });

    test("listed until its outcome is known, and one outcome each", async () => {
      const { wake, key, call, asked } = await ready();
      const second = await pairedKey(wake, "Ada's other Mac");
      expect(await call(key, "merges")).toEqual([200, [fix]]);
      expect(await call(second, "merges")).toEqual([200, [fix]]);
      expect(asked[0]).toEqual(asked[1]);
      const tell = (by: string, outcome: unknown) => call(by, "merged", { id: "f1", outcome });
      expect(await tell(key, done)).toEqual([200, { taken: true }]);
      expect(await tell(second, done)).toEqual([200, { taken: true }]);
      expect(await tell(second, { merged: false, why: "rights" })).toEqual([200, { taken: false }]);
      expect(await call(key, "merges")).toEqual([200, []]);
    });

    test("`rights` settles nothing: the fix stays listed, and another machine's outcome counts", async () => {
      const { wake, key, call } = await ready();
      const second = await pairedKey(wake, "Ada's other Mac");
      const tell = (by: string, outcome: unknown) => call(by, "merged", { id: "f1", outcome });
      const rights = { merged: false, why: "rights" };
      expect(await tell(key, rights)).toEqual([200, { taken: true }]);
      expect(await tell(second, rights)).toEqual([200, { taken: true }]);
      expect(await call(second, "merges")).toEqual([200, [fix]]);
      expect(await tell(second, done)).toEqual([200, { taken: true }]);
      expect(await call(key, "merges")).toEqual([200, []]);
      // One that comes late takes nothing back.
      expect(await tell(key, rights)).toEqual([200, { taken: false }]);
    });

    test("another owner's machine gets nothing, and another key a 401", async () => {
      const { key, call } = await ready("somebody-else");
      expect(await call(key, "merges")).toEqual([200, []]);
      expect(await call(key, "merged", { id: "f1", outcome: done })).toEqual([
        200,
        { taken: false },
      ]);
      const nobody = `ak_${"0".repeat(64)}`;
      expect((await call(nobody, "merges"))[0]).toBe(401);
      expect((await call(nobody, "merged", { id: "f1", outcome: done }))[0]).toBe(401);
      expect((await call(key, "merged", { outcome: done }))[0]).toBe(400);
    });

    test("at most 20 of them, whatever the app lists", async () => {
      const { key, call, fixes } = await ready();
      for (let i = 0; i < 30; i += 1) fixes.push({ ...fix, id: `more${i}` });
      expect((await call(key, "merges"))[1]).toHaveLength(20);
    });

    test("an app that lists none doesn't serve either", async () => {
      const { wake } = await testWake(kind);
      const key = await pairedKey(wake);
      const headers = { authorization: `Bearer ${key}` };
      const at = "https://acme.dev/wake/v1";
      const handle = wakeHandler(wake);
      expect(await handle(new Request(`${at}/merges`, { headers }))).toBeNull();
      const body = JSON.stringify({ id: "f1", outcome: done });
      expect(
        await handle(new Request(`${at}/merged`, { method: "POST", headers, body })),
      ).toBeNull();
    });
  });
}
