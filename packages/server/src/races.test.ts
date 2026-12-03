// A sweep that reads a quiet claim must not fail it if the run spoke up in
// between (review of 49185b5, #6); and a Web Push endpoint kept before the
// push-host rule gets no alerts (#9). On Postgres and on SQLite.
import { describe, expect, test } from "bun:test";
import type { WakeStore } from "./store";
import { ask, databaseOf, pairedKey, STORES, testWake } from "./test-db";

const DAY = 24 * 3_600_000;

for (const kind of STORES) {
  describe(kind, () => {
    test("a run that reports while the sweep reads it keeps its claim", async () => {
      const { store } = await databaseOf(kind);
      let between: (() => Promise<void>) | null = null;
      // The store as the sweep sees it: the run's word lands after the read.
      const racy: WakeStore = {
        ...store,
        async staleSummonses(...args) {
          const rows = await store.staleSummonses(...args);
          const act = between;
          between = null;
          if (act) await act();
          return rows;
        },
      };
      const { wake, advance } = await testWake(kind, {}, racy);
      const key = await pairedKey(wake);
      const id = await wake.summon(ask());
      await wake.claim(key, id);
      advance(DAY + 1000);
      between = () => wake.started(key, id, { name: "amber-heron", tool: "claude" });
      await wake.sweep();
      const [view] = await wake.forSubject("ticket-1");
      expect(view).toMatchObject({ id, state: "claimed" });
      expect(view?.run?.name).toBe("amber-heron");
    });

    test("an ask that comes while a quiet claim speaks up joins it", async () => {
      const { store } = await databaseOf(kind);
      let between: (() => Promise<void>) | null = null;
      const racy: WakeStore = {
        ...store,
        async liveAbout(...args) {
          const rows = await store.liveAbout(...args);
          const act = between;
          between = null;
          if (act) await act();
          return rows;
        },
      };
      const { wake, advance } = await testWake(kind, {}, racy);
      const key = await pairedKey(wake);
      const id = await wake.summon(ask());
      await wake.claim(key, id);
      advance(DAY + 1000);
      between = () => wake.started(key, id, { name: "amber-heron", tool: "claude" });
      expect(await wake.summon(ask())).toBe(id);
    });

    test("a Web Push endpoint kept before the push-host rule gets no alerts", async () => {
      const { store } = await databaseOf(kind);
      const { wake } = await testWake(kind, {}, store);
      const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };
      for (const endpoint of ["https://internal.example/hook", "https://fcm.googleapis.com/x"]) {
        await store.insertDevice({
          id: crypto.randomUUID(),
          agent: "agent-1",
          agentName: "Claude",
          owner: "ada",
          name: "Browser",
          platform: "web",
          keyHash: endpoint,
          madeAt: 1,
          push: { kinds: ["ask"], webPush: { endpoint, keys } },
        });
      }
      const targets = await wake.alertTargets({ agent: "agent-1", kind: "ask" });
      expect(targets.map((one) => one.webPush?.endpoint)).toEqual(["https://fcm.googleapis.com/x"]);
    });
  });
}
