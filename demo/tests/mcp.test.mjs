// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Sandboxed MCP server contract tests (ticket #347): disabled-by-default
 * state with accurate metadata counts, privacy consent gating, one-time
 * scoped token secrets, overlay persistence across reloads, and revocation.
 * The suite drives the demo module directly with an injected clock and
 * secret generator plus a memory storage adapter (reload simulation), and
 * verifies the public api boundary wiring at the end.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpDemoServer } from "../src/mcp.ts";
import { DEMO_OVERLAY_KEY, loadOverlay } from "../src/overlay.ts";
import { api } from "../src/api.ts";

const DAY_MS = 86_400_000;
const PRIVACY_ENABLE_ERROR =
  /You must accept the privacy notice before enabling the MCP server\./;
const PRIVACY_TOKEN_ERROR =
  /You must accept the privacy notice before creating MCP access tokens\./;
const NAME_ERROR = /Choose a token name between 1 and 80 characters\./;
const EXPIRY_ERROR = /Token expiration must be between 1 and 3650 days\./;

class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, value);
  }
  removeItem(key) {
    this.map.delete(key);
  }
}

function fixedClock(startMs = 1_766_000_000_000) {
  let now = startMs;
  return {
    nowMs: () => now,
    advance(ms) {
      now += ms;
    },
  };
}

/** Distinct deterministic 64-hex secrets: 0...01, 0...02, and so on. */
function sequentialSecret() {
  let counter = 0;
  return () => {
    counter += 1;
    return counter.toString(16).padStart(64, "0");
  };
}

/**
 * A harness over one memory storage: each `load()` simulates a fresh page
 * visit by re-parsing the persisted overlay into a brand-new server.
 */
function harness() {
  const storage = new MemoryStorage();
  const clock = fixedClock();
  const secret = sequentialSecret();
  return {
    storage,
    clock,
    load: () =>
      createMcpDemoServer({
        overlay: loadOverlay(storage).overlay,
        storage,
        nowMs: clock.nowMs,
        randomSecretHex: secret,
      }),
  };
}

