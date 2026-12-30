-- wake-server 0.7's columns and indexes (WAKE_SQLITE_0_7_UPGRADE): what an
-- incident names, which places take incidents, and what finds them. The
-- bridge makes none, but its reads name the columns. Apply before deploying
-- a bridge built on it, once: SQLite can't add a column only if it is missing.
ALTER TABLE wake_summonses ADD COLUMN incident text;
ALTER TABLE wake_places ADD COLUMN incidents_at integer;
CREATE INDEX IF NOT EXISTS wake_summonses_agent_kind_idx ON wake_summonses (agent, state, kind, at);
CREATE INDEX IF NOT EXISTS wake_summonses_kind_idx ON wake_summonses (state, kind, updated_at);
