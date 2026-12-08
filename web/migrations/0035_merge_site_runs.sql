-- One website per site: every capture that made its own website for a site already saved (refs rows sharing a domain) is
-- merged into one. Nothing a person sees is lost or moved: pages, recordings, assets, page text, board tiles, collections,
-- library positions, notes and saved images' back-links follow the website, and the merged ids keep resolving (ref_aliases).
-- Files are not touched: a merged page keeps its files under its old prefix, which the sweep (cleanupRetiredFiles) reads from
-- the stored keys, and deleting the website also clears its aliases' prefixes (db.deleteReference).
--
-- The website kept is the site's one capture still running or waiting (not paused), when it has exactly one, else its first saved that holds
-- pages, else its first saved. Any other capture still running or waiting is asked for again on the kept website
-- (refs.pending_json), keeping the pages it saved; a paused one keeps its pages and isn't started again. When the same path was
-- saved by two captures, both pages are kept and a board tile of that path shows the newest (db.NEWEST_AT_PATH).
-- When both had a tile on the same board, or a position in the library, the kept website's wins. Notes are joined with a blank
-- line. Agents may read signed-in pages only if every merged capture holding some allowed it.
--
-- Restartable: every statement reads the merge map built at the start, from the rows as they are, so applying it again after
-- an interruption merges what is left and changes nothing that is already merged.
CREATE TABLE IF NOT EXISTS ref_aliases (
  id TEXT PRIMARY KEY,
  reference_id TEXT NOT NULL REFERENCES refs (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ref_aliases_reference ON ref_aliases (reference_id);

CREATE TABLE IF NOT EXISTS site_merge (
  id TEXT PRIMARY KEY,
  survivor TEXT NOT NULL
);
DELETE FROM site_merge;
INSERT INTO site_merge (id, survivor)
  WITH running AS (
    SELECT domain, count(*) AS n FROM refs WHERE status IN ('queued', 'capturing') AND coalesce(capture_control, '') != 'paused' GROUP BY domain
  ), ranked AS (
    SELECT k.id, k.domain, row_number() OVER (PARTITION BY k.domain ORDER BY
        CASE WHEN k.status IN ('queued', 'capturing') AND coalesce(k.capture_control, '') != 'paused' AND running.n = 1 THEN 0 ELSE 1 END,
        CASE WHEN EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = k.id) THEN 0 ELSE 1 END,
        k.created_at, k.id) AS place
    FROM refs k LEFT JOIN running ON running.domain = k.domain
    WHERE k.domain IN (SELECT domain FROM refs GROUP BY domain HAVING count(*) > 1)
  )
  SELECT r.id, s.id FROM ranked r JOIN ranked s ON s.domain = r.domain AND s.place = 1;
DELETE FROM site_merge WHERE id = survivor;

-- What the kept website is called, says and shows: its own, else the newest merged capture's. Signed-in sharing is read before
-- any page moves. Notes in the order the captures were saved, each once.
UPDATE refs SET
  title = coalesce(title, (SELECT d.title FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.title IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  description = coalesce(description, (SELECT d.description FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.description IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  favicon = coalesce(favicon, (SELECT d.favicon FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.favicon IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  cover_key = coalesce(cover_key, (SELECT d.cover_key FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.cover_key IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  tokens_json = coalesce(tokens_json, (SELECT d.tokens_json FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.tokens_json IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  site_name = coalesce(site_name, (SELECT d.site_name FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.site_name IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  org_name = coalesce(org_name, (SELECT d.org_name FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.org_name IS NOT NULL ORDER BY d.created_at DESC LIMIT 1)),
  notes = (SELECT group_concat(n, char(10) || char(10)) FROM (
    SELECT g.notes AS n FROM refs g WHERE (g.id = refs.id OR g.id IN (SELECT id FROM site_merge WHERE survivor = refs.id)) AND trim(coalesce(g.notes, '')) != ''
    GROUP BY g.notes ORDER BY min(g.created_at), min(g.id))),
  share_signed_in = CASE
    WHEN EXISTS (SELECT 1 FROM refs g WHERE (g.id = refs.id OR g.id IN (SELECT id FROM site_merge WHERE survivor = refs.id))
      AND (coalesce(CASE WHEN json_valid(g.capture_options) THEN json_extract(g.capture_options, '$.signedIn') END, 0) = 1 OR EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = g.id AND p.signed_in = 1)))
    THEN coalesce((SELECT min(g.share_signed_in) FROM refs g WHERE (g.id = refs.id OR g.id IN (SELECT id FROM site_merge WHERE survivor = refs.id))
      AND (coalesce(CASE WHEN json_valid(g.capture_options) THEN json_extract(g.capture_options, '$.signedIn') END, 0) = 1 OR EXISTS (SELECT 1 FROM pages p WHERE p.reference_id = g.id AND p.signed_in = 1))), 0)
    ELSE share_signed_in END,
  created_at = (SELECT min(g.created_at) FROM refs g WHERE g.id = refs.id OR g.id IN (SELECT id FROM site_merge WHERE survivor = refs.id)),
  name_version = 0
  WHERE id IN (SELECT survivor FROM site_merge);

-- A merged capture still running or waiting is asked for again on the kept website, after anything already waiting there.
UPDATE refs SET pending_json = (
  SELECT json_group_array(json(e)) FROM (
    SELECT value AS e, 0 AS o, '' AS at FROM json_each(coalesce(refs.pending_json, '[]'))
    UNION ALL
    SELECT json_object(
        'url', coalesce(json_extract(d.run_json, '$.url'), d.url),
        'mode', coalesce(json_extract(d.run_json, '$.mode'), d.mode),
        'maxPages', coalesce(json_extract(d.run_json, '$.maxPages'), d.max_pages),
        'options', CASE WHEN d.run_json IS NOT NULL THEN json_extract(d.run_json, '$.options') WHEN json_valid(d.capture_options) THEN json(d.capture_options) END,
        'run', max(refs.capture_run, coalesce(json_extract(refs.pending_json, '$[#-1].run'), 0), coalesce((SELECT max(json_extract(value, '$.run')) FROM json_each(coalesce(refs.runs_json, '[]'))), 0))
          + (SELECT count(*) FROM refs d2 JOIN site_merge m2 ON m2.id = d2.id WHERE m2.survivor = refs.id AND d2.status IN ('queued', 'capturing') AND coalesce(d2.capture_control, '') != 'paused'
            AND (d2.created_at < d.created_at OR (d2.created_at = d.created_at AND d2.id <= d.id)))),
      1, d.created_at || d.id
    FROM refs d JOIN site_merge m ON m.id = d.id WHERE m.survivor = refs.id AND d.status IN ('queued', 'capturing') AND coalesce(d.capture_control, '') != 'paused'
    ORDER BY o, at))
  WHERE id IN (SELECT m.survivor FROM site_merge m JOIN refs d ON d.id = m.id WHERE d.status IN ('queued', 'capturing') AND coalesce(d.capture_control, '') != 'paused');

-- What a merged capture still running or paused had uploaded but not yet saved as a page is cleared like any ended attempt's
-- (the sweep keeps every file a saved page still uses).
INSERT OR IGNORE INTO capture_cleanup (prefix)
  SELECT 'refs/' || d.id || '/' || d.capture_attempt || '/' FROM refs d JOIN site_merge m ON m.id = d.id
  WHERE d.status IN ('queued', 'capturing') AND d.capture_attempt IS NOT NULL;

-- The rows of each merged capture follow the kept website. Where the kept website already holds the same board tile, board
-- membership or library position, it keeps its own and the merged one goes with the merged row below.
-- A merged capture's pages are pages added to the site: only the kept website's own first page stays its start page.
UPDATE pages SET reference_id = (SELECT survivor FROM site_merge WHERE id = pages.reference_id), added = 1 WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE animations SET reference_id = (SELECT survivor FROM site_merge WHERE id = animations.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE page_assets SET reference_id = (SELECT survivor FROM site_merge WHERE id = page_assets.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE page_text SET reference_id = (SELECT survivor FROM site_merge WHERE id = page_text.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE page_collections SET reference_id = (SELECT survivor FROM site_merge WHERE id = page_collections.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE reference_collections SET reference_id = (SELECT survivor FROM site_merge WHERE id = reference_collections.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
DELETE FROM page_collections WHERE reference_id IN (SELECT id FROM site_merge);
DELETE FROM reference_collections WHERE reference_id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE board_items SET item_id = (SELECT survivor FROM site_merge WHERE id = board_items.item_id) WHERE kind IN ('reference', 'page') AND item_id IN (SELECT id FROM site_merge);
DELETE FROM board_items WHERE kind IN ('reference', 'page') AND item_id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE library_positions SET id = (SELECT survivor FROM site_merge WHERE id = library_positions.id) WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
DELETE FROM library_positions WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE library_positions_before_discs SET id = (SELECT survivor FROM site_merge WHERE id = library_positions_before_discs.id) WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
DELETE FROM library_positions_before_discs WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE library_positions_before_tall SET id = (SELECT survivor FROM site_merge WHERE id = library_positions_before_tall.id) WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
DELETE FROM library_positions_before_tall WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
UPDATE OR IGNORE library_positions_tall_added SET id = (SELECT survivor FROM site_merge WHERE id = library_positions_tall_added.id) WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
DELETE FROM library_positions_tall_added WHERE kind = 'website' AND id IN (SELECT id FROM site_merge);
UPDATE library_position_version SET version = version + 1 WHERE EXISTS (SELECT 1 FROM site_merge);
UPDATE images SET source_json = json_set(source_json, '$.referenceId', (SELECT survivor FROM site_merge WHERE id = json_extract(images.source_json, '$.referenceId')))
  WHERE json_valid(source_json) AND json_extract(source_json, '$.referenceId') IN (SELECT id FROM site_merge);

-- The kept website's counts, and its status once it holds pages a merged capture saved.
UPDATE refs SET page_count = (SELECT count(*) FROM pages WHERE reference_id = refs.id),
  animation_count = (SELECT count(*) FROM animations WHERE reference_id = refs.id),
  status = CASE WHEN status = 'failed' AND EXISTS (SELECT 1 FROM pages WHERE reference_id = refs.id) THEN 'ready' ELSE status END,
  error = CASE WHEN status = 'failed' AND EXISTS (SELECT 1 FROM pages WHERE reference_id = refs.id) THEN NULL ELSE error END
  WHERE id IN (SELECT survivor FROM site_merge);

-- The merged ids resolve to the kept website, aliases of merged ids included.
UPDATE ref_aliases SET reference_id = (SELECT survivor FROM site_merge WHERE id = ref_aliases.reference_id) WHERE reference_id IN (SELECT id FROM site_merge);
INSERT OR REPLACE INTO ref_aliases (id, reference_id) SELECT id, survivor FROM site_merge;
DELETE FROM refs WHERE id IN (SELECT id FROM site_merge);
DROP TABLE site_merge;
