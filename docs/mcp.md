# MCP Server Guide

**scrobbl.rs** ships a built-in **Streamable HTTP Model Context Protocol (MCP) server** (`2025-03-26`, JSON-RPC 2.0) at `/mcp` so external AI agents—such as Claude Code, Claude Desktop, Cursor, VS Code, or local agents—can query and optionally curate your personal listening archive.

The MCP server replaces the retired local Ask/AI (`llama.cpp` / GGUF) subsystem. No LLM weights, C++ runtimes, or separate projection databases are shipped or required.

---

## Privacy & Cloud AI Data Flow

- **Off by default:** The MCP server starts disabled and refuses all `/mcp` requests until the owner explicitly reviews and accepts the privacy notice (`MCP_PRIVACY_VERSION = "2026-12"`) in **Settings → MCP server**.
- **Explicit server-side consent gate:** Both enabling the server (`POST /api/v1/mcp/settings`) and minting access tokens (`POST /api/v1/mcp/tokens`) require accepted privacy consent. Restoring a portable `scrobbl-backup` ZIP clears `mcp_enabled`, `mcp_privacy_accepted_version`, and `mcp_privacy_accepted_at_ms` so restored servers always start disabled and require fresh consent.
- **What leaves your server:** If you connect a cloud-hosted LLM (for example Anthropic Claude, OpenAI, or a remote API-backed coding agent), any listening history, artist/album/track names, rankings, patterns, ratings, or playback context returned by MCP tools will be transmitted to and processed on that provider's servers under their privacy policy.
- **What is never exposed:** Your owner password verifier, web sessions, Spotify Client ID/Secret or OAuth tokens, MCP token hashes, and destructive admin actions (backup restore, archive reset, delete imports, restart/stop) are never exposed to MCP clients.

---

## Authentication & Security Boundaries

| Boundary | Behavior |
| --- | --- |
| **Transport** | Streamable HTTP (`POST /mcp`, JSON-RPC 2.0; optional `Mcp-Session-Id` header; `DELETE /mcp` closes a session; `GET /mcp` returns `405 Method Not Allowed`). |
| **Token storage** | Tokens (`scrobbl_mcp_<64-hex>`) are shown **once** upon creation and stored only as SHA-256 hex digests in `private/auth.db` (`mcp_tokens`). Never included in `scrobbl-backup` v1 or `scrobbl-export` v2. |
| **Auth isolation** | `/mcp` requires `Authorization: Bearer <token>` and **never** falls back to owner session cookies. Conversely, all non-`/mcp` routes (`/api/*`, `/auth/*`, SPA) continue rejecting any `Authorization` header with `403 Forbidden`. |
| **Host & Origin** | `Host` must match `SCROBBL_EXTERNAL_ORIGIN` (or loopback bind address). If an `Origin` header is present, it must match the configured origin. |
| **Body & rate limits** | `64 KiB` max request body, max batch size `20`, `20/min` failed-auth rate limit, `120/min` per-token request rate limit, max `32` tokens, max `128` active in-memory sessions (`24h` TTL). |
| **Restore safety** | In-flight `/mcp` calls hold `storage.requests.read()` so restore preparation drains cleanly. During pre-boot, `/mcp` returns `503 Service Unavailable` (`Retry-After: 1`). |
| **Token scopes** | **`read`** (default): 20 read-only tools, 5 static resources, 1 resource template, and 4 prompts. **`read_write`** (opt-in): adds 3 reversible curation/sync tools (`set_entity_rating`, `set_local_name`, `trigger_spotify_sync`). |

Use HTTPS (via your reverse proxy) before sending MCP Bearer tokens across a LAN or VPN, prefer `read` tokens, set expirations, and revoke unused tokens immediately.

---

## Client Setup Examples

Replace `https://music.example.org` with your scrobbl.rs origin and `YOUR_TOKEN` with a token created in **Settings → MCP server**.

### Claude Code

