# Guida alla Sicurezza e Architettura Anti-Slop per Agenti

Questo documento definisce le garanzie di sicurezza di **scrobbl.rs** e i vincoli architetturali deterministici che ogni agente e sviluppatore **deve** rispettare prima di modificare o aggiungere funzionalità.

Nessuna modifica può aggirare questi confini (nessun `#[allow(...)]` ingiustificato, nessun accesso diretto ai file DB al di fuori dei moduli preposti, nessuna chiamata HTTP o SQL non filtrata).

---

## 1. Superficie di attacco e invarianti di sicurezza

### 1.1 Server MCP (`/mcp`) e Consenso Privacy
- **Disabilitato di default con consenso esplicito:** Il server MCP Streamable HTTP (`2025-03-26`, JSON-RPC 2.0) su `/mcp` rifiuta ogni richiesta finché il proprietario non accetta esplicitamente l'informativa sulla privacy (`MCP_PRIVACY_VERSION = "2026-12"`) in **Settings → MCP server**. Sia `POST /api/v1/mcp/settings` (con `enabled: true`) sia `POST /api/v1/mcp/tokens` rifiutano con `400 Bad Request` in assenza di consenso.
- **Separazione autenticazione e scope:** `/mcp` accetta **solo** `Authorization: Bearer <token>` (mai i cookie di sessione web). I token (`scrobbl_mcp_<64-hex>`) sono mostrati una sola volta e salvati esclusivamente come digest SHA-256 in `data/private/auth.db` (`mcp_tokens`). I token `read` vedono ed eseguono solo i 20 tool di sola lettura; i token `read_write` aggiungono i 3 tool reversibili di cura/sync (`set_entity_rating`, `set_local_name`, `trigger_spotify_sync`).
- **Superficie ristretta e rate limit:** Body limit `64 KiB`, batch massimo `20`, max `32` token, max `128` sessioni in memoria (`24h` TTL), rate limit `20/min` sui fallimenti di autenticazione e `120/min` per token. Nessun SQL arbitrario, nessun accesso a `private/auth.db` e nessuna azione distruttiva/amministrativa.

### 1.2 Isolamento HTTP non-MCP
- Su tutte le route diverse da `/mcp` (`/api/*`, `/auth/*`, SPA), la presenza dell'header `Authorization` resta rifiutata incondizionatamente con `403 Forbidden`.
- Durante il pre-boot (`src/boot.rs`), `/mcp` restituisce `503 Service Unavailable` con `Retry-After: 1`.

### 1.3 HTTP, Autenticazione, CSRF e Ordinamento dei Lock (`src/web.rs`, `src/auth.rs`, `src/account.rs`, `src/boot.rs`)
- **Ordine dei controlli nel middleware `security` (`src/web.rs`)**:
  1. Per `/mcp`: valida `Host`, valida `Origin` se presente, blocca se `recovery.pending`, poi delega Bearer auth, consenso privacy, rate limit e `storage.requests.read()` a `src/mcp/protocol.rs`.
  2. Per tutte le altre route: blocca `Authorization` (`403 Forbidden`), verifica rigorosa di header `Host` (e `Origin` sulle mutazioni), poi verifica sessione + CSRF (`auth::require_write`) **prima** di acquisire il lock globale delle richieste (`storage.requests`).
- **Sessioni e password**:
  - Tentativi di login/setup e cambi password usano secchielli di rate-limiting indipendenti (`auth_attempts` e `password_attempts` in `AppState`).
  - Lookup sessione su **tutti** gli header `Cookie` della richiesta (`session_cookies`), confronto CSRF constant-time, cap a 64 sessioni attive per utente.
