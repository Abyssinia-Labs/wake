// Tables made before devices that watch, with rows in them, brought up to
// these: `WAKE_TABLES_SQL` run again on Postgres, `WAKE_SQLITE_DEVICES_UPGRADE`
// once on SQLite. The store writes every column, so it fails until then.
// (SQLite reads a missing column as its own name, a string: worse than
// failing, and why the upgrade comes before the new release.)
import { describe, expect, test } from "bun:test";
import { WAKE_TABLES_SQL } from "./drizzle";
import {
  WAKE_SQLITE_0_6_UPGRADE,
  WAKE_SQLITE_0_7_UPGRADE,
  WAKE_SQLITE_DEVICES_UPGRADE,
} from "./sqlite";
import {
  announce,
  ask,
  databaseOf,
  pairedKey,
  STORES,
  type StoreKind,
  testWake,
  watchKey,
} from "./test-db";

/** What takes these tables back to wake-server 0.6's: SQLite drops no column an index names. */
const BACK_TO_0_6 = [
  "DROP INDEX wake_summonses_agent_kind_idx",
  "DROP INDEX wake_summonses_kind_idx",
  "ALTER TABLE wake_summonses DROP COLUMN incident",
  "ALTER TABLE wake_places DROP COLUMN incidents_at",
];

/** What takes these tables back to wake-server 0.4's. */
const BACK = [
  ...BACK_TO_0_6,
  "ALTER TABLE wake_places DROP COLUMN last_claim_at",
  "ALTER TABLE wake_summonses DROP COLUMN asker_name",
  // 0.6 indexes it; SQLite drops no column an index names.
  "DROP INDEX IF EXISTS wake_summonses_state_waiting_idx",
  "ALTER TABLE wake_summonses DROP COLUMN waiting",
  "DROP INDEX wake_summonses_agent_at_idx",
  "DROP TABLE wake_watch_codes",
  "DROP TABLE wake_devices",
];
const UPGRADE: Record<StoreKind, readonly string[]> = {
  postgres: [WAKE_TABLES_SQL],
  sqlite: WAKE_SQLITE_DEVICES_UPGRADE,
};

/** What takes these tables back to wake-server 0.5's: 0.6 adds two tables and indexes only. */
const BACK_TO_0_5 = [
  "DROP TABLE wake_limits",
  "DROP TABLE wake_revoked",
  ...[
    "wake_places_agent_live_idx",
    "wake_places_forgotten_idx",
    "wake_codes_expires_idx",
    "wake_watch_codes_expires_idx",
    "wake_devices_agent_live_idx",
    "wake_devices_forgotten_idx",
    "wake_summonses_subject_state_idx",
    "wake_summonses_state_updated_idx",
    "wake_summonses_state_waiting_idx",
    "wake_summonses_place_state_idx",
  ].map((index) => `DROP INDEX ${index}`),
];
const UPGRADE_0_6: Record<StoreKind, readonly string[]> = {
  postgres: [WAKE_TABLES_SQL],
  sqlite: WAKE_SQLITE_0_6_UPGRADE,
};

const UPGRADE_0_7: Record<StoreKind, readonly string[]> = {
  postgres: [WAKE_TABLES_SQL],
  sqlite: WAKE_SQLITE_0_7_UPGRADE,
};

for (const kind of STORES) {
  describe(kind, () => {
    test("0.6's tables, rows and all, take incidents after the upgrade", async () => {
      const db = await databaseOf(kind);
      const { wake } = await testWake(kind, {}, db.store);
      const place = await pairedKey(wake);
      await wake.summon(ask());
      for (const sql of BACK_TO_0_6) await db.run(sql);
      await expect(wake.summon(ask({ subject: "ticket-2" }))).rejects.toThrow();
      for (const sql of UPGRADE_0_7[kind]) await db.run(sql);
      await announce(wake, place);
      const commit = "a".repeat(40);
      await wake.summon(ask({ subject: "ticket-2", kind: "incident", commit }));
      const listed = await wake.pending(place, { incidents: true });
      expect(listed.map((one) => one.commit)).toEqual([commit, undefined]);
      expect(listed[1]).not.toHaveProperty("commit");
    });

    test("tables of an earlier release, rows and all, take devices after the upgrade", async () => {
      const db = await databaseOf(kind);
      const { wake } = await testWake(kind, {}, db.store);
      const place = await pairedKey(wake);
      const id = await wake.summon(ask());
      for (const sql of BACK) await db.run(sql);
      await expect(wake.summon(ask({ subject: "ticket-2" }))).rejects.toThrow();
      for (const sql of UPGRADE[kind]) await db.run(sql);
      expect(await wake.pending(place)).toHaveLength(1);
      const device = await watchKey(wake);
      await wake.claim(place, id);
      expect((await wake.watchCalls.runs(device))[0]).toMatchObject({
        id,
        state: "claimed",
        place: { name: "Ada's Mac" },
      });
      expect((await wake.watchCalls.places(device))[0]?.lastClaimAt).toEqual(expect.any(Number));
      // Postgres's is safe to run again; SQLite's is run once.
      if (kind === "postgres") await db.run(WAKE_TABLES_SQL);
    });

    test("0.5's tables, rows and all, take limits, revoking and the sweep after the upgrade", async () => {
      const db = await databaseOf(kind);
      const { wake, advance } = await testWake(kind, {}, db.store);
      const place = await pairedKey(wake);
      const id = await wake.summon(ask());
      await wake.claim(place, id);
      for (const sql of BACK_TO_0_5) await db.run(sql);
      await expect(pairedKey(wake, "laptop")).rejects.toThrow();
      for (const sql of UPGRADE_0_6[kind]) await db.run(sql);
      // Safe to run twice on either.
      for (const sql of UPGRADE_0_6[kind]) await db.run(sql);
      await pairedKey(wake, "laptop");
      advance(2 * 24 * 3_600_000);
      // A claim made before the upgrade has no lease of its own: the sweep reads its updated_at.
      expect((await wake.sweep()).changed).toBeGreaterThanOrEqual(1);
      expect((await wake.forSubject("ticket-1"))[0]?.state).toBe("failed");
      await wake.revokeAgent("agent-1");
      await expect(wake.pending(place)).rejects.toThrow("UNPAIRED");
    });
  });
}
