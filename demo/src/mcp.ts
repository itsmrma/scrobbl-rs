// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Sandboxed MCP server simulation for the demo (ticket #347).
 *
 * Mirrors the real privacy-gated MCP server (`ADR-0011`, `src/mcp/mod.rs`)
 * entirely client-side: disabled by default, explicit privacy consent before
 * enabling or minting tokens, scoped simulated Bearer tokens shown exactly
 * once, and token summaries persisted in the demo overlay. The demo never
 * speaks the MCP protocol and never issues requests: the endpoint is a
 * preview URL and the tokens are inert strings.
 *
 * The module is a pure state machine over the injected demo overlay — the
 * same object `demoEngine()` persists — so MCP state shares persistence
 * with the rest of the session and degrades to in-memory state when storage
 * is unavailable, exactly like ./overlay.ts. Persisted rows never contain
 * the plaintext secret: it is returned once by `create()` and is then
 * unrecoverable, like the real SHA-256-digest flow.
 */
import type {
  CreateMcpToken,
  CreatedMcpToken,
  McpSettings,
  McpTokenList,
  McpTokenSummary,
  SaveMcpSettings,
} from "../../frontend/src/generated";
import {
  saveOverlay,
  type DemoOverlay,
  type DemoOverlayMcpToken,
  type DemoStorageAdapter,
} from "./overlay.ts";

/** The privacy disclosure version gate, identical to the real server. */
export const MCP_PRIVACY_VERSION = "2026-12";

/**
 * Preview of the endpoint a real default installation exposes
 * (`http://127.0.0.1:3210/mcp`, the README bind address and default port).
 * The demo never serves it: the string only feeds the UI's connection
 * examples.
 */
export const DEMO_MCP_ENDPOINT_URL = "http://127.0.0.1:3210/mcp";

/** Demo token label; real tokens start with `scrobbl_mcp_`. */
const DEMO_TOKEN_LABEL = "scrobbl_mcp_demo_";

/** Surface metadata mirrors the real tool registry (FR-37, ADR-0011). */
const READ_TOOL_COUNT = 20;
const WRITE_TOOL_COUNT = 3;
const RESOURCE_COUNT = 5;
const PROMPT_COUNT = 4;

const DAY_MS = 86_400_000;
const TOKEN_NAME_MAX_CHARS = 80;
const EXPIRY_DAYS_MAX = 3650;
/** Real tokens carry `scrobbl_mcp_<64-hex>`; the demo label stays inert. */
const SECRET_HEX_LENGTH = 64;
/** Row ids are random and opaque; 8 bytes keep the overlay compact. */
const ID_HEX_LENGTH = 16;

export interface McpDemoDeps {
  /** The live demo overlay: mutations persist with the rest of the session. */
  overlay: DemoOverlay;
  /** null keeps the visit in memory (private browsing, sandboxed frames). */
  storage: DemoStorageAdapter | null;
  /** Injectable clock for deterministic tests; defaults to `Date.now`. */
  nowMs?: () => number;
  /** Injectable secret generator for deterministic tests. */
  randomSecretHex?: () => string;
}

export interface McpDemoServer {
  /** The `McpSettings` DTO, with live active-token and expiry counts. */
  settings(): McpSettings;
  /** Enables/disables and optionally records privacy consent. */
  save(form: SaveMcpSettings): McpSettings;
  /** Token summaries only; the plaintext secret is never re-exposed. */
  tokens(): McpTokenList;
  /** Mints one simulated token; the secret is returned exactly once. */
  create(form: CreateMcpToken): CreatedMcpToken;
  /** Removes one token by id, like the real `DELETE /api/v1/mcp/tokens/{id}`. */
  revoke(id: string): { revoked: boolean };
}

/** Lowercase hex from the platform CSPRNG, falling back to Math.random. */
function randomHex(hexLength: number): string {
  try {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      const bytes = new Uint8Array(hexLength / 2);
      cryptoApi.getRandomValues(bytes);
      let hex = "";
      for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
      return hex;
    }
  } catch {
    // Fall through to Math.random below.
  }
  let hex = "";
  for (let index = 0; index < hexLength; index += 1)
    hex += Math.floor(Math.random() * 16).toString(16);
  return hex;
}

