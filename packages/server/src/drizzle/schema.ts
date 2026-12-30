// The server half's tables for Postgres, as Drizzle tables: add them to
// your schema (`export * from "@abyssinia-labs/wake-server/drizzle"`'s
// tables) and let drizzle-kit migrate them, or run `WAKE_TABLES_SQL`.
// Times are milliseconds, as in the spec.
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import type { IncidentInfo } from "../incidents";
import type {
  ActivityToken,
  Platform,
  PushRegistration,
  RunInfo,
  State,
  Target,
  Tool,
} from "../store";

const ms = (name: string) => bigint(name, { mode: "number" });

export const wakePlaces = pgTable(
  "wake_places",
  {
    id: text("id").primaryKey(),
    agent: text("agent").notNull(),
    owner: text("owner").notNull(),
    scope: text("scope"),
    tool: text("tool").$type<Tool>(),
    machine: text("machine").notNull(),
    platform: text("platform").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    pairedAt: ms("paired_at").notNull(),
    lastSeenAt: ms("last_seen_at"),
    lastClaimAt: ms("last_claim_at"),
    incidentsAt: ms("incidents_at"),
    forgottenAt: ms("forgotten_at"),
  },
  (t) => [
    index("wake_places_agent_idx").on(t.agent),
    index("wake_places_scope_idx").on(t.scope),
    index("wake_places_agent_live_idx").on(t.agent, t.forgottenAt, t.pairedAt),
    index("wake_places_forgotten_idx").on(t.forgottenAt),
  ],
);

const code = {
  id: text("id").primaryKey(),
  agent: text("agent").notNull(),
  agentName: text("agent_name").notNull(),
  owner: text("owner").notNull(),
  scope: text("scope"),
  tool: text("tool").$type<Tool>(),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: ms("expires_at").notNull(),
  usedAt: ms("used_at"),
};

export const wakeCodes = pgTable("wake_codes", code, (t) => [
  index("wake_codes_agent_idx").on(t.agent),
  index("wake_codes_scope_idx").on(t.scope),
  index("wake_codes_expires_idx").on(t.expiresAt),
]);

/** Watch codes, apart from pair codes so neither opens the other's door. */
export const wakeWatchCodes = pgTable("wake_watch_codes", code, (t) => [
  index("wake_watch_codes_agent_idx").on(t.agent),
  index("wake_watch_codes_scope_idx").on(t.scope),
  index("wake_watch_codes_expires_idx").on(t.expiresAt),
]);

export const wakeDevices = pgTable(
  "wake_devices",
  {
    id: text("id").primaryKey(),
    agent: text("agent").notNull(),
    agentName: text("agent_name").notNull(),
    owner: text("owner").notNull(),
    scope: text("scope"),
    tool: text("tool").$type<Tool>(),
    name: text("name").notNull(),
    platform: text("platform").$type<Platform>().notNull(),
    keyHash: text("key_hash").notNull().unique(),
    madeAt: ms("made_at").notNull(),
    lastSeenAt: ms("last_seen_at"),
    forgottenAt: ms("forgotten_at"),
    push: jsonb("push").$type<PushRegistration>(),
    activities: jsonb("activities").$type<ActivityToken[]>(),
  },
  (t) => [
    index("wake_devices_agent_idx").on(t.agent, t.madeAt),
    index("wake_devices_scope_idx").on(t.scope),
    index("wake_devices_agent_live_idx").on(t.agent, t.forgottenAt, t.madeAt),
    index("wake_devices_forgotten_idx").on(t.forgottenAt),
  ],
);

