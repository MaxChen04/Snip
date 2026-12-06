-- What a capture landed on when it was not the page asked for (see PAGE_LANDINGS in shared/types.ts): 'sign-in', 'bot-wall',
-- 'consent-wall', 'error', 'other-site' or 'locale'. Null when it is that page, and for pages captured before Snip recorded it.
ALTER TABLE pages ADD COLUMN landing TEXT;
