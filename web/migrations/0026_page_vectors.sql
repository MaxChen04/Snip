-- Derived search vectors, one per page and kind ("summary": the text embedding of the page's title, description and
-- headings; "look": the image embedding of its top-fold screenshot). model is the model and version a vector came from
-- (see worker/embeddings.ts), so a model change re-embeds pages in the background instead of mixing vector spaces.
-- A plain table: `wrangler d1 export` writes BLOBs as X'..' literals, so vectors survive a move or pull.
CREATE TABLE page_vectors (
  page_id TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  scale REAL NOT NULL,
  vec BLOB NOT NULL,
  PRIMARY KEY (page_id, kind)
);
CREATE INDEX page_vectors_kind ON page_vectors (kind, model);
-- The page's own meta description, for the summary line. Older pages get it from their saved HTML (search_meta 2).
ALTER TABLE page_text ADD COLUMN description TEXT;