export const wakeSummonses = pgTable(
  "wake_summonses",
  {
    id: text("id").primaryKey(),
    agent: text("agent").notNull(),
    owner: text("owner").notNull(),
    askedBy: text("asked_by").notNull(),
    askerName: text("asker_name"),
    scope: text("scope"),
    subject: text("subject").notNull(),
    kind: text("kind").notNull(),
    target: jsonb("target").$type<Target>().notNull(),
    repo: text("repo"),
    branch: text("branch"),
    incident: jsonb("incident").$type<IncidentInfo>(),
    prompt: text("prompt").notNull(),
    state: text("state").$type<State>().notNull(),
    at: ms("at").notNull(),
    updatedAt: ms("updated_at").notNull(),
    openedAt: ms("opened_at"),
    reason: text("reason"),
    place: text("place"),
    claimedAt: ms("claimed_at"),
    finishedAt: ms("finished_at"),
    run: jsonb("run").$type<RunInfo>(),
    waiting: boolean("waiting"),
  },
  (t) => [
    index("wake_summonses_subject_idx").on(t.subject, t.agent),
    index("wake_summonses_agent_state_idx").on(t.agent, t.state, t.at),
    index("wake_summonses_agent_at_idx").on(t.agent, t.at),
    index("wake_summonses_owner_idx").on(t.owner, t.updatedAt),
    index("wake_summonses_scope_idx").on(t.scope),
    index("wake_summonses_subject_state_idx").on(t.subject, t.state),
    index("wake_summonses_state_updated_idx").on(t.state, t.updatedAt),
    index("wake_summonses_state_waiting_idx").on(t.state, t.waiting, t.updatedAt),
    index("wake_summonses_place_state_idx").on(t.place, t.state),
    index("wake_summonses_agent_kind_idx").on(t.agent, t.state, t.kind, t.at),
    index("wake_summonses_kind_idx").on(t.state, t.kind, t.updatedAt),
  ],
);

