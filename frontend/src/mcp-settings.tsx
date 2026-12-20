import { useEffect, useState } from "react";
import type {
  McpScope,
  McpSettings,
  McpTokenSummary,
  Preferences,
} from "./generated";
import { api } from "./api";
import { Select } from "./select";
import {
  Button,
  CopyButton,
  ErrorText,
  Icon,
  Modal,
  SegmentedControl,
  date,
  lookupRecord,
  useToast,
} from "./ui";

const SCOPE_OPTIONS = [
  { value: "read" as const, label: "Read-only" },
  { value: "read_write" as const, label: "Read & curate" },
];

const SCOPE_LABELS: Record<string, string> = {
  read: "Read-only",
  read_write: "Read & curate",
};

const EXPIRY_OPTIONS: [string, string][] = [
  ["never", "Never expires"],
  ["30", "30 days"],
  ["90", "90 days"],
  ["365", "1 year"],
];

function PrivacyNoticeBody() {
  return (
    <div className="mcp-privacy-copy">
      <p>
        Enabling the MCP server lets external AI agents connect directly to this
        scrobbl.rs instance over HTTP using a personal Bearer access token.
      </p>
      <div className="notice notice-warning" role="note">
        <Icon>privacy_tip</Icon>
        <div className="notice-body">
          <strong>External &amp; cloud AI data flow</strong>
          <span>
            If you connect a cloud-hosted AI model (such as Claude, ChatGPT, or
            an API-backed coding agent), any listening history, artist/track
            names, rankings, patterns, ratings, and playback context returned by
            MCP tools will leave your server and be processed on that provider’s
            servers under their privacy policy.
          </span>
        </div>
      </div>
      <ul className="mcp-privacy-list">
        <li>
          <strong>What MCP can access:</strong> listening history, rankings,
          milestones, patterns, discoveries, ratings, local metadata names,
          playback context (device, country, skip/shuffle/offline flags),
          duplicate review queues, and background activity summaries.
        </li>
        <li>
          <strong>Optional curation scope:</strong> only tokens explicitly
          created with <em>Read &amp; curate</em> can change personal ratings,
          apply local display name corrections, or trigger a manual Spotify
          sync.
        </li>
        <li>
          <strong>What is never exposed:</strong> your owner password, web
          sessions, Spotify Client ID/Secret or OAuth tokens, MCP token hashes,
          or destructive admin actions (restore, reset, delete imports,
          restart/stop).
        </li>
        <li>
          <strong>How to stay private:</strong> keep scrobbl.rs on your LAN,
          VPN, or HTTPS reverse proxy, use <em>Read-only</em> tokens when
          possible, set token expirations, and revoke tokens you no longer use.
        </li>
      </ul>
    </div>
  );
}

