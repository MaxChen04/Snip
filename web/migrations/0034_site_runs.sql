-- A website is one row per site (refs.domain). Saving another page of a saved site, or crawling from one of its pages, is a run
-- of that same row rather than a new website. run_json is the run in progress or last finished when it isn't the website's own
-- capture (a recapture): {"url", "mode", "maxPages", "options"}. NULL for the website's own capture.
-- pending_json lists runs asked for while the website was busy, each with the capture run number it will have
-- ([{"url", "mode", "maxPages", "options", "run"}]). The next one starts as soon as the website is free.
-- runs_json keeps the outcome of the website's last 20 runs that a later run took over from ([{"run", "status", "error",
-- "cancelled", "url"}]), so an MCP task that follows an earlier run still reads how it ended.
ALTER TABLE refs ADD COLUMN run_json TEXT;
ALTER TABLE refs ADD COLUMN pending_json TEXT;
ALTER TABLE refs ADD COLUMN runs_json TEXT;
-- saved_run is the capture run of its website that saved a page, so a crawl's own pages can be told from the website's older ones.
-- NULL for pages saved before this column existed.
ALTER TABLE pages ADD COLUMN saved_run INTEGER;
-- added is 1 for a page another run saved (a page added to the site, a crawl from one of its pages), whose agent numbers it from 0
-- too: only the website's own capture's first page (ord 0, added 0) is the website's start page.
ALTER TABLE pages ADD COLUMN added INTEGER NOT NULL DEFAULT 0;
CREATE INDEX refs_domain ON refs (domain, created_at);
