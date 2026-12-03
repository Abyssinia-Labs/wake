// What reads cost: lists leave the prompt out, an agent's newest places
// aren't crowded out by old ones, and a busy place isn't written each call.
// On Postgres and on SQLite.
import { describe, expect, test } from "bun:test";
import { ask, databaseOf, pairedKey, STORES, testWake, watchKey } from "./test-db";

for (const kind of STORES) {
  describe(kind, () => {
    test("no list carries the prompt; only the claim that wins it does", async () => {
      const db = await databaseOf(kind);
      const { wake } = await testWake(kind, {}, db.store);
      const key = await pairedKey(wake);
      const id = await wake.summon(ask());
      for (const rows of [
        await db.store.summonsesOf("agent-1", "open", 50),
        await db.store.latestOf("agent-1", 100),
        await db.store.summonsesOwnedBy("ada", 500),
        await db.store.liveAbout("ticket-1"),
        await db.store.summonsesAbout("ticket-1"),
      ]) {
        expect(rows).toHaveLength(1);
        expect(rows[0]?.prompt).toBeUndefined();
      }
      expect((await db.store.summonsById(id))?.prompt).toBeUndefined();
      expect(await wake.claim(key, id)).toEqual({ claimed: true, run: { prompt: ask().prompt } });
    });

    test("an agent's newest places and devices show, however many it had before", async () => {
      const { wake, advance } = await testWake(kind, { limits: false });
      const keys = [];
      for (let i = 0; i < 101; i++) {
        keys.push(await pairedKey(wake, `mac-${i}`));
        advance(1000);
      }
      const places = await wake.places("agent-1");
      expect(places).toHaveLength(100);
      expect(places[0]?.machine).toBe("mac-100");
      for (const key of keys.slice(1, 100)) await wake.forget(key);
      expect((await wake.places("agent-1")).map((one) => one.machine)).toEqual([
        "mac-100",
        "mac-0",
      ]);
      const device = await watchKey(wake);
      expect((await wake.watchCalls.places(device)).map((one) => one.name)).toEqual([
        "mac-100",
        "mac-0",
      ]);
    });

    test("a place's last sight is written at most every five minutes", async () => {
      const db = await databaseOf(kind);
      const { wake, advance } = await testWake(kind, {}, db.store);
      const key = await pairedKey(wake);
      const id = await wake.summon(ask());
      await wake.claim(key, id);
      const seen = async () => (await wake.places("agent-1"))[0]?.lastSeenAt;
      const first = await seen();
      expect(first).toEqual(expect.any(Number));
      advance(60_000);
      await wake.started(key, id, { name: "amber-heron", tool: "claude" });
      await wake.waiting(key, id, true);
      expect(await seen()).toBe(first);
      advance(5 * 60_000);
      await wake.waiting(key, id, false);
      expect(await seen()).toBe((first ?? 0) + 6 * 60_000);
    });

    test("what ran shows past 600 newer dropped ones and another scope's", async () => {
      const { wake, advance } = await testWake(kind);
      await wake.summon(ask({ subject: "ran", scope: "w1" }));
      await wake.settle({ subject: "ran", state: "done", reason: "Done." });
      for (let i = 0; i < 300; i++) {
        advance(1);
        await wake.summon(ask({ subject: `d-${i}` }));
        await wake.settle({ subject: `d-${i}`, state: "dropped", reason: "No." });
        await wake.summon(ask({ subject: `o-${i}`, scope: "w2" }));
      }
      const mine = await wake.forOwner({ owner: "ada", scope: "w1" });
      expect(mine.map((one) => [one.subject, one.state])).toEqual([["ran", "done"]]);
    });
  });
}