export function createMcpDemoServer(deps: McpDemoDeps): McpDemoServer {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const secretHex =
    deps.randomSecretHex ?? (() => randomHex(SECRET_HEX_LENGTH));

  function consentAcceptedAtMs(): number | null {
    return deps.overlay.mcp.privacy_accepted_at_ms;
  }

  function isExpired(expiresAtMs: number | null): boolean {
    return expiresAtMs !== null && expiresAtMs <= nowMs();
  }

  function summaryOf(token: DemoOverlayMcpToken): McpTokenSummary {
    return {
      id: token.id,
      name: token.name,
      prefix: token.prefix,
      scope: token.scope,
      created_at_ms: token.created_at_ms,
      last_used_at_ms: token.last_used_at_ms,
      expires_at_ms: token.expires_at_ms,
      expired: isExpired(token.expires_at_ms),
    };
  }

  function settings(): McpSettings {
    const acceptedAtMs = consentAcceptedAtMs();
    const now = nowMs();
    return {
      // Mirror the real server: the flag only takes effect with consent.
      enabled: deps.overlay.mcp.enabled && acceptedAtMs !== null,
      privacy_accepted: acceptedAtMs !== null,
      privacy_accepted_at_ms: acceptedAtMs,
      privacy_version: MCP_PRIVACY_VERSION,
      endpoint_url: DEMO_MCP_ENDPOINT_URL,
      active_tokens: deps.overlay.mcp.tokens.filter(
        (token) => token.expires_at_ms === null || token.expires_at_ms > now,
      ).length,
      tool_count: READ_TOOL_COUNT + WRITE_TOOL_COUNT,
      read_tool_count: READ_TOOL_COUNT,
      write_tool_count: WRITE_TOOL_COUNT,
      resource_count: RESOURCE_COUNT,
      prompt_count: PROMPT_COUNT,
    };
  }

  function save(form: SaveMcpSettings): McpSettings {
    const accepted = consentAcceptedAtMs() !== null;
    if (form.enabled && !accepted && !form.accept_privacy) {
      throw new Error(
        "You must accept the privacy notice before enabling the MCP server.",
      );
    }
    if (form.accept_privacy && !accepted) {
      deps.overlay.mcp.privacy_accepted_at_ms = nowMs();
    }
    deps.overlay.mcp.enabled = form.enabled;
    saveOverlay(deps.overlay, deps.storage);
    return settings();
  }

  function tokens(): McpTokenList {
    // Mirror the real list query: created_at_ms DESC, id DESC.
    const sorted = [...deps.overlay.mcp.tokens].sort((a, b) => {
      if (a.created_at_ms !== b.created_at_ms)
        return b.created_at_ms - a.created_at_ms;
      if (a.id !== b.id) return a.id < b.id ? 1 : -1;
      return 0;
    });
    return { tokens: sorted.map(summaryOf) };
  }

  function create(form: CreateMcpToken): CreatedMcpToken {
    // The real server gates minting on consent alone, not on the flag.
    if (consentAcceptedAtMs() === null) {
      throw new Error(
        "You must accept the privacy notice before creating MCP access tokens.",
      );
    }
    const name = form.name.trim();
    if (name.length === 0 || name.length > TOKEN_NAME_MAX_CHARS) {
      throw new Error("Choose a token name between 1 and 80 characters.");
    }
    const days = form.expires_in_days ?? null;
    if (
      days !== null &&
      (!Number.isInteger(days) || days < 1 || days > EXPIRY_DAYS_MAX)
    ) {
      throw new Error("Token expiration must be between 1 and 3650 days.");
    }
    const hex = secretHex();
    const secret = DEMO_TOKEN_LABEL + hex;
    const prefix = DEMO_TOKEN_LABEL + hex.slice(0, 8);
    let id = randomHex(ID_HEX_LENGTH);
    while (deps.overlay.mcp.tokens.some((token) => token.id === id)) {
      id = randomHex(ID_HEX_LENGTH);
    }
    const createdAtMs = nowMs();
    const expiresAtMs = days === null ? null : createdAtMs + days * DAY_MS;
    const row: DemoOverlayMcpToken = {
      id,
      name,
      prefix,
      scope: form.scope,
      created_at_ms: createdAtMs,
      last_used_at_ms: null,
      expires_at_ms: expiresAtMs,
    };
    deps.overlay.mcp.tokens.push(row);
    saveOverlay(deps.overlay, deps.storage);
    // The secret leaves here exactly once; only the summary is persisted.
    return { token: secret, summary: summaryOf(row) };
  }

  function revoke(id: string): { revoked: boolean } {
    const rows = deps.overlay.mcp.tokens;
    const index = rows.findIndex((token) => token.id === id);
    if (index < 0) {
      // The real endpoint answers 404 for unknown ids; the boundary
      // surfaces it as a rejected request with this message.
      throw new Error("This MCP access token no longer exists.");
    }
    rows.splice(index, 1);
    saveOverlay(deps.overlay, deps.storage);
    return { revoked: true };
  }

  return { settings, save, tokens, create, revoke };
}