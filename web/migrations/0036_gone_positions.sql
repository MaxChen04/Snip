-- A canvas position whose target is gone: deleting a website (db.deleteReference) left the positions of its pages,
-- sections and recordings behind, and nothing reads them. Each is removed here, from the library and from the copies kept
-- to undo a repack, so undoing one can't bring them back. Only a row whose target no longer exists goes: a website, page,
-- recording or image with no row of that id, and a section (`<pageId>:<index>`) whose page is gone or has no section at
-- that index. A kind not named here is left as it is.
DELETE FROM library_positions WHERE
  (kind = 'website' AND NOT EXISTS (SELECT 1 FROM refs WHERE id = library_positions.id))
  OR (kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = library_positions.id))
  OR (kind = 'section' AND NOT EXISTS (SELECT 1 FROM pages p, json_each(CASE WHEN json_valid(p.sections_json) THEN p.sections_json END) s
    WHERE p.id = substr(library_positions.id, 1, length(rtrim(library_positions.id, '0123456789')) - 1) AND p.id || ':' || s.key = library_positions.id))
  OR (kind = 'animation' AND NOT EXISTS (SELECT 1 FROM animations WHERE id = library_positions.id))
  OR (kind = 'image' AND NOT EXISTS (SELECT 1 FROM images WHERE id = library_positions.id));
DELETE FROM library_positions_before_discs WHERE
  (kind = 'website' AND NOT EXISTS (SELECT 1 FROM refs WHERE id = library_positions_before_discs.id))
  OR (kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = library_positions_before_discs.id))
  OR (kind = 'section' AND NOT EXISTS (SELECT 1 FROM pages p, json_each(CASE WHEN json_valid(p.sections_json) THEN p.sections_json END) s
    WHERE p.id = substr(library_positions_before_discs.id, 1, length(rtrim(library_positions_before_discs.id, '0123456789')) - 1) AND p.id || ':' || s.key = library_positions_before_discs.id))
  OR (kind = 'animation' AND NOT EXISTS (SELECT 1 FROM animations WHERE id = library_positions_before_discs.id))
  OR (kind = 'image' AND NOT EXISTS (SELECT 1 FROM images WHERE id = library_positions_before_discs.id));
DELETE FROM library_positions_before_tall WHERE
  (kind = 'website' AND NOT EXISTS (SELECT 1 FROM refs WHERE id = library_positions_before_tall.id))
  OR (kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = library_positions_before_tall.id))
  OR (kind = 'section' AND NOT EXISTS (SELECT 1 FROM pages p, json_each(CASE WHEN json_valid(p.sections_json) THEN p.sections_json END) s
    WHERE p.id = substr(library_positions_before_tall.id, 1, length(rtrim(library_positions_before_tall.id, '0123456789')) - 1) AND p.id || ':' || s.key = library_positions_before_tall.id))
  OR (kind = 'animation' AND NOT EXISTS (SELECT 1 FROM animations WHERE id = library_positions_before_tall.id))
  OR (kind = 'image' AND NOT EXISTS (SELECT 1 FROM images WHERE id = library_positions_before_tall.id));
DELETE FROM library_positions_tall_added WHERE
  (kind = 'website' AND NOT EXISTS (SELECT 1 FROM refs WHERE id = library_positions_tall_added.id))
  OR (kind = 'page' AND NOT EXISTS (SELECT 1 FROM pages WHERE id = library_positions_tall_added.id))
  OR (kind = 'section' AND NOT EXISTS (SELECT 1 FROM pages p, json_each(CASE WHEN json_valid(p.sections_json) THEN p.sections_json END) s
    WHERE p.id = substr(library_positions_tall_added.id, 1, length(rtrim(library_positions_tall_added.id, '0123456789')) - 1) AND p.id || ':' || s.key = library_positions_tall_added.id))
  OR (kind = 'animation' AND NOT EXISTS (SELECT 1 FROM animations WHERE id = library_positions_tall_added.id))
  OR (kind = 'image' AND NOT EXISTS (SELECT 1 FROM images WHERE id = library_positions_tall_added.id));