```sh
claude mcp add --transport http scrobbl https://music.example.org/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

### Cursor / Generic Streamable HTTP MCP JSON

```json
{
  "mcpServers": {
    "scrobbl": {
      "url": "https://music.example.org/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

---

## Tool Catalog (23 Tools)

### Read-Only Tools (20 — available to `read` and `read_write` tokens)

| Tool | Purpose |
| --- | --- |
| `get_archive_overview` | All-time totals, period totals, archive date span, top 5 artists/albums/tracks, and 8 recent counted listens. |
| `get_now_playing` | Currently playing Spotify track and sanitized connection/collection status. |
| `get_preferences` | Instance name, assigned calendar timezone, `week_start`, `hour_format`, `initial_period`, and UTC date. |
| `search_library` | Search artists, albums, and/or tracks ordered by play count with grouped editions. |
| `get_entity_details` | Full artist, album, or track consultation summary: totals, period rank, local/original name, rating, Spotify URL, milestones, streaks, child rankings, and name-group summary. |
| `get_rankings` | Paginated rankings for artists, albums, or tracks with `plays`, `listened_ms`, `actual_ms`, `estimated_ms`, `unknown_durations`, `position`, and personal `rating`. |
| `get_top_rated` | Owner-rated artists, albums, and/or tracks filtered by `min_rating` / `max_rating`. |
| `get_listening_history` | Richly filtered listen history (period, date, year, month, weekday, DST-aware `hour`, entity IDs, search `query`, `status`, `source`, and Spotify playback context). |
| `get_activity_chart` | Time-series listening counts and durations grouped by `day`, `week`, `month`, or `year`. |
| `get_listening_calendar` | Day-by-day listening heatmap counts according to the assigned calendar. |
| `get_listening_milestones` | First/last listen, milestone thresholds, longest streak, and current streak for the archive or an entity. |
| `get_listening_patterns` | Breakdowns by hour, weekday, device/platform, country, shuffle, skipped, offline, start/end reason, and duration evidence coverage. |
| `get_discovery_ratio` | Discovery vs repeat percentage for a period (optional artist or album scope). |
| `get_discoveries` | Artists, albums, or tracks whose very first counted listen occurred in the selected period. |
| `compare_periods` | Compare a period against its preceding period, or compare two explicit custom ranges (`from`..`to` vs `compare_from`..`compare_to`), with optional top entities. |
| `get_on_this_day` | Listening history on today's date (or any specified `month` / `day`) across every archive year. |
| `get_playback_context_stats` | Cross-tabulate Spotify export playback context (`platform`, `device_type`, `country`, `skipped`, `shuffle`, `offline`, `reason_start`, `reason_end`, `artist`, `album`, `track`). |
| `get_name_group` | Inspect namesake group members and separation/rejoin status for an artist or album. |
| `get_duplicate_review_status` | Pending possible duplicate listens, recent review decisions, and optionally recoverable trashed listens. |
| `get_activities_and_imports` | Durable background jobs and optionally imported Spotify files. |

### Opt-In Curation Tools (3 — `read_write` tokens only)

| Tool | Purpose |
| --- | --- |
| `set_entity_rating` | Set or clear the owner's personal rating (`0.5`–`5.0` in `0.5` steps, or `null`) while preserving any existing local display name correction. |
| `set_local_name` | Set or clear a local display name correction (`1`–`300` chars, or `null` to reset to original) while preserving any existing personal rating. |
| `trigger_spotify_sync` | Trigger an immediate Spotify recently-played sync (respects coalescing and rate limits). |

---

## Resources (5 Static + 1 Template)

- `scrobbl://overview` (`application/json`) — archive overview snapshot
- `scrobbl://now-playing` (`application/json`) — live playback and Spotify status
- `scrobbl://counting-rules` (`text/markdown`) — authoritative 30s, duration, calendar, and reconciliation rules
- `scrobbl://top-rated` (`application/json`) — rated artists, albums, and tracks
- `scrobbl://on-this-day` (`application/json`) — today's date across archive years
- `scrobbl://music/{kind}/{id}` (`application/json`) — entity details template (`artists`, `albums`, `tracks`)

## Prompts (4)

- `listening_recap` (`period?`) — grounded recap of listening activity
- `artist_deep_dive` (`artist_name`) — full artist analysis across totals, milestones, patterns, and context
- `music_taste_profile` (`period?`) — taste profile combining rankings, ratings, discovery ratio, and habits
- `compare_eras` (`from_a`, `to_a`, `from_b`, `to_b`) — side-by-side comparison of two custom date ranges
