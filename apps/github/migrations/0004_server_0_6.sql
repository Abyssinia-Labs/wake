-- wake-server 0.6's indexes and tables (WAKE_SQLITE_0_6_UPGRADE): rate-limit
-- windows, revoked agents, and the indexes its sweeps and reads use. Apply
-- before deploying a bridge built on it. Each is IF NOT EXISTS.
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
CREATE TABLE IF NOT EXISTS wake_limits (bucket text NOT NULL, window_start integer NOT NULL, count integer NOT NULL, PRIMARY KEY (bucket, window_start));
CREATE INDEX IF NOT EXISTS wake_limits_window_idx ON wake_limits (window_start);
CREATE TABLE IF NOT EXISTS wake_revoked (agent text PRIMARY KEY, at integer NOT NULL);
