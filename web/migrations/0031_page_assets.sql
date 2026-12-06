-- The images, icons, videos and animations a page used, as the capture agent took them from the browser's own responses
-- (capture/src/assets.ts). Files live under the capture's own prefix (refs/<id>/<attempt>/assets/<sha256>.<ext>), so a
-- file shared by several pages of one capture is stored once, and deleting or recapturing the website deletes them with
-- its other files. A video is kept as its URL and poster only: file_key and sha256 are null.
-- role is what the asset is on the page (logo, icon, image, background, animation, video), from deterministic rules;
-- source is how the page used it (img, css, svg, video, embed, meta, network). section indexes the page's sections_json,
-- rect_json is [x, y, width, height] of its largest visible use in CSS px of the desktop page.
-- A plain table, so `wrangler d1 export` carries it with the move to cloud and backups copy it with the rest of D1.
CREATE TABLE page_assets (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  reference_id TEXT NOT NULL REFERENCES refs (id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  sha256 TEXT,
  file_key TEXT,
  thumb_key TEXT,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  thumb_bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  role TEXT NOT NULL,
  source TEXT NOT NULL,
  source_url TEXT,
  alt TEXT,
  section INTEGER,
  rect_json TEXT,
  visible INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX page_assets_page ON page_assets (page_id, ord);
CREATE INDEX page_assets_ref ON page_assets (reference_id, sha256);
-- Covering, so the storage sum (each file counted once) reads the indexes, not the table.
CREATE INDEX page_assets_file ON page_assets (file_key, bytes);
CREATE INDEX page_assets_thumb ON page_assets (thumb_key, thumb_bytes);
-- Whether a page's assets were kept: 'collected' or 'limit' (the library's asset storage was full). NULL for pages captured
-- before Snip kept assets, whose bytes no longer exist. A signed-in page's assets are withheld with the page (pages.signed_in).
ALTER TABLE pages ADD COLUMN assets_status TEXT;
ALTER TABLE pages ADD COLUMN asset_count INTEGER NOT NULL DEFAULT 0;
-- Library-wide settings that travel with the library (a move to cloud copies them): asset_limit_bytes, for now.
CREATE TABLE library_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- An image saved from a page's assets keeps where it came from: {"assetId","pageId","referenceId","section","url"}.
ALTER TABLE images ADD COLUMN source_json TEXT;
