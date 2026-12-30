-- wake-server 0.7's column (WAKE_SQLITE_0_7_UPGRADE): the commit an incident's
-- run works from. The store reads and writes it, so apply this before
-- deploying a bridge built on it. The bridge itself makes no incidents.
ALTER TABLE wake_summonses ADD COLUMN "commit" text;
