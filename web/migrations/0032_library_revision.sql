-- One counter that moves whenever what the app shows of the library changes, whoever writes it (the app, an agent
-- through MCP, the capture agent), so an open app can ask in one row read whether its view is out of date.
-- A running capture's progress line and bookkeeping columns do not move it; pages, recordings and images moving do.
-- No key: a move replays this table's row into a destination that already has its own, and both then count on.
CREATE TABLE library_revision (n INTEGER NOT NULL);
INSERT INTO library_revision (n) VALUES (0);

CREATE TRIGGER library_revision_refs_insert AFTER INSERT ON refs BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_refs_delete AFTER DELETE ON refs BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_pages_insert AFTER INSERT ON pages BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_pages_delete AFTER DELETE ON pages BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_animations_insert AFTER INSERT ON animations BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_animations_delete AFTER DELETE ON animations BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_images_insert AFTER INSERT ON images BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_images_delete AFTER DELETE ON images BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_collections_insert AFTER INSERT ON collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_collections_delete AFTER DELETE ON collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_reference_collections_insert AFTER INSERT ON reference_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_reference_collections_delete AFTER DELETE ON reference_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_page_collections_insert AFTER INSERT ON page_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_page_collections_delete AFTER DELETE ON page_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_image_collections_insert AFTER INSERT ON image_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_image_collections_delete AFTER DELETE ON image_collections BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_refs_update AFTER UPDATE ON refs WHEN OLD.status IS NOT NEW.status OR OLD.title IS NOT NEW.title OR OLD.name IS NOT NEW.name OR OLD.site_name IS NOT NEW.site_name OR OLD.description IS NOT NEW.description OR OLD.favicon IS NOT NEW.favicon OR OLD.cover_key IS NOT NEW.cover_key OR OLD.notes IS NOT NEW.notes OR OLD.share_signed_in IS NOT NEW.share_signed_in BEGIN UPDATE library_revision SET n = n + 1; END;
CREATE TRIGGER library_revision_collections_update AFTER UPDATE ON collections BEGIN UPDATE library_revision SET n = n + 1; END;