/** A rate limit's fixed window: how many tries a bucket (a route, an address) had in it. */
export const wakeLimits = pgTable(
  "wake_limits",
  {
    bucket: text("bucket").notNull(),
    windowStart: ms("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.bucket, t.windowStart] }),
    index("wake_limits_window_idx").on(t.windowStart),
  ],
);

/** Agents the host revoked: none of their codes pairs again, and none of their keys opens. */
export const wakeRevoked = pgTable("wake_revoked", {
  agent: text("agent").primaryKey(),
  at: ms("at").notNull(),
});

/**
 * The same tables as SQL, for an app that doesn't migrate with drizzle-kit.
 * Safe to run twice, and run again it brings tables made by an earlier
 * release up to these.
 */
export const WAKE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS wake_places (
  id text PRIMARY KEY, agent text NOT NULL, owner text NOT NULL, scope text, tool text,
  machine text NOT NULL, platform text NOT NULL, key_hash text NOT NULL UNIQUE,
  paired_at bigint NOT NULL, last_seen_at bigint, last_claim_at bigint, incidents_at bigint,
  forgotten_at bigint
);
CREATE INDEX IF NOT EXISTS wake_places_agent_idx ON wake_places (agent);
CREATE INDEX IF NOT EXISTS wake_places_scope_idx ON wake_places (scope);
CREATE TABLE IF NOT EXISTS wake_codes (
  id text PRIMARY KEY, agent text NOT NULL, agent_name text NOT NULL, owner text NOT NULL,
  scope text, tool text, code_hash text NOT NULL UNIQUE, expires_at bigint NOT NULL, used_at bigint
);
CREATE INDEX IF NOT EXISTS wake_codes_agent_idx ON wake_codes (agent);
CREATE INDEX IF NOT EXISTS wake_codes_scope_idx ON wake_codes (scope);
CREATE TABLE IF NOT EXISTS wake_summonses (
  id text PRIMARY KEY, agent text NOT NULL, owner text NOT NULL, asked_by text NOT NULL,
  asker_name text, scope text, subject text NOT NULL, kind text NOT NULL, target jsonb NOT NULL,
  repo text, branch text, incident jsonb, prompt text NOT NULL, state text NOT NULL, at bigint NOT NULL,
  updated_at bigint NOT NULL, opened_at bigint, reason text, place text, claimed_at bigint,
  finished_at bigint, run jsonb, waiting boolean
);
CREATE INDEX IF NOT EXISTS wake_summonses_subject_idx ON wake_summonses (subject, agent);
CREATE INDEX IF NOT EXISTS wake_summonses_agent_state_idx ON wake_summonses (agent, state, at);
CREATE INDEX IF NOT EXISTS wake_summonses_owner_idx ON wake_summonses (owner, updated_at);
CREATE INDEX IF NOT EXISTS wake_summonses_scope_idx ON wake_summonses (scope);
ALTER TABLE wake_places ADD COLUMN IF NOT EXISTS last_claim_at bigint;
ALTER TABLE wake_summonses ADD COLUMN IF NOT EXISTS asker_name text;
ALTER TABLE wake_summonses ADD COLUMN IF NOT EXISTS waiting boolean;
ALTER TABLE wake_summonses ADD COLUMN IF NOT EXISTS incident jsonb;
ALTER TABLE wake_places ADD COLUMN IF NOT EXISTS incidents_at bigint;
CREATE INDEX IF NOT EXISTS wake_summonses_agent_kind_idx ON wake_summonses (agent, state, kind, at);
CREATE INDEX IF NOT EXISTS wake_summonses_kind_idx ON wake_summonses (state, kind, updated_at);
CREATE INDEX IF NOT EXISTS wake_summonses_agent_at_idx ON wake_summonses (agent, at);
CREATE TABLE IF NOT EXISTS wake_watch_codes (
  id text PRIMARY KEY, agent text NOT NULL, agent_name text NOT NULL, owner text NOT NULL,
  scope text, tool text, code_hash text NOT NULL UNIQUE, expires_at bigint NOT NULL, used_at bigint
);
CREATE INDEX IF NOT EXISTS wake_watch_codes_agent_idx ON wake_watch_codes (agent);
CREATE INDEX IF NOT EXISTS wake_watch_codes_scope_idx ON wake_watch_codes (scope);
CREATE TABLE IF NOT EXISTS wake_devices (
  id text PRIMARY KEY, agent text NOT NULL, agent_name text NOT NULL, owner text NOT NULL,
  scope text, tool text, name text NOT NULL, platform text NOT NULL,
  key_hash text NOT NULL UNIQUE, made_at bigint NOT NULL, last_seen_at bigint,
  forgotten_at bigint, push jsonb, activities jsonb
);
CREATE INDEX IF NOT EXISTS wake_devices_agent_idx ON wake_devices (agent, made_at);
CREATE INDEX IF NOT EXISTS wake_devices_scope_idx ON wake_devices (scope);
CREATE INDEX IF NOT EXISTS wake_places_agent_live_idx ON wake_places (agent, forgotten_at, paired_at);
CREATE INDEX IF NOT EXISTS wake_places_forgotten_idx ON wake_places (forgotten_at);
CREATE INDEX IF NOT EXISTS wake_codes_expires_idx ON wake_codes (expires_at);
CREATE INDEX IF NOT EXISTS wake_watch_codes_expires_idx ON wake_watch_codes (expires_at);
CREATE INDEX IF NOT EXISTS wake_devices_agent_live_idx ON wake_devices (agent, forgotten_at, made_at);
CREATE INDEX IF NOT EXISTS wake_devices_forgotten_idx ON wake_devices (forgotten_at);
CREATE INDEX IF NOT EXISTS wake_summonses_subject_state_idx ON wake_summonses (subject, state);
CREATE INDEX IF NOT EXISTS wake_summonses_state_updated_idx ON wake_summonses (state, updated_at);
CREATE INDEX IF NOT EXISTS wake_summonses_state_waiting_idx ON wake_summonses (state, waiting, updated_at);
CREATE INDEX IF NOT EXISTS wake_summonses_place_state_idx ON wake_summonses (place, state);
CREATE TABLE IF NOT EXISTS wake_limits (
  bucket text NOT NULL, window_start bigint NOT NULL, count integer NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX IF NOT EXISTS wake_limits_window_idx ON wake_limits (window_start);
CREATE TABLE IF NOT EXISTS wake_revoked (agent text PRIMARY KEY, at bigint NOT NULL);
`;
