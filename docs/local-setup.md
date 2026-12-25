# Local Setup

The archive foundations require Rust 1.94 or later and a fresh data directory separate from the prototype. Startup rejects `scrobbl.db` without opening it. On PowerShell, for example:

```powershell
$env:SCROBBL_DATA_DIR = ".\data-foundations"
cargo run --locked
```

Re-import your history into the new installation. The music archive and secrets are separated into `archive.db` and `private/auth.db`; keep the entire directory private. Technical details are documented in [archive-foundations.md](archive-foundations.md).

From the project directory:

```sh
./scripts/run-local.sh
```

Open **http://127.0.0.1:3210**. Create an owner username and a unique password of at least 8 characters containing a letter, a number, and a special character, without sequences or repetitions and distinct from the username.
Existing installations prompt you to choose a username after signing in with the existing password.
Docker is not required. The Rust process must stay running to collect listens; you may close the browser tab. Press Ctrl+C to stop it, then restart with the same command. Data remains in `data/`.

## Connect Spotify

1. Open **Settings** in the app: it provides the setup flow and the callback URL to copy.
2. Go to <https://developer.spotify.com/dashboard> with your Premium account and create an app named **scrobbl.rs**, selecting **Web API** if prompted.
3. Register the exact callback URL `http://127.0.0.1:3210/auth/spotify/callback`.
4. Save and copy **Client ID** and **Client Secret** into the local scrobbl.rs form. Do not share the secret in chat. If the listening account differs from the account that owns the app, add it under **Users Management**.
5. Click **Save Spotify app**, then **Connect Spotify**, and authorize access in the browser.
6. Confirm **Connected** and the last successful sync; play some music and check **Overview** and **Listening history**.

The browser page and the server must run on the same computer for this local callback.
If you change the port via `.env`, register the new callback displayed by the app in Spotify.
Token renewal is automatic. The full guide and official references are in [spotify-setup.md](spotify-setup.md).

## Import History

Request **Extended streaming history** in your Spotify privacy settings. On the **Import history** page, select the full ZIP archive or individual JSON files directly. Configured limits are shown before upload: the initial default is 256 MiB uploaded and 1 GiB uncompressed.
Wait for upload confirmation; after that you may close the page. Processing continues on the server and resumes after a restart. Inventory, errors, and results remain available in **Activities**, even after a network error. You can retry the job or re-upload files without duplicating listens.
See [Spotify import limits and verification](spotify-import.md).

Imported listens under 30 seconds remain in history but do not count toward statistics.
API durations are estimated; imports preserve actual duration. Reliable matches within 2 seconds on the same Spotify URI are merged while preserving both sources. Timestamp behavior for your own account should still be verified against real data.

The final check is: connect Spotify, listen with the browser closed, reopen and verify the listens, restart the service, and confirm that data and authorization persist. Automated tests use temporary archives and simulated Spotify responses without touching your account.
