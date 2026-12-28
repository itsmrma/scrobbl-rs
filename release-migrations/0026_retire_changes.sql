-- Retire the external change log: revisions still advance, but no change records are written or read.
DROP INDEX IF EXISTS changes_listen;
DROP TABLE IF EXISTS changes;