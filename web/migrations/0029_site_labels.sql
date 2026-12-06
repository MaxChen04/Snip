-- What Snip calls each website (see shared/labels.ts): name is the label, computed from the address, the first page's title,
-- og:site_name and org_name (the name in the first page's JSON-LD, which the capture agent reports from this version on).
-- name_version is the labelling version a row was labelled with: 0 means "label it again", which worker/site-labels.ts does in
-- the background a batch at a time, so the pass can stop and resume anywhere. Writes that change a label's inputs reset it to 0.
ALTER TABLE refs ADD COLUMN org_name TEXT;
ALTER TABLE refs ADD COLUMN name TEXT;
ALTER TABLE refs ADD COLUMN name_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX refs_name_version ON refs (name_version);