export function McpSettingsSection({
  preferences,
}: {
  preferences: Preferences;
}) {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [tokens, setTokens] = useState<McpTokenSummary[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenScope, setTokenScope] = useState<McpScope>("read");
  const [tokenExpiry, setTokenExpiry] = useState("90");
  const [revealedToken, setRevealedToken] = useState<{
    name: string;
    token: string;
    scope: McpScope;
  } | null>(null);
  const toast = useToast();

  async function load() {
    setError("");
    const [nextSettings, tokenList] = await Promise.all([
      api.mcpSettings(),
      api.mcpTokens(),
    ]);
    setSettings(nextSettings);
    setTokens(tokenList.tokens);
  }

  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  async function toggleEnabled(nextEnabled: boolean, acceptPrivacy = false) {
    setBusy("toggle");
    setError("");
    try {
      const updated = await api.saveMcpSettings({
        enabled: nextEnabled,
        accept_privacy: acceptPrivacy,
      });
      setSettings(updated);
      setPrivacyModalOpen(false);
      setPrivacyChecked(false);
      toast(
        nextEnabled
          ? "MCP server enabled."
          : "MCP server disabled and active sessions closed.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function createToken() {
    if (!tokenName.trim()) return;
    setBusy("create");
    setError("");
    try {
      const expiresInDays =
        tokenExpiry === "never" ? null : Number(tokenExpiry);
      const created = await api.createMcpToken({
        name: tokenName.trim(),
        scope: tokenScope,
        expires_in_days: expiresInDays,
      });
      setRevealedToken({
        name: created.summary.name,
        token: created.token,
        scope: created.summary.scope,
      });
      setTokenName("");
      const [nextSettings, tokenList] = await Promise.all([
        api.mcpSettings(),
        api.mcpTokens(),
      ]);
      setSettings(nextSettings);
      setTokens(tokenList.tokens);
      toast("MCP access token created. Copy it now — it will not be shown again.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  async function revokeToken(id: string) {
    setBusy(id);
    setError("");
    try {
      await api.revokeMcpToken(id);
      const [nextSettings, tokenList] = await Promise.all([
        api.mcpSettings(),
        api.mcpTokens(),
      ]);
      setSettings(nextSettings);
      setTokens(tokenList.tokens);
      toast("MCP access token revoked.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy("");
    }
  }

  if (!settings) {
    return (
      <div className="mcp-settings">
        {error ? (
          <ErrorText>{error}</ErrorText>
        ) : (
          <div className="panel padded mcp-loading-panel" role="status">
            <span className="spinner-dot spinner-sm" aria-hidden="true" />
            <span>Loading MCP server settings…</span>
          </div>
        )}
      </div>
    );
  }

  const endpoint = settings.endpoint_url;
  const claudeCommand = `claude mcp add --transport http scrobbl ${endpoint} --header "Authorization: Bearer YOUR_TOKEN"`;
  const jsonConfig = JSON.stringify(
    {
      mcpServers: {
        scrobbl: {
          url: endpoint,
          headers: {
            Authorization: "Bearer YOUR_TOKEN",
          },
        },
      },
    },
    null,
    2,
  );
  const isLoopback =
    endpoint.startsWith("http://127.0.0.1") ||
    endpoint.startsWith("http://[::1]");

  return (
    <div className="mcp-settings">
      <article className="panel padded settings-form">
        <div className="panel-title">
          <h2>MCP server</h2>
          <div className="mcp-badges">
            <span
              className={`mcp-badge ${settings.enabled ? "mcp-badge-active" : "mcp-badge-muted"}`}
            >
              {settings.enabled ? "Enabled" : "Disabled"}
            </span>
            <span className="mcp-badge">
              {settings.tool_count} tools · {settings.resource_count} resources ·{" "}
              {settings.prompt_count} prompts
            </span>
          </div>
        </div>
        <p>
          Connect external AI agents (such as Claude Code, Claude Desktop,
          Cursor, or local MCP clients) to query and optionally curate your
          listening archive over Streamable HTTP.
        </p>
        <p className="field-hint">
          Disabled by default. You must review and accept the privacy notice
          before enabling the server or creating access tokens.
        </p>
        {settings.privacy_accepted && settings.privacy_accepted_at_ms && (
          <p className="field-hint mcp-consent-record">
            <Icon>verified_user</Icon>
            Privacy notice (v{settings.privacy_version}) accepted on{" "}
            {date(settings.privacy_accepted_at_ms, preferences)}.
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        <div className="mcp-actions">
          {settings.enabled ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy === "toggle"}
              onClick={() => void toggleEnabled(false)}
            >
              {busy === "toggle" ? (
                <span className="spinner-dot spinner-sm" aria-hidden="true" />
              ) : (
                <Icon>power_settings_new</Icon>
              )}
              {busy === "toggle" ? "Disabling…" : "Disable MCP server"}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              disabled={busy === "toggle"}
              onClick={() => {
                if (settings.privacy_accepted) {
                  void toggleEnabled(true);
                } else {
                  setPrivacyChecked(false);
                  setPrivacyModalOpen(true);
                }
              }}
            >
              {busy === "toggle" ? (
                <span className="spinner-dot spinner-sm" aria-hidden="true" />
              ) : (
                <Icon>hub</Icon>
              )}
              {busy === "toggle" ? "Enabling…" : "Enable MCP server"}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setPrivacyChecked(false);
              setPrivacyModalOpen(true);
            }}
          >
            <Icon>privacy_tip</Icon>
            Review privacy notice
          </Button>
        </div>
      </article>

      {settings.privacy_accepted && (
        <>
          <article className="panel padded settings-form">
            <h2>Connection details</h2>
            <p>
              Point any Streamable HTTP MCP client to this endpoint and include
              an active Bearer token in the <code>Authorization</code> header.
            </p>
            <div className="mcp-endpoint-row">
              <code className="mcp-endpoint-url">{endpoint}</code>
              <CopyButton value={endpoint}>Copy URL</CopyButton>
            </div>
            {!isLoopback && endpoint.startsWith("http://") && (
              <div className="notice notice-warning" role="status">
                <Icon>lock_open</Icon>
                <div className="notice-body">
                  <strong>Plain HTTP detected</strong>
                  <span>
                    Configure HTTPS via a reverse proxy before sending MCP
                    Bearer tokens across a LAN or VPN.
                  </span>
                </div>
              </div>
            )}
            <details className="mcp-guide">
              <summary>
                <span>Client configuration examples</span>
                <Icon>expand_more</Icon>
              </summary>
              <div className="mcp-snippets">
                <div className="mcp-snippet">
                  <div className="mcp-snippet-head">
                    <strong>Claude Code</strong>
                    <CopyButton value={claudeCommand}>Copy</CopyButton>
                  </div>
                  <pre className="mcp-code">
                    <code>{claudeCommand}</code>
                  </pre>
                </div>
                <div className="mcp-snippet">
                  <div className="mcp-snippet-head">
                    <strong>Cursor / generic Streamable HTTP MCP JSON</strong>
                    <CopyButton value={jsonConfig}>Copy</CopyButton>
                  </div>
                  <pre className="mcp-code">
                    <code>{jsonConfig}</code>
                  </pre>
                </div>
              </div>
            </details>
          </article>

          <article className="panel padded settings-form">
            <div className="panel-title">
              <h2>Access tokens</h2>
              <span className="field-hint tabular-nums">
                {settings.active_tokens} active
              </span>
            </div>
            <p>
              Tokens are stored only as SHA-256 hashes in your private
              authentication database and are never included in portable
              backups. Each plaintext token is shown once upon creation.
            </p>

            {revealedToken && (
              <div className="notice notice-info mcp-reveal" role="status">
                <Icon>key</Icon>
                <div className="notice-body">
                  <strong>
                    Save your new token “{revealedToken.name}” now
                  </strong>
                  <span>
                    Scope:{" "}
                    {lookupRecord(SCOPE_LABELS, revealedToken.scope) ??
                      revealedToken.scope}
                    . This secret will not be shown again.
                  </span>
                  <div className="mcp-endpoint-row">
                    <code className="mcp-endpoint-url">
                      {revealedToken.token}
                    </code>
                    <CopyButton value={revealedToken.token}>
                      Copy token
                    </CopyButton>
                  </div>
                </div>
              </div>
            )}

            <form
              className="mcp-token-form"
              onSubmit={(event) => {
                event.preventDefault();
                void createToken();
              }}
            >
              <label>
                Token name
                <input
                  value={tokenName}
                  onChange={(event) => setTokenName(event.target.value)}
                  placeholder="e.g. Claude Code (laptop)"
                  maxLength={80}
                  required
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <div className="mcp-scope-row">
                <span className="mcp-scope-label">Permissions</span>
                <SegmentedControl
                  ariaLabel="Token permissions"
                  value={tokenScope}
                  onChange={(next) => setTokenScope(next)}
                  options={SCOPE_OPTIONS}
                />
                <small className="field-hint">
                  {tokenScope === "read"
                    ? `Can call all ${settings.read_tool_count} read-only tools, read resources, and use prompts.`
                    : `Adds ${settings.write_tool_count} curation tools: set ratings, set local names, and trigger Spotify sync.`}
                </small>
              </div>
              <label>
                Expiration
                <Select
                  aria-label="Token expiration"
                  value={tokenExpiry}
                  onChange={setTokenExpiry}
                >
                  {EXPIRY_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="mcp-actions">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy === "create" || !tokenName.trim()}
                >
                  {busy === "create" ? (
                    <span
                      className="spinner-dot spinner-sm"
                      aria-hidden="true"
                    />
                  ) : (
                    <Icon>add</Icon>
                  )}
                  {busy === "create" ? "Creating…" : "Create token"}
                </Button>
              </div>
            </form>

            {tokens.length > 0 ? (
              <ul className="mcp-token-list">
                {tokens.map((tok) => (
                  <li key={tok.id} className="mcp-token-item">
                    <div className="mcp-token-meta">
                      <div className="mcp-token-title">
                        <strong>{tok.name}</strong>
                        <span className="mcp-badge">
                          {lookupRecord(SCOPE_LABELS, tok.scope) ?? tok.scope}
                        </span>
                        {tok.expired && (
                          <span className="mcp-badge mcp-badge-danger">
                            Expired
                          </span>
                        )}
                      </div>
                      <p className="field-hint mcp-token-sub">
                        <code>{tok.prefix}…</code> · Created{" "}
                        {date(tok.created_at_ms, preferences)}
                        {tok.last_used_at_ms
                          ? ` · Last used ${date(tok.last_used_at_ms, preferences)}`
                          : " · Never used"}
                        {tok.expires_at_ms
                          ? ` · Expires ${date(tok.expires_at_ms, preferences)}`
                          : " · No expiry"}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={busy === tok.id}
                      onClick={() => void revokeToken(tok.id)}
                    >
                      {busy === tok.id ? (
                        <span
                          className="spinner-dot spinner-sm"
                          aria-hidden="true"
                        />
                      ) : (
                        <Icon>delete_outline</Icon>
                      )}
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-hint">No MCP access tokens created yet.</p>
            )}
          </article>
        </>
      )}

      {privacyModalOpen && (
        <Modal
          title="Enable MCP server — Privacy notice"
          close={() => {
            if (busy !== "toggle") setPrivacyModalOpen(false);
          }}
        >
          <PrivacyNoticeBody />
          {!settings.privacy_accepted && (
            <label className="mcp-consent-checkbox">
              <input
                type="checkbox"
                checked={privacyChecked}
                onChange={(event) => setPrivacyChecked(event.target.checked)}
              />
              <span>
                I understand that connected MCP agents can read my listening
                data and that tool results sent to cloud AI models will leave my
                server.
              </span>
            </label>
          )}
          <ErrorText>{error}</ErrorText>
          <div className="connection-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={busy === "toggle"}
              onClick={() => setPrivacyModalOpen(false)}
            >
              {settings.privacy_accepted ? "Close" : "Cancel"}
            </Button>
            {!settings.privacy_accepted && (
              <Button
                type="button"
                variant="primary"
                disabled={!privacyChecked || busy === "toggle"}
                onClick={() => void toggleEnabled(true, true)}
              >
                {busy === "toggle" ? (
                  <span className="spinner-dot spinner-sm" aria-hidden="true" />
                ) : (
                  <Icon>check</Icon>
                )}
                {busy === "toggle"
                  ? "Enabling…"
                  : "Accept & enable MCP server"}
              </Button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
