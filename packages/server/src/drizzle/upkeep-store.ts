// What keeps the Postgres tables honest and small: revoked agents, the
// cap on live codes, rate-limit windows, and the sweeps that delete what
// is done with (each by its own index, oldest first, a batch at a time),
// beside deleting a tenant.
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { State, WakeStore } from "../store";
import {
  wakeCodes,
  wakeDevices,
  wakeLimits,
  wakePlaces,
  wakeRevoked,
  wakeSummonses,
  wakeWatchCodes,
} from "./schema";

type UpkeepStore = Pick<
  WakeStore,
  | "spendOldCodes"
  | "retireAgent"
  | "revoke"
  | "isRevoked"
  | "limitCount"
  | "limitHit"
  | "sweepDelete"
  | "deleteScope"
>;

const ENDED: State[] = ["done", "failed", "dropped"];

export function drizzleUpkeepStore<H extends PgQueryResultHKT, S extends Record<string, unknown>>(
  db: PgDatabase<H, S>,
): UpkeepStore {
  return {
    async spendOldCodes(kind, agent, newest, keep, now) {
      const table = kind === "pair" ? wakeCodes : wakeWatchCodes;
      const older = db
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.agent, agent),
            isNull(table.usedAt),
            gte(table.expiresAt, now),
            ne(table.id, newest),
          ),
        )
        .orderBy(desc(table.expiresAt))
        .limit(100)
        .offset(keep);
      await db.update(table).set({ usedAt: now }).where(inArray(table.id, older));
    },
    async retireAgent(agent, now) {
      for (const table of [wakePlaces, wakeDevices] as const) {
        await db
          .update(table)
          .set({ forgottenAt: now })
          .where(and(eq(table.agent, agent), isNull(table.forgottenAt)));
      }
      for (const table of [wakeCodes, wakeWatchCodes] as const) {
        await db
          .update(table)
          .set({ usedAt: now })
          .where(and(eq(table.agent, agent), isNull(table.usedAt)));
      }
    },
    async revoke(agent, now) {
      await db.insert(wakeRevoked).values({ agent, at: now }).onConflictDoNothing();
    },
    async isRevoked(agent) {
      const [row] = await db
        .select({ agent: wakeRevoked.agent })
        .from(wakeRevoked)
        .where(eq(wakeRevoked.agent, agent));
      return row !== undefined;
    },
    async limitCount(bucket, windowStart) {
      const [row] = await db
        .select({ count: wakeLimits.count })
        .from(wakeLimits)
        .where(and(eq(wakeLimits.bucket, bucket), eq(wakeLimits.windowStart, windowStart)));
      return row?.count ?? 0;
    },
    async limitHit(bucket, windowStart, by = 1) {
      const [row] = await db
        .insert(wakeLimits)
        .values({ bucket, windowStart, count: by })
        .onConflictDoUpdate({
          target: [wakeLimits.bucket, wakeLimits.windowStart],
          set: { count: sql`${wakeLimits.count} + ${by}` },
        })
        .returning({ count: wakeLimits.count });
      return row?.count ?? by;
    },
    async sweepDelete(target, before, limit) {
      if (target === "limits") {
        const old = db
          .select({ bucket: wakeLimits.bucket, windowStart: wakeLimits.windowStart })
          .from(wakeLimits)
          .where(lt(wakeLimits.windowStart, before))
          .orderBy(asc(wakeLimits.windowStart))
          .limit(limit);
        const rows = await db
          .delete(wakeLimits)
          .where(sql`(${wakeLimits.bucket}, ${wakeLimits.windowStart}) IN (${old})`)
          .returning({ bucket: wakeLimits.bucket });
        return rows.length;
      }
      if (target === "codes" || target === "watchCodes") {
        const table = target === "codes" ? wakeCodes : wakeWatchCodes;
        const ids = db
          .select({ id: table.id })
          .from(table)
          .where(lt(table.expiresAt, before))
          .orderBy(asc(table.expiresAt))
          .limit(limit);
        return (await db.delete(table).where(inArray(table.id, ids)).returning({ id: table.id }))
          .length;
      }
      if (target === "places" || target === "devices") {
        const table = target === "places" ? wakePlaces : wakeDevices;
        const ids = db
          .select({ id: table.id })
          .from(table)
          .where(lt(table.forgottenAt, before))
          .orderBy(asc(table.forgottenAt))
          .limit(limit);
        return (await db.delete(table).where(inArray(table.id, ids)).returning({ id: table.id }))
          .length;
      }
      const ids = db
        .select({ id: wakeSummonses.id })
        .from(wakeSummonses)
        .where(and(inArray(wakeSummonses.state, ENDED), lt(wakeSummonses.updatedAt, before)))
        .orderBy(asc(wakeSummonses.updatedAt))
        .limit(limit);
      return (
        await db
          .delete(wakeSummonses)
          .where(inArray(wakeSummonses.id, ids))
          .returning({ id: wakeSummonses.id })
      ).length;
    },
    async deleteScope(scope, limit) {
      let deleted = 0;
      const tables = [wakeSummonses, wakeCodes, wakePlaces, wakeWatchCodes, wakeDevices] as const;
      for (const table of tables) {
        if (deleted >= limit) break;
        const ids = db
          .select({ id: table.id })
          .from(table)
          .where(eq(table.scope, scope))
          .limit(limit - deleted);
        const gone = await db
          .delete(table)
          .where(inArray(table.id, ids))
          .returning({ id: table.id });
        deleted += gone.length;
      }
      return deleted;
    },
  };
}
