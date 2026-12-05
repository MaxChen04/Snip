-- What search knows about a page besides its text: its page types (" pricing careers ", see worker/page-tags.ts), its h1-h3
-- headings, and the name its website declares (og:site_name). search_meta is the version of that extraction a page has had:
-- 0 for pages captured before it, which a background pass fills from their saved HTML (worker/search-index.ts).
-- The full-text index itself is not created here: it is derived, rebuilt by the Worker, and dropped before an export.
ALTER TABLE refs ADD COLUMN site_name TEXT;
ALTER TABLE pages ADD COLUMN tags TEXT;
ALTER TABLE pages ADD COLUMN search_meta INTEGER NOT NULL DEFAULT 0;
ALTER TABLE page_text ADD COLUMN headings TEXT;
CREATE INDEX pages_search_meta ON pages (search_meta);
