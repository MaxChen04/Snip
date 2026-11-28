-- The capture run that was cancelled, so an agent following it hears "cancelled" even when the pages it had are kept.
ALTER TABLE refs ADD COLUMN cancelled_run INTEGER;
