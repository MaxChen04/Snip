-- Pages and recordings captured with the capture agent's saved sign-in (STORAGE_STATE) are marked, so agents and exports can
-- leave them out. signed_in is set at capture from the website's "Use my saved sign-in" option, which is the only way the agent
-- loads that sign-in. share_signed_in is the owner's per-website permission for agents (MCP) and the .zip export to read them.
-- The backfill below marks pages and recordings captured that way before this column existed: it reads the same option, is a
-- single idempotent statement per table, and can be run again at any time with the same result.
ALTER TABLE pages ADD COLUMN signed_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE animations ADD COLUMN signed_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE refs ADD COLUMN share_signed_in INTEGER NOT NULL DEFAULT 0;
UPDATE pages SET signed_in = 1 WHERE signed_in = 0 AND reference_id IN (SELECT id FROM refs WHERE (CASE WHEN json_valid(capture_options) THEN json_extract(capture_options, '$.signedIn') END) = 1);
UPDATE animations SET signed_in = 1 WHERE signed_in = 0 AND reference_id IN (SELECT id FROM refs WHERE (CASE WHEN json_valid(capture_options) THEN json_extract(capture_options, '$.signedIn') END) = 1);
