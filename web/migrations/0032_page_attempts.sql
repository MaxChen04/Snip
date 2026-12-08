-- The capture attempt whose files a page uses (refs/<id>/<attempt>/p<ord>/, or refs/<id>/p<ord>/ before attempts).
-- A recapture keeps a website's pages until it saves each one again, so a website can hold pages of an earlier attempt
-- beside those of the capture in progress. Every page saved so far belongs to its website's current attempt.
ALTER TABLE pages ADD COLUMN capture_attempt TEXT;
UPDATE pages SET capture_attempt = (SELECT capture_attempt FROM refs WHERE refs.id = pages.reference_id);
