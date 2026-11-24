-- Snip packs each site into a disc. A library that already has saved positions is repacked once, by the app, the next
-- time it loads: tiles off the column grid were moved by hand and stay; tiles on it are repacked into their site's disc.
-- Every row is copied here first, so the old layout can be restored (POST /api/library-positions/repack/restore).
CREATE TABLE library_positions_before_discs (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;

CREATE TABLE library_disc_repack (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pending INTEGER NOT NULL CHECK (pending IN (0, 1))
);

INSERT INTO library_disc_repack (id, pending) SELECT 1, 1 WHERE EXISTS (SELECT 1 FROM library_positions);
