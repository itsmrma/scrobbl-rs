CREATE TABLE mcp_tokens (
    id TEXT NOT NULL UNIQUE,
    digest TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write')),
    created_at_ms INTEGER NOT NULL,
    last_used_at_ms INTEGER,
    expires_at_ms INTEGER
);
CREATE INDEX mcp_tokens_created_at ON mcp_tokens(created_at_ms DESC);