test("starts disabled with unaccepted privacy and accurate metadata counts", () => {
  const server = harness().load();
  const settings = server.settings();
  assert.equal(settings.enabled, false);
  assert.equal(settings.privacy_accepted, false);
  assert.equal(settings.privacy_accepted_at_ms, null);
  assert.equal(settings.privacy_version, "2026-12");
  assert.equal(settings.endpoint_url, "http://127.0.0.1:3210/mcp");
  assert.equal(settings.active_tokens, 0);
  assert.equal(settings.tool_count, 23);
  assert.equal(settings.read_tool_count, 20);
  assert.equal(settings.write_tool_count, 3);
  assert.equal(settings.resource_count, 5);
  assert.equal(settings.prompt_count, 4);
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("rejects enabling MCP before privacy consent is accepted", () => {
  const server = harness().load();
  assert.throws(
    () => server.save({ enabled: true, accept_privacy: false }),
    PRIVACY_ENABLE_ERROR,
  );
  // The rejected attempt changes nothing.
  assert.equal(server.settings().enabled, false);
  assert.equal(server.settings().privacy_accepted, false);
  assert.equal(server.settings().privacy_accepted_at_ms, null);
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("rejects minting tokens before privacy consent is accepted", () => {
  const server = harness().load();
  assert.throws(
    () =>
      server.create({
        name: "Agent",
        scope: "read",
        expires_in_days: null,
      }),
    PRIVACY_TOKEN_ERROR,
  );
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("accepts privacy and enables the server in one step", () => {
  const { load, clock } = harness();
  const server = load();
  const settings = server.save({ enabled: true, accept_privacy: true });
  assert.equal(settings.enabled, true);
  assert.equal(settings.privacy_accepted, true);
  assert.equal(settings.privacy_accepted_at_ms, clock.nowMs());
  // A repeated acceptance keeps the original timestamp.
  clock.advance(DAY_MS);
  const again = server.save({ enabled: true, accept_privacy: true });
  assert.equal(again.privacy_accepted_at_ms, settings.privacy_accepted_at_ms);
});

test("records consent without enabling (review-only acceptance)", () => {
  const server = harness().load();
  const settings = server.save({ enabled: false, accept_privacy: true });
  assert.equal(settings.privacy_accepted, true);
  assert.equal(settings.enabled, false);
  // The real server gates token minting on consent alone, not on the flag.
  const created = server.create({
    name: "Prepared agent",
    scope: "read",
    expires_in_days: null,
  });
  assert.match(created.token, /^scrobbl_mcp_demo_[0-9a-f]{64}$/);
});

test("creates scoped tokens with one-time secrets and summaries", () => {
  const { load, clock } = harness();
  const server = load();
  server.save({ enabled: true, accept_privacy: true });

  const readToken = server.create({
    name: "  Claude Code (laptop)  ",
    scope: "read",
    expires_in_days: null,
  });
  assert.match(readToken.token, /^scrobbl_mcp_demo_[0-9a-f]{64}$/);
  assert.equal(readToken.summary.name, "Claude Code (laptop)");
  assert.equal(readToken.summary.scope, "read");
  assert.equal(
    readToken.summary.prefix,
    readToken.token.slice(0, "scrobbl_mcp_demo_".length + 8),
  );
  assert.equal(typeof readToken.summary.id, "string");
  assert.ok(readToken.summary.id.length > 0);
  assert.equal(readToken.summary.created_at_ms, clock.nowMs());
  assert.equal(readToken.summary.last_used_at_ms, null);
  assert.equal(readToken.summary.expires_at_ms, null);
  assert.equal(readToken.summary.expired, false);

  // Distinct timestamps keep the newest-first ordering deterministic.
  clock.advance(1000);
  const writeToken = server.create({
    name: "Curation agent",
    scope: "read_write",
    expires_in_days: 30,
  });
  assert.equal(writeToken.summary.scope, "read_write");
  assert.equal(
    writeToken.summary.created_at_ms,
    readToken.summary.created_at_ms + 1000,
  );
  assert.equal(writeToken.summary.expires_at_ms, clock.nowMs() + 30 * DAY_MS);
  assert.equal(writeToken.summary.expired, false);

  const listed = server.tokens();
  assert.equal(listed.tokens.length, 2);
  // Newest first (created_at_ms DESC), mirroring the real list query.
  assert.equal(listed.tokens[0].name, "Curation agent");
  assert.equal(listed.tokens[1].name, "Claude Code (laptop)");
  assert.equal(server.settings().active_tokens, 2);
});

test("never re-exposes a plaintext secret after creation", () => {
  const { load, storage } = harness();
  const server = load();
  server.save({ enabled: true, accept_privacy: true });
  const created = server.create({
    name: "Agent",
    scope: "read",
    expires_in_days: null,
  });
  const secret = created.token;

  // The list response carries summaries only.
  const listed = server.tokens();
  assert.ok(!JSON.stringify(listed).includes(secret));
  for (const summary of listed.tokens) {
    assert.equal(Object.hasOwn(summary, "token"), false);
    assert.equal(Object.hasOwn(summary, "secret"), false);
  }

  // The persisted overlay stores summaries only, never the plaintext.
  const stored = storage.getItem(DEMO_OVERLAY_KEY);
  assert.ok(stored !== null);
  assert.ok(!stored.includes(secret));

  // A fresh visit (reload) still cannot recover the secret.
  const reloaded = load();
  assert.ok(!JSON.stringify(reloaded.tokens()).includes(secret));
  assert.equal(reloaded.tokens().tokens.length, 1);
});

test("persists enabled state, consent, and tokens across reloads", () => {
  const { load, clock } = harness();
  const server = load();
  const consentAt = clock.nowMs();
  server.save({ enabled: true, accept_privacy: true });
  const created = server.create({
    name: "Persistent agent",
    scope: "read_write",
    expires_in_days: 90,
  });

  // Simulate a page reload: re-parse storage into a brand-new server.
  const reloaded = load();
  const settings = reloaded.settings();
  assert.equal(settings.enabled, true);
  assert.equal(settings.privacy_accepted, true);
  assert.equal(settings.privacy_accepted_at_ms, consentAt);
  assert.equal(settings.active_tokens, 1);
  const listed = reloaded.tokens();
  assert.equal(listed.tokens.length, 1);
  const summary = listed.tokens[0];
  assert.equal(summary.id, created.summary.id);
  assert.equal(summary.name, created.summary.name);
  assert.equal(summary.prefix, created.summary.prefix);
  assert.equal(summary.scope, created.summary.scope);
  assert.equal(summary.created_at_ms, created.summary.created_at_ms);
  assert.equal(summary.expires_at_ms, created.summary.expires_at_ms);
  assert.equal(summary.expired, false);
});

test("revokes individual tokens and updates the active count", () => {
  const { load } = harness();
  const server = load();
  server.save({ enabled: true, accept_privacy: true });
  const first = server.create({
    name: "First",
    scope: "read",
    expires_in_days: null,
  });
  server.create({
    name: "Second",
    scope: "read_write",
    expires_in_days: 30,
  });
  assert.equal(server.settings().active_tokens, 2);

  assert.deepEqual(server.revoke(first.summary.id), { revoked: true });
  const listed = server.tokens();
  assert.equal(listed.tokens.length, 1);
  assert.equal(listed.tokens[0].name, "Second");
  assert.equal(server.settings().active_tokens, 1);

  // Unknown ids fail like the real DELETE endpoint's 404.
  assert.throws(
    () => server.revoke("no-such-token"),
    /This MCP access token no longer exists\./,
  );

  // The revocation survives a reload.
  const reloaded = load();
  assert.equal(reloaded.tokens().tokens.length, 1);
});

test("disabling MCP cleanly keeps consent and tokens", () => {
  const server = harness().load();
  server.save({ enabled: true, accept_privacy: true });
  server.create({
    name: "Kept agent",
    scope: "read",
    expires_in_days: null,
  });

  const disabled = server.save({ enabled: false, accept_privacy: false });
  assert.equal(disabled.enabled, false);
  // Consent is not withdrawn and tokens stay listed/revocable, like the
  // real server (disabling only evicts live /mcp sessions).
  assert.equal(disabled.privacy_accepted, true);
  assert.equal(disabled.active_tokens, 1);
  assert.equal(server.tokens().tokens.length, 1);

  // Re-enabling does not require re-accepting the privacy notice.
  const reEnabled = server.save({ enabled: true, accept_privacy: false });
  assert.equal(reEnabled.enabled, true);
});

test("validates token names and expiration windows like the real server", () => {
  const server = harness().load();
  server.save({ enabled: true, accept_privacy: true });
  const base = { name: "Agent", scope: "read", expires_in_days: null };
  assert.throws(() => server.create({ ...base, name: "   " }), NAME_ERROR);
  assert.throws(() => server.create({ ...base, name: "x".repeat(81) }), NAME_ERROR);
  assert.throws(() => server.create({ ...base, expires_in_days: 0 }), EXPIRY_ERROR);
  assert.throws(() => server.create({ ...base, expires_in_days: 3651 }), EXPIRY_ERROR);
  assert.throws(() => server.create({ ...base, expires_in_days: -5 }), EXPIRY_ERROR);
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("marks expired tokens and excludes them from the active count", () => {
  const { load, clock } = harness();
  const server = load();
  server.save({ enabled: true, accept_privacy: true });
  server.create({
    name: "Short",
    scope: "read",
    expires_in_days: 1,
  });
  server.create({
    name: "Long",
    scope: "read",
    expires_in_days: 30,
  });
  assert.equal(server.settings().active_tokens, 2);

  clock.advance(2 * DAY_MS);
  const listed = server.tokens();
  const short = listed.tokens.find((item) => item.name === "Short");
  assert.ok(short);
  assert.equal(short.expired, true);
  assert.ok(short.expires_at_ms <= clock.nowMs());
  assert.equal(server.settings().active_tokens, 1);
});

test("treats a pre-ticket overlay without an MCP slice as disabled", () => {
  const storage = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: JSON.stringify({
      version: 1,
      seed: 7,
      anchorMs: 1_766_000_000_000,
      timezone: "UTC",
      weekStart: 0,
      account: null,
      preferences: null,
      ratings: {},
      localNames: {},
      // No mcp slice: persisted before ticket #347.
    }),
  });
  const server = createMcpDemoServer({
    overlay: loadOverlay(storage).overlay,
    storage,
  });
  assert.equal(server.settings().enabled, false);
  assert.equal(server.settings().privacy_accepted, false);
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("repairs a corrupt MCP slice instead of bricking the demo", () => {
  const storage = new MemoryStorage({
    [DEMO_OVERLAY_KEY]: JSON.stringify({
      version: 1,
      seed: 12345,
      anchorMs: 1_766_000_000_000,
      timezone: "UTC",
      weekStart: 0,
      account: null,
      preferences: null,
      ratings: {},
      localNames: {},
      mcp: {
        enabled: "yes",
        privacy_accepted_at_ms: "yesterday",
        tokens: [
          {
            id: "tok",
            name: "Bad",
            prefix: "p",
            scope: "admin",
            created_at_ms: "nope",
          },
        ],
      },
    }),
  });
  const server = createMcpDemoServer({
    overlay: loadOverlay(storage).overlay,
    storage,
  });
  const settings = server.settings();
  assert.equal(settings.enabled, false);
  assert.equal(settings.privacy_accepted, false);
  assert.deepEqual(server.tokens(), { tokens: [] });
});

test("the api boundary enforces the consent gate and the full token flow", async () => {
  // Fresh engine state: no demo API call happened yet in this file.
  const initial = await api.mcpSettings();
  assert.equal(initial.enabled, false);
  assert.equal(initial.privacy_accepted, false);
  assert.equal(initial.tool_count, 23);
  assert.equal(initial.endpoint_url, "http://127.0.0.1:3210/mcp");
  assert.deepEqual(await api.mcpTokens(), { tokens: [] });

  await assert.rejects(
    api.saveMcpSettings({ enabled: true, accept_privacy: false }),
    PRIVACY_ENABLE_ERROR,
  );
  await assert.rejects(
    api.createMcpToken({
      name: "Agent",
      scope: "read",
      expires_in_days: null,
    }),
    PRIVACY_TOKEN_ERROR,
  );

  const enabled = await api.saveMcpSettings({
    enabled: true,
    accept_privacy: true,
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.privacy_accepted, true);

  const created = await api.createMcpToken({
    name: "Demo agent",
    scope: "read_write",
    expires_in_days: 30,
  });
  assert.match(created.token, /^scrobbl_mcp_demo_[0-9a-f]{64}$/);
  assert.equal(created.summary.scope, "read_write");

  const listed = await api.mcpTokens();
  assert.equal(listed.tokens.length, 1);
  assert.ok(!JSON.stringify(listed).includes(created.token));

  const revoked = await api.revokeMcpToken(created.summary.id);
  assert.deepEqual(revoked, { revoked: true });
  assert.deepEqual(await api.mcpTokens(), { tokens: [] });
  assert.equal((await api.mcpSettings()).active_tokens, 0);
});