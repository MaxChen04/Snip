-- The capture run that was stopped before it finished (Stop, or Cancel), whatever it kept. A stopped capture reads as stopped,
-- not as finished, for as long as it is the website's last one.
ALTER TABLE refs ADD COLUMN stopped_run INTEGER;
