-- Where each page's load ended up (final_url, without query or fragment) and the URLs it was redirected through on the way
-- (redirects_json: a JSON list of {url, status}, status null for a script or meta refresh). Null for pages captured before
-- the agent reported them; final_url set and redirects_json null for a page that loaded where it was asked.
ALTER TABLE pages ADD COLUMN final_url TEXT;
ALTER TABLE pages ADD COLUMN redirects_json TEXT;
