DROP TABLE IF EXISTS api_cursors;
DROP TABLE IF EXISTS api_rate_limits;
DROP TABLE IF EXISTS api_keys;
DELETE FROM settings WHERE key = 'api_cors_origins';
