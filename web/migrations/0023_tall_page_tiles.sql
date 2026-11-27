-- On the home canvas a page shows up to two screens of itself, so page tiles grow taller and a library with saved
-- positions is repacked once more, by the app, the next time it loads. Tiles the user moved stay where they are.
-- Every row is copied here first, so the old layout can be restored (POST /api/library-positions/repack/restore).
CREATE TABLE library_positions_before_tall (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  placed INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;

-- The saves that repack placed for the first time (they had no position), so a restore can take exactly those away.
CREATE TABLE library_positions_tall_added (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;

-- Which repacks are due, in one row so one repack clears both: discs carries 0022's flag over, tall is this one's.
CREATE TABLE library_repack (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  discs INTEGER NOT NULL CHECK (discs IN (0, 1)),
  tall INTEGER NOT NULL CHECK (tall IN (0, 1))
);

INSERT INTO library_repack (id, discs, tall)
  SELECT 1, coalesce((SELECT pending FROM library_disc_repack WHERE id = 1), 0), 1 WHERE EXISTS (SELECT 1 FROM library_positions);

DROP TABLE library_disc_repack;

-- Whether the user put this tile where it is: set by a move, cleared only when a repack places the tile itself. A
-- repack keeps every placed tile, so from here on it never has to guess which tiles were moved by hand.
ALTER TABLE library_positions ADD COLUMN placed INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0, 1));
