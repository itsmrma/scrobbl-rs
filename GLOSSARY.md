# scrobbl.rs

Domain vocabulary for the personal listening archive and library cleanup.

## Language

**Listen**:
An event in which music was played. Replaying the same track produces distinct listens.

**Actual listened time**:
The time a source reports as actually played during a listen, distinct from the total duration of the track.

**Estimated listened time**:
An estimate of the time played derived from available information rather than an actual duration reported by the source. It does not prove the track was played in full.

**Unknown listened time**:
The time played for a listen when neither an actual value nor an estimate is available. Missing duration information is not equivalent to zero seconds.

**Original observation**:
The record of a listen received from a source, with the metadata and timing provided by that source. It is distinct from the file and raw row data that contain it.

**Compact retention**:
Keeping normalized listen data, fingerprints, and provenance without retaining raw row payloads. Source files remain available only as long as they are needed to complete or resume an import.

**Listen reconciliation**:
Associating original observations that describe the same listen so that it is represented once in the archive. This is distinct from merging musical identities and from grouping editions.

**Possible duplicate listen**:
A record for which the available information is insufficient to determine whether it describes an already-archived listen. Records remain separate until an explicit review—performed individually or automatically on user request—either keeps them distinct or keeps one and moves the others to the trash with undo support.

**Original variant**:
A version of an original observation that differs in the data received from the source while still referring to the same listen.

**Source occurrence**:
The presence of a row at a specific position within an imported file. Multiple occurrences may report the same original observation.

**Listened edition**:
The specific release of a track associated with a listen—for example, on the standard album or the deluxe edition.

**Track grouping**:
Associating tracks from different editions so their listens can be consulted together while preserving the listened edition.
_Avoid_: Listen duplicate.

**Album artist**:
An artist credited first on at least one track of an album, or credited on every track of a multi-track album. A guest appearing on only one track (such as Halsey on BTS's "Boy With Luv") is not an album artist. Used for the album page header, rankings, and cover-art lookup.
_Avoid_: All track artists.

**Editions of the same track**:
Tracks sharing the same title (normalized without case or accents) and the same credited artists, released on different editions (single, album, deluxe). Natural-language queries count them together; consultation views keep them separate unless grouped via track grouping.

**Album grouping**:
Associating editions of an album so their listens can be consulted together. This is distinct from grouping the tracks they contain.

**Identity merge**:
Combining records that represent the same artist, album, or track in the library.
_Avoid_: Edition grouping, listen deduplication.

**Provisional identity**:
An artist, album, or track identified with incomplete information, awaiting a reliable or confirmed link to a recognized identity.

**Local correction**:
A user edit to library metadata, kept distinct from the values received from sources.

**Personal rating**:
The user's evaluation of an artist, album, or track on a half-star to five-star scale in half-star increments. It is distinct from listen count and ranking position; the absence of a rating is not equivalent to zero stars.

**Cleanup rule**:
A user-chosen criterion for standardizing metadata or interpreting artist names and featuring credits in imported data.

**Trash**:
The set of deleted listens that can still be recovered before explicit emptying.

**Assigned calendar**:
The time zone and week-start day used to place a listen into consultation days and weeks. It is distinct from the listen's original UTC instant and may differ between listens captured under different settings.

**Name grouping**:
Joint consultation of artist records sharing the same name, or album records sharing the same title and artist. It does not prove that the underlying source identities match and can be changed without losing the source records.

**Group separation**:
Choosing to consult one or more previously name-grouped records separately—for example, to distinguish homonyms. It is reversible and does not delete listens or original source information.
_Avoid_: Decoupling, duplicate deletion.

**Music page template**:
The customizable widget layout shared by all pages of the same type: artist, album, or track. The user maintains one template per type; editing it updates the layout for every page of that type. The entity header size (small, medium, large, extra large) is instead shared across all music pages (artist, album, and track) and scales artwork, titles, and controls proportionally so the header stays compact at every size, remaining outside the widget grid.
_Avoid_: Single-artist layout, single-album layout, single-track layout.

**Listening calendar**:
The day-by-day view of counted listens for an artist, album, or track according to the assigned calendar. Color intensity reflects the number of listens.

**Listening milestone**:
A notable event in the counted listening history of an artist, album, or track, such as the first listen or reaching a play-count threshold. It covers the entity's entire history regardless of the currently selected period.

**Listening streak**:
A sequence of consecutive days, according to the assigned calendar, with at least one counted listen to the same artist, album, or track per day. The current streak ends today or yesterday; the longest streak may belong to any period in the entity's history.
_Avoid_: Streak without specifying the listened entity.

**MCP server**:
The Streamable HTTP server (Model Context Protocol `2025-03-26`, JSON-RPC 2.0) exposed at `/mcp` to connect external AI agents to the personal archive. It is disabled by default and requires explicit acceptance of the privacy notice before enabling or creating tokens.
_Avoid_: Local AI, Ask (local SQL), arbitrary SQL.

**MCP access token**:
A Bearer credential (`scrobbl_mcp_<64-hex>`) created by the owner with either `read` scope (read-only, default) or `read_write` scope (adds ratings, local names, and manual Spotify sync). It is displayed once at creation, stored only as a SHA-256 hash in `private/auth.db` (`mcp_tokens`), and excluded from portable backups.
_Avoid_: Web session, public API key.

**Mobile baseline**:
The minimum guaranteed usability level of the interface on narrow screens (`<= 600px`), characterized by single-column flow, no horizontal scrolling, natural left alignment of values, and minimum 44px touch targets.

**Widget container isolation**:
Autonomous responsive adaptation of a widget to the width assigned by its layout via CSS container queries (`@container`), decoupled from global viewport media queries.

**Startup loading screen**:
The immediate visual presentation shown at container startup or initial client load, reporting archive initialization progress (database migrations and integrity checks) before full consultation becomes available.

**Segmented control**:
A compact group of mutually exclusive options contained within a single neutral-contrast bar without glowing borders, used to switch views or modes without reloading the page.

**Connection status card**:
The flattened, non-nested presentation of a source's operational state (such as Spotify), separating frequent actions (pause, sync, verified status) from technical guides and initial app setup.

**Application transition screen**:
The full-screen visual presentation displayed during a controlled restart or shutdown of scrobbl.rs, confirming safe archive closure and either polling for reconnection during a restart or providing clear manual container-resume instructions on shutdown.
