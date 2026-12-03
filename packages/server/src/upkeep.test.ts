// Nothing waits for ever, a revoked agent stays revoked, and what is done
// with is deleted: leases on claims, deadlines on asks, the sweep, and
// what revoking and forgetting end. On Postgres and on SQLite.
import { describe, expect, test } from "bun:test";
import { ask, databaseOf, pairedKey, STORES, testWake, watchKey } from "./test-db";

const DAY = 24 * 3_600_000;
const machine = { name: "m", platform: "darwin" };
const owner = { agent: "agent-1", agentName: "Claude", owner: "ada" };

for (const kind of STORES) {
  describe(kind, () => {
    test("a claim whose machine went quiet a day blocks no new ask, and fails with a reason", async () => {
      const { wake, advance } = await testWake(kind);
      const key = await pairedKey(wake);
      const first = await wake.summon(ask());
      await wake.claim(key, first);
      advance(DAY - 1000);
      // Still within its lease: the new ask joins it.
      expect(await wake.summon(ask())).toBe(first);
      advance(2000);
      const second = await wake.summon(ask());
      expect(second).not.toBe(first);
      expect(await wake.pending(key)).toHaveLength(1);
      const [view] = await wake.forOwner({ owner: "ada" });
      expect(view?.id).toBe(second);
      const old = (await wake.forOwner({ owner: "ada" })).find((one) => one.id === first);
      expect(old).toMatchObject({
        state: "failed",
        reason: "No word from the machine in 24 hours.",
      });
    });

    test("the sweep ends quiet claims, unanswered asks and untaken summonses, and tells the host", async () => {
      const finished: string[] = [];
      const { wake, advance } = await testWake(kind, {
        hooks: { finished: (row) => void finished.push(row.reason ?? "") },
      });
      const key = await pairedKey(wake);
      const quiet = await wake.summon(ask());
      const waits = await wake.summon(ask({ subject: "ticket-2" }));
      await wake.claim(key, quiet);
      await wake.claim(key, waits);
      await wake.waiting(key, waits, true);
      await wake.summon(ask({ subject: "ticket-3", askedBy: "bo" }));
      await wake.summon(ask({ subject: "ticket-4" }));
      advance(2 * DAY);
      expect((await wake.sweep()).done).toBe(true);
      const states = async () =>
        Object.fromEntries(
          (await wake.forOwner({ owner: "ada", limit: 50 })).map((one) => [one.subject, one.state]),
        );
      expect(await states()).toEqual({
        "ticket-1": "failed",
        "ticket-2": "claimed",
        "ticket-3": "asking",
        "ticket-4": "open",
      });
      advance(6 * DAY);
      const { changed } = await wake.sweep();
      expect(changed).toBeGreaterThanOrEqual(3);
      expect(finished).toEqual([
        "No word from the machine in 24 hours.",
        "No word from the machine in 7 days.",
      ]);
      // Dropped ones leave a person's runs list; the audit has them all.
      const audit = await wake.forScope({ scope: "w1" });
      expect(Object.fromEntries(audit.map((one) => [one.subject, one.reason]))).toMatchObject({
        "ticket-3": "Nobody answered in 7 days.",
        "ticket-4": "No machine took it in 7 days.",
      });
      // Nothing left to do: a second sweep changes nothing.
      expect(await wake.sweep()).toEqual({ changed: 0, done: true });
    });

    test("the sweep deletes old codes, windows, forgotten places and long-ended summonses", async () => {
      const db = await databaseOf(kind);
      const { wake, advance } = await testWake(kind, {}, db.store);
      const gone = await pairedKey(wake, "gone");
      const [place] = await wake.places("agent-1");
      await wake.forget(gone);
      await wake.issueCode(owner);
      await wake.pair({ code: "ZZZZ-ZZZZ", machine }).catch(() => undefined);
      const id = await wake.summon(ask());
      await wake.settle({ subject: "ticket-1", state: "dropped", reason: "Closed." });
      const window = Math.floor(1_800_000_000_000 / 60_000) * 60_000;
      // An address's window, as a try from a trusted address leaves.
      await db.store.limitHit("pair:ip:an-address:m", window);
      advance(91 * DAY);
      let done = false;
      while (!done) ({ done } = await wake.sweep());
      expect(await db.store.limitCount("pair:ip:an-address:m", window)).toBe(0);
      expect(await db.store.summonsById(id)).toBeNull();
      expect(await db.store.placesByIds([place?.id ?? ""])).toEqual([]);
      expect(await wake.forSubject("ticket-1")).toEqual([]);
    });

    test("forgetting a place fails what it was running", async () => {
      const { wake } = await testWake(kind);
      const key = await pairedKey(wake);
      const other = await pairedKey(wake, "laptop");
      const one = await wake.summon(ask());
      const two = await wake.summon(ask({ subject: "ticket-2" }));
      await wake.claim(key, one);
      await wake.claim(other, two);
      expect(await wake.forget(key)).toBe(true);
      const [place] = (await wake.places("agent-1")).filter((p) => p.machine === "laptop");
      expect(await wake.forgetPlace({ agent: "agent-1", place: place?.id ?? "" })).toBe(true);
      for (const subject of ["ticket-1", "ticket-2"]) {
        expect((await wake.forSubject(subject))[0]).toMatchObject({
          state: "failed",
          reason: "The machine was forgotten.",
        });
      }
    });

    test("a revoked agent stays revoked: a later code is 403, its runs fail, its devices close", async () => {
      const { wake } = await testWake(kind);
      const key = await pairedKey(wake);
      const device = await watchKey(wake);
      const id = await wake.summon(ask());
      await wake.claim(key, id);
      await wake.revokeAgent("agent-1");
      await wake.revokeAgent("agent-1");
      const { code } = await wake.issueCode(owner);
      await expect(wake.pair({ code, machine })).rejects.toThrow("AGENT_UNAVAILABLE");
      // The code is spent all the same.
      await expect(wake.pair({ code, machine })).rejects.toThrow("CODE_INVALID");
      const watch = await wake.issueWatchCode(owner);
      await expect(
        wake.watch({ code: watch.code, device: { name: "d", platform: "ios" } }),
      ).rejects.toThrow("AGENT_UNAVAILABLE");
      await expect(wake.watchCalls.watching(device)).rejects.toThrow("UNPAIRED");
      expect((await wake.forSubject("ticket-1"))[0]).toMatchObject({
        state: "failed",
        reason: "The agent was revoked.",
      });
    });

    test("a subject's live summons shows, however many ended ones share its millisecond", async () => {
      const { wake } = await testWake(kind);
      for (let i = 0; i < 3; i++) {
        await wake.summon(ask());
        await wake.settle({ subject: "ticket-1", state: "dropped", reason: "Closed." });
      }
      const live = await wake.summon(ask());
      expect((await wake.forSubject("ticket-1"))[0]).toMatchObject({ id: live, state: "open" });
    });

    test("a subject with more than 500 ended summonses still finds and settles its live one", async () => {
      const db = await databaseOf(kind);
      const { wake } = await testWake(kind, {}, db.store);
      const row = { ...ask(), owner: "ada", at: 1, updatedAt: 1, state: "done" as const };
      for (let i = 0; i < 501; i++) await db.store.insertSummons({ ...row, id: `old-${i}` });
      const live = await wake.summon(ask());
      expect(await wake.summon(ask())).toBe(live);
      expect((await wake.forSubject("ticket-1"))[0]?.id).toBe(live);
      expect(await wake.settle({ subject: "ticket-1", state: "dropped", reason: "x" })).toBe(1);
    });
  });
}
