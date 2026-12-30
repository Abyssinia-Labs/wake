// The server half's storage on SQLite through Drizzle: Cloudflare D1,
// bun:sqlite, better-sqlite3, libSQL. Each change of state is one
// conditional UPDATE with RETURNING, so two places claiming at once can't
// both win, as on Postgres (WAK-9); SQLite runs one writer at a time, and
// the WHERE settles which. Reads of summonses leave the prompt out
// (`listed`): only a claim reads it (`promptOf`).
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  type SQL,
} from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { INCIDENT_KINDS } from "../incidents";
import { present } from "../rows";
import type { CodeRow, PlaceRow, State, SummonsPatch, SummonsRow, WakeStore } from "../store";
import { sqliteDeviceStore } from "./device-store";
import { wakeCodes, wakePlaces, wakeSummonses } from "./schema";
import { sqliteUpkeepStore } from "./upkeep-store";

const LIVE: State[] = ["asking", "open", "claimed"];
const { prompt: _prompt, ...listed } = getTableColumns(wakeSummonses);

/** D1, libSQL and other async drivers; a sync one (bun:sqlite) goes through `drizzle-orm/sqlite-proxy`. */
export function sqliteStore<R, S extends Record<string, unknown>>(
  db: BaseSQLiteDatabase<"async", R, S>,
): WakeStore {
  const place = (row: typeof wakePlaces.$inferSelect): PlaceRow => present(row);
  const code = (row: typeof wakeCodes.$inferSelect): CodeRow => present(row);
  const summons = (row: Omit<typeof wakeSummonses.$inferSelect, "prompt">): SummonsRow =>
    present(row);
  const summonses = () => db.select(listed).from(wakeSummonses);

  return {
    ...sqliteDeviceStore(db),
    ...sqliteUpkeepStore(db),
    async insertCode(row) {
      await db.insert(wakeCodes).values(row);
    },
    async useCode(codeHash, now) {
      const [used] = await db
        .update(wakeCodes)
        .set({ usedAt: now })
        .where(
          and(
            eq(wakeCodes.codeHash, codeHash),
            isNull(wakeCodes.usedAt),
            gte(wakeCodes.expiresAt, now),
          ),
        )
        .returning();
      return used ? code(used) : null;
    },
    async insertPlace(row) {
      await db.insert(wakePlaces).values(row);
    },
    async placeByKeyHash(keyHash) {
      const [row] = await db.select().from(wakePlaces).where(eq(wakePlaces.keyHash, keyHash));
      return row ? place(row) : null;
    },
    async placesByIds(ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select()
        .from(wakePlaces)
        .where(inArray(wakePlaces.id, [...ids]));
      return rows.map(place);
    },
    async placesOf(agent) {
      const rows = await db
        .select()
        .from(wakePlaces)
        .where(and(eq(wakePlaces.agent, agent), isNull(wakePlaces.forgottenAt)))
        .orderBy(desc(wakePlaces.pairedAt))
        .limit(100);
      return rows.map(place);
    },
    async patchPlace(id, patch) {
      await db.update(wakePlaces).set(patch).where(eq(wakePlaces.id, id));
    },
    async insertSummons(row) {
      await db.insert(wakeSummonses).values({ ...row, prompt: row.prompt ?? "" });
    },
    async summonsById(id) {
      const [row] = await summonses().where(eq(wakeSummonses.id, id));
      return row ? summons(row) : null;
    },
    async promptOf(id) {
      const [row] = await db
        .select({ prompt: wakeSummonses.prompt })
        .from(wakeSummonses)
        .where(eq(wakeSummonses.id, id));
      return row?.prompt ?? null;
    },
    async liveAbout(subject, agent) {
      const rows = await summonses()
        .where(
          and(
            eq(wakeSummonses.subject, subject),
            inArray(wakeSummonses.state, LIVE),
            agent === undefined ? undefined : eq(wakeSummonses.agent, agent),
          ),
        )
        .orderBy(asc(wakeSummonses.at))
        .limit(100);
      return rows.map(summons);
    },
    async summonsesAbout(subject) {
      const rows = await summonses()
        .where(eq(wakeSummonses.subject, subject))
        .orderBy(desc(wakeSummonses.updatedAt))
        .limit(200);
      return rows.map(summons);
    },
    async summonsesOf(agent, state, limit, incidents) {
      const only =
        incidents === undefined
          ? undefined
          : incidents
            ? inArray(wakeSummonses.kind, [...INCIDENT_KINDS])
            : notInArray(wakeSummonses.kind, [...INCIDENT_KINDS]);
      const rows = await summonses()
        .where(and(eq(wakeSummonses.agent, agent), eq(wakeSummonses.state, state), only))
        .orderBy(asc(wakeSummonses.at))
        .limit(limit);
      return rows.map(summons);
    },
    async staleIncidents(before, limit) {
      const rows = await summonses()
        .where(
          and(
            eq(wakeSummonses.state, "open"),
            inArray(wakeSummonses.kind, [...INCIDENT_KINDS]),
            lt(wakeSummonses.updatedAt, before),
          ),
        )
        .orderBy(asc(wakeSummonses.updatedAt))
        .limit(limit);
      return rows.map(summons);
    },
    async claimedBy(placeId, limit) {
      const rows = await summonses()
        .where(and(eq(wakeSummonses.place, placeId), eq(wakeSummonses.state, "claimed")))
        .limit(limit);
      return rows.map(summons);
    },
    async staleSummonses(state, before, limit, waiting) {
      // Each `waiting` its own range of (state, waiting, updated_at), so a
      // run waiting a week on its owner is never read for the day's lease.
      // Not waiting is null (a claim made before `waiting`) or false.
      const range = (waits: SQL | undefined) =>
        summonses()
          .where(and(eq(wakeSummonses.state, state), waits, lt(wakeSummonses.updatedAt, before)))
          .orderBy(asc(wakeSummonses.updatedAt))
          .limit(limit);
      if (waiting === undefined) return (await range(undefined)).map(summons);
      if (waiting) return (await range(eq(wakeSummonses.waiting, true))).map(summons);
      const rows = [
        ...(await range(isNull(wakeSummonses.waiting))),
        ...(await range(eq(wakeSummonses.waiting, false))),
      ];
      return rows
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, limit)
        .map(summons);
    },
    async latestOf(agent, limit) {
      const rows = await summonses()
        .where(eq(wakeSummonses.agent, agent))
        .orderBy(desc(wakeSummonses.at))
        .limit(limit);
      return rows.map(summons);
    },
    async summonsesOwnedBy(owner, limit, scope) {
      // Dropped ones and other scopes are left out here, in the database,
      // so no number of them crowds out what ran.
      const rows = await summonses()
        .where(
          and(
            eq(wakeSummonses.owner, owner),
            ne(wakeSummonses.state, "dropped"),
            scope === undefined ? undefined : eq(wakeSummonses.scope, scope),
          ),
        )
        .orderBy(desc(wakeSummonses.updatedAt))
        .limit(limit);
      return rows.map(summons);
    },
    async summonsesInScope(scope, limit) {
      const rows = await summonses()
        .where(eq(wakeSummonses.scope, scope))
        .orderBy(desc(wakeSummonses.updatedAt))
        .limit(limit);
      return rows.map(summons);
    },
    async moveSummons(
      id,
      from: readonly State[],
      patch: SummonsPatch,
      placeId?: string,
      updatedAt?: number,
    ) {
      const [row] = await db
        .update(wakeSummonses)
        .set(patch)
        .where(
          and(
            eq(wakeSummonses.id, id),
            inArray(wakeSummonses.state, [...from]),
            placeId === undefined ? undefined : eq(wakeSummonses.place, placeId),
            updatedAt === undefined ? undefined : eq(wakeSummonses.updatedAt, updatedAt),
          ),
        )
        .returning(listed);
      return row ? summons(row) : null;
    },
  };
}