- **Intestazioni di sicurezza**:
  - Ogni risposta HTTP — incluse quelle di errore e le pagine di avvio pre-boot in `src/boot.rs` — applica `Content-Security-Policy` (con `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin-allow-popups` (`unsafe-none` sulle sole route di rientro popup OAuth `/auth/spotify/callback` e `/spotify/connect-result/*`), `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy` restrittiva (`camera=(), microphone=(), geolocation=()`) e `Strict-Transport-Security` quando in HTTPS (`secure_cookies`).
  - Nessun inline handler HTML (`onclick="..."`) né messaggi di errore raw con dettagli interni di sistema all'avvio (`src/main.rs`).

### 1.4 Rete in uscita & Anti-SSRF (`src/artwork_http.rs`, `src/artwork_sources.rs`)
- Nessuna chiamata HTTP esterna usa la risoluzione DNS di sistema non filtrata o redirect illimitati: `PublicResolver` valida gli indirizzi IP pubblici, limita i redirect, impone timeout espliciti e applica rate limit **prima** di risolvere il DNS su host remoti.
- Testi/crediti raccolti da fonti terze vengono normalizzati lato server (`strip_html_tags` + decodifica entità in `src/artwork_sources.rs`) e lato client (`plainCredit` in `frontend/src/image-credit.tsx`).

### 1.5 Backup e Restore (`src/recovery.rs`)
- I token MCP (`mcp_tokens` in `private/auth.db`) non vengono inclusi nei backup portatili né negli export.
- Durante la preparazione e validazione del restore (`sanitized_manifest`, `prepare_restore_job`), sia le chiavi legacy AI (`ai_*`) sia le impostazioni MCP (`mcp_enabled`, `mcp_privacy_accepted_version`, `mcp_privacy_accepted_at_ms`) vengono azzerate (`SCRUBBED_INTEGRATION_SETTINGS_SQL`) così che un'istanza ripristinata parta sempre con MCP disabilitato e richieda un nuovo consenso privacy.

---

## 2. Punti Critici Anti-Slop e Blocchi Deterministici

Questa sezione documenta le 5 aree della codebase in cui un'ambiguità architetturale indurrebbe facilmente un agente AI a introdurre bug, workaround o codice fragile ("slop"), e mostra la regola deterministica che lo vieta in locale e in CI.

### 2.1 Uso di `.unwrap()` in produzione e slicing diretto dei byte su UTF-8

- **La Nuance / Il Rischio:**
  In diverse aree di test del repository (`src/activities.rs`, `src/artwork.rs`, `tests/*.rs`) gli agenti vedono un uso intenso di `.unwrap()`. Questo porta facilmente l'agente a copiare `.unwrap()` o slicing diretto `&s[a..b]` anche nel codice di produzione (es. parsing HTTP, mutex lock, parsing header UTF-8 in `src/auth.rs`, analisi lessicale di query). Su nomi di brani o artisti con caratteri multi-byte UTF-8 (es. `Björk`, giapponese, emoji) o input HTTP anomali, `.unwrap()` o un indice byte non allineato provoca un **panic istantaneo del thread/server (DoS)**.

- **La Soluzione Architetturale (API / Astrazione):**
  - Usare sempre propagazione strutturata con `?` / `AppError`, `.ok_or_else(...)` o `.unwrap_or_default()`.
  - Per i `std::sync::Mutex` in memoria, usare `.unwrap_or_else(|e| e.into_inner())` o gestire il `LockResult`.
  - Per scansioni lessicali o troncamenti su testo (parser/nomi), operare esclusivamente tramite `char_indices()`, `.chars()`, `.starts_with(...)` o `.floor_char_boundary(...)`, mai con indici byte calcolati manualmente.

- **Blocco Deterministico (Regola Linter):**
  In `Cargo.toml` e `clippy.toml`:
  ```toml
  # Cargo.toml
  [lints.clippy]
  unwrap_used = "deny"
  fallible_impl_from = "deny"

  # clippy.toml
  allow-unwrap-in-tests = true
  ```
  Il check CI esegue `cargo clippy --locked --all-targets -- -D warnings`. Qualsiasi `.unwrap()` in codice di produzione fallisce deterministicamente la build segnalando `clippy::unwrap_used`.

---

### 2.2 Aperture SQLite ad-hoc (`Connection::open*`) fuori dai boundary di Storage

- **La Nuance / Il Rischio:**
  La dipendenza `rusqlite` è esposta nel crate perché i moduli di ingestion e manutenzione (`src/ingest.rs`, `src/imports_admin.rs`, `src/name_groups.rs`) ne hanno bisogno a basso livello. Un agente che deve leggere un'informazione veloce potrebbe essere tentato di chiamare `rusqlite::Connection::open(path)` o `Connection::open_with_flags(...)` direttamente in un handler web o in un helper, creando connessioni prive dei flag di difesa (`SQLITE_OPEN_READ_ONLY`, `query_only = ON`, `trusted_schema = OFF`, `DEFENSIVE`, disabilitazione `load_extension`) o accedendo al DB sbagliato senza passare per il pool principale.

- **La Soluzione Architetturale (API / Astrazione):**
  - Per il database principale dell'archivio (`archive.db`) e dell'autenticazione (`auth.db`), usare **sempre** il layer asincrono e i pool gestiti da `src/storage.rs` / `AppState`.
  - Non aprire mai connessioni `rusqlite` ad-hoc fuori dai seam approvati.

- **Blocco Deterministico (Regola Linter):**
  In `Cargo.toml` (`disallowed_methods = "deny"`) e `clippy.toml`:
  ```toml
  disallowed-methods = [
    { path = "rusqlite::Connection::open", reason = "Use crate::storage::open(...) or annotate the approved seam directly; never open ad-hoc SQLite connections without security PRAGMAs." },
    { path = "rusqlite::Connection::open_with_flags", reason = "Use crate::storage::open(...) or annotate the approved seam directly; never open ad-hoc SQLite connections without security PRAGMAs." },
  ]
  ```
  Solo gli ingressi infrastrutturali verificati possono annotare esplicitamente `#[expect(clippy::disallowed_methods)]`.

---

### 2.3 Client HTTP in uscita non configurati (`reqwest::Client::new` / `reqwest::get`)

- **La Nuance / Il Rischio:**
  Aggiungere una chiamata HTTP esterna con `reqwest::get(url)` o `reqwest::Client::new()` (come accadeva nell'healthcheck CLI o in nuovi fetcher) è un pattern rapidissimo per un agente, ma disabilita silenziosamente la protezione da SSRF (`PublicResolver`), lascia attivi eventuali proxy di sistema imprevisti, segue redirect verso `file://` o reti private (`127.0.0.1`, `169.254.169.254`, RFC 1918) e non imposta timeout su connessione e lettura bloccando i worker Tokio.

- **La Soluzione Architetturale (API / Astrazione):**
  - Per fetch verso servizi/URL terzi, passare attraverso il client condiviso e protetto da DNS pinning in `src/artwork_http.rs` (o estenderne il builder con `PublicResolver`).
  - Per client locali strettamente necessari (es. loopback `--healthcheck` in `src/main.rs`), usare sempre `reqwest::Client::builder()` impostando esplicitamente `.no_proxy()`, `.timeout(...)`, `.connect_timeout(...)` e `.redirect(reqwest::redirect::Policy::none())` (o policy custom validata).

- **Blocco Deterministico (Regola Linter):**
  In `clippy.toml`:
  ```toml
  disallowed-methods = [
    { path = "reqwest::Client::new", reason = "Use reqwest::Client::builder() with explicit .timeout(...), .connect_timeout(...), .no_proxy(), and redirect / SSRF validation (see src/artwork_http.rs)." },
    { path = "reqwest::get", reason = "Never use unconfigured reqwest::get; build an explicit reqwest::Client with timeouts, redirect limits, and .no_proxy()." },
  ]
  ```

---

### 2.4 Chiamate `fetch()` sparse e sink DOM non sicuri nei componenti React (`frontend/src/*`)

- **La Nuance / Il Rischio:**
  Nei componenti React/TS (`frontend/src/lifecycle-screen.tsx`, `frontend/src/main.tsx`, `frontend/src/image-credit.tsx`), in passato erano presenti chiamate `fetch("/api/boot-status")` dirette e manipolazioni DOM tramite `template.innerHTML = value`. Quando un agente crea una nuova schermata o un widget, tende a replicare `fetch(...)` dentro `useEffect` (saltando l'invio automatico dell'header `X-CSRF-Token`, la gestione uniforme di sessione scaduta `SessionExpired` e l'abort su smontaggio) oppure a usare `.innerHTML` / `dangerouslySetInnerHTML` per "riulire" stringhe provenienti da terze parti, esponendo la UI a XSS e DOM clobbering.

- **La Soluzione Architetturale (API / Astrazione):**
  - Ogni richiesta HTTP verso il backend deve passare attraverso una funzione tipizzata in [`frontend/src/api.ts`](../../frontend/src/api.ts) (`api.bootStatus()`, `request`, `post`).
  - Il testo proveniente da metadati esterni va sanificato con helper puri su stringa come `plainCredit()` in [`frontend/src/image-credit.tsx`](../../frontend/src/image-credit.tsx) e gli `<a href>` esterni vanno sempre filtrati tramite `safeExternalUrl()` in [`frontend/src/ui.tsx`](../../frontend/src/ui.tsx) (ammessi solo `http:` e `https:`).
  - Upload e link interni devono validare rispettivamente MIME/dimensione (`frontend/src/music-edit.tsx`) e path relativo sicuro senza protocolli/`//` (`frontend/src/navigation.tsx`).

- **Blocco Deterministico (Regola Linter):**
  In [`scripts/lint-frontend.cjs`](../../scripts/lint-frontend.cjs) (invocato da `npm run lint:web`, `npm run build` e dalla job Browser in `.github/workflows/checks.yml`):
  - `[no-raw-fetch]` blocca ogni `\bfetch\s*\(` al di fuori di `frontend/src/api.ts`.
  - `[no-unsafe-dom-sink]` blocca `.innerHTML`, `.outerHTML`, `insertAdjacentHTML(`, `dangerouslySetInnerHTML` ed `eval(`.

---

### 2.5 Indicizzazione diretta `MAP[key]` su lookup costanti in TypeScript (`Object.prototype` pollution / leak)

- **La Nuance / Il Rischio:**
  In TypeScript è naturale definire mappe costanti `const DEVICES: Record<string, string> = { ... }` (`frontend/src/ui.tsx`, `review.tsx`, `startup-screen.tsx`, `image-credit.tsx`, `mcp-settings.tsx`) e leggerle con `DEVICES[key] || fallback`. Ma se `key` arriva da un provider esterno, dal backend o da un campo DB (es. `provider = "constructor"` o `error_code = "toString"`), `DEVICES[key]` non è `undefined`: restituisce la funzione nativa di `Object.prototype`, che in JSX fa fallire il rendering o aggira i branch di fallback. Un problema analogo si verifica accedendo per indice a tuple/array come `WEEKDAYS[n]` senza bounds check.

- **La Soluzione Architetturale (API / Astrazione):**
  - Usare sempre `lookupRecord(MAP, key)` esportato da [`frontend/src/ui.tsx`](../../frontend/src/ui.tsx), che verifica `Object.hasOwn(map, key)` prima di leggere il valore.
  - Per array indicizzati da numeri (es. `WEEKDAYS` in [`frontend/src/activities.tsx`](../../frontend/src/activities.tsx)), usare `.at(index) ?? fallback`.

- **Blocco Deterministico (Regola Linter):**
  In [`scripts/lint-frontend.cjs`](../../scripts/lint-frontend.cjs), la regola `[no-unchecked-uppercase-map-index]` rifiuta qualsiasi accesso diretto `UPPER_CASE_NAME[...]` su tutti i file `frontend/src/**/*.{ts,tsx}`, istruendo l'agente a sostituirlo con `lookupRecord(NAME, key)` o `.at(index)`.

---

## 3. Checklist prima di ogni PR

1. **Server MCP & consenso privacy:** nessuna abilitazione MCP senza consenso esplicito, nessun fallback a cookie su `/mcp`, nessun header `Authorization` accettato fuori da `/mcp`, token salvati solo come SHA-256 in `private/auth.db` e scope verificato su ogni chiamata tool.
2. **Database & Rete:** zero `rusqlite::Connection::open*` fuori da Storage, zero `reqwest::Client::new`/`get`, zero accessi filesystem non validati (no symlink, path relativi confinati).
3. **Frontend & Validazioni:** zero `fetch()` fuori da `frontend/src/api.ts`, zero `.innerHTML`/`dangerouslySetInnerHTML`/`eval()`, tutti gli URL esterni passati da `safeExternalUrl()`, tutte le mappe `Record` lette con `lookupRecord()`.
4. **Verifiche locali obbligatorie prima del push:**
   ```sh
   npm run build
   cargo fmt --check
   cargo clippy --locked --all-targets -- -D warnings
   cargo test --locked --all-targets
   ```
