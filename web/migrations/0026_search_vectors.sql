-- Derived search vectors, one per page and kind ("summary": the text embedding of the page's title, description and
-- headings; "look": the image embedding of its top-fold screenshot). model is the model and version a vector came from
-- (see worker/embeddings.ts), so a model change re-embeds pages in the background instead of mixing vector spaces.
-- A plain table, so `wrangler d1 export` carries it (BLOBs as X'..' literals); the search_ prefix keeps it out of the
-- move's row-count check, since upkeep may still be writing it on either side of a move.
CREATE TABLE search_vectors (
  page_id TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  scale REAL NOT NULL,
  vec BLOB NOT NULL,
  PRIMARY KEY (page_id, kind)
);
CREATE INDEX search_vectors_kind ON search_vectors (kind, model);
-- The page's own meta description, for the summary line. Pages captured before it fall back to the site's description
-- on their start page.
ALTER TABLE page_text ADD COLUMN description TEXT;
