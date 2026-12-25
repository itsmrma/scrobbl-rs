-- Relax confirmed missing-artwork retry to 7 days (168 hours): clear stale
-- negative-cache entries once so entities that previously missed under the old
-- matcher are reconsidered, and reset pending retry timers on active non-paused
-- artwork jobs while preserving all saved artwork and user pauses.
DELETE FROM artwork_misses;

UPDATE job_members
SET artwork_retry_at_ms = 0,
    artwork_attempts = 0,
    error_code = NULL,
    current_provider = NULL
WHERE state = 'pending'
  AND job_id IN (
      SELECT id FROM jobs
      WHERE kind = 'artwork'
        AND state IN ('queued', 'running', 'waiting')
        AND COALESCE(error_code, '') != 'artwork_paused'
  );

UPDATE jobs
SET retry_at_ms = 0,
    error_code = NULL
WHERE kind = 'artwork'
  AND state = 'waiting'
  AND COALESCE(error_code, '') != 'artwork_paused';
