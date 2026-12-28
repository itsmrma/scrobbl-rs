CREATE INDEX IF NOT EXISTS jobs_activity_order ON jobs(
  CASE WHEN state IN ('queued','running','waiting') THEN 0 ELSE 1 END,
  created_at_ms DESC,
  id DESC
);
CREATE INDEX IF NOT EXISTS listens_calendar_covering ON listens(
  calendar_id, local_date, week_date, counted, duration_kind, listened_ms
) WHERE trashed_at_ms IS NULL;
CREATE INDEX IF NOT EXISTS listens_trash ON listens(
  trashed_at_ms DESC, id DESC
) WHERE trashed_at_ms IS NOT NULL;
DROP INDEX IF EXISTS listens_review;
CREATE INDEX listens_review ON listens(played_at_ms DESC, id DESC)
WHERE needs_review = 1 AND trashed_at_ms IS NULL;
CREATE INDEX IF NOT EXISTS listens_counted_date ON listens(
  played_at_ms DESC, id DESC
) WHERE trashed_at_ms IS NULL AND counted = 1;
ANALYZE;
