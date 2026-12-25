# Technical Evidence for Architectural Foundations

Research dated October 20, 2026 for [Quali scelte architetturali confermare per evolvere oltre il prototipo?](https://github.com/itsmrma/scrobbl-rs/issues/14). This file collects technical facts and inferences; requirements and owner decisions remain in the issues. No installation, load, backup, or certificate-renewal tests were executed on the server.

Time reference: the local checks in this research concern the
[prototype preceding the archive foundations](https://github.com/itsmrma/scrobbl-rs/commit/cef09db03267fe247606db0b9e6237501d1d305b).
References to the "current lockfile" and remaining checks describe that point in time;
the state of the subsequent implementation and local measurements are recorded in
[Archive foundations](../archive-foundations.md). This research remains a historical snapshot of the
evidence used for the decision, not a description of current dependencies.

Subsequent owner guidance: the product guide must remain generic with respect to host and reverse proxy. The TrueNAS/NPM facts reported below are evidence from the initial investigation, not a prescribed recipe or an approved proxy choice. See the [binding clarification](https://github.com/itsmrma/scrobbl-rs/issues/17#issuecomment-6300594367).

## SQLite: concurrency, storage, and version

- WAL allows concurrent reads alongside writes, with **a single writer**. Each read transaction keeps a stable snapshot. Long-running readers can prevent checkpoints from completing and cause the WAL to grow; WAL does not eliminate all `SQLITE_BUSY` cases. WAL requires the same host and does not support network filesystems. The `-wal` file is part of persistent state: separating it from the database can lose commits or corrupt the database. [SQLite, WAL, sections 1, 2.2, 4, 6, 9](https://www.sqlite.org/wal.html).
- The same documentation notes the WAL-reset bug: it affects multiple connections writing/checkpointing concurrently; fixed in **3.51.3** and later, with backports **3.44.6** and **3.50.7**. Checking the SQLx version alone is not sufficient. [SQLite, WAL, section 11](https://www.sqlite.org/wal.html#the_wal_reset_bug).
- Repeatable local evidence: `Cargo.lock` contains `sqlx 0.8.6` and `libsqlite3-sys 0.30.1`; `cargo tree --locked --offline -e features -i libsqlite3-sys` confirms `bundled` is enabled. In the crate header in the Cargo cache, `sqlite3/sqlite3.h`, `SQLITE_VERSION` is **3.46.0** and `SQLITE_VERSION_NUMBER` is **3046000**. The running binary was not compiled or queried. [Published crate header](https://docs.rs/crate/libsqlite3-sys/0.30.1/source/sqlite3/sqlite3.h), [SQLx v0.8.6, sqlite/bundled feature](https://github.com/launchbadge/sqlx/blob/v0.8.6/Cargo.toml).
- **Inference:** the bundled build matching the lockfile at the time does not include the cited fix. A WAL-based release requires a patched SQLite link, followed by checking `sqlite_version()` and `sqlite_source_id()` in the distributed artifact. Any decision to upgrade SQLx/linking is follow-up work outside this research.
- SQLx v0.8.6 exposes `journal_mode`, `synchronous`, `busy_timeout`, and read-only access. It does not implicitly enable WAL on normal connections; it enables foreign keys and sets a default busy timeout of five seconds. [SQLx v0.8.6 source, SqliteConnectOptions](https://github.com/launchbadge/sqlx/blob/v0.8.6/sqlx-sqlite/src/options/mod.rs).
- **Inference:** a write coordinator and short transactions are compatible with these constraints. Exports and long reads must be explicitly designed so they do not hold active snapshots indefinitely. No single source guarantees performance under the app's workload.

## Consistent backup and limits

- The Online Backup API produces a consistent copy of the active database, can advance incrementally, and limits locks to read intervals; errors and contention must be handled. It copies the entire database contents without applying application-level data filters. [SQLite Online Backup API](https://www.sqlite.org/backup.html).
- `VACUUM INTO` produces another database with the same logical contents and a consistent snapshot, removing remnants of deleted data and unused space. It is not incremental; an interruption can leave the output incomplete or corrupted. The destination path must be absent or an empty file. It may change ROWIDs without an explicit `INTEGER PRIMARY KEY`. [SQLite VACUUM](https://www.sqlite.org/lang_vacuum.html).
- Copying database files while transactions are active can mix states; raw copying and restoration must respect journals/WAL and active connections. Renaming or replacing a database still in use is another documented risk. [SQLite, How To Corrupt, sections 1.2 and 2.5](https://www.sqlite.org/howtocorrupt.html).
- **Inference:** none of these methods makes state across the database and external application files atomic. An app-defined consistent checkpoint is required. A physical copy of a database containing secrets retains them; excluding secrets requires a selective logical format or a sanitized copy before producing the final artifact. Deleting rows without clearing residual pages does not prove secrets are absent. These are consequences of the mechanisms above, not an approved backup format decision.

## TrueNAS 25.10 and local dataset

- Official documentation confirms **TrueNAS 25.10.7**, released September 2, 2026. The installed version is stated by the owner, not detected from the server. [25.10 release notes](https://www.truenas.com/docs/scale/25.10/gettingstarted/versionnotes/).
- TrueNAS 25.10 offers **Install via YAML** for Docker Compose applications. Host Path and ixVolume mount storage into containers via bind mounts; SMB is a distinct type. Host ports must be free and may differ from container ports. [TrueNAS 25.10, Custom App Screens](https://www.truenas.com/docs/scale/25.10/scaleuireference/apps/installcustomappscreens/).
- TrueNAS supports persistent Host Path datasets with appropriate ACLs/permissions; current Apps guidance prefers explicit datasets for permanent storage over ixVolume. [TrueNAS Apps, App Storage](https://apps.truenas.com/getting-started/app-storage/).
- A bind mount exposes a path from the Docker daemon host filesystem inside the container; it does not turn an underlying remote filesystem into a local one. [Docker, bind mounts](https://docs.docker.com/engine/storage/bind-mounts/).
- **Inference:** a local dataset on the TrueNAS host running the container can host SQLite; mounting a remote SMB/NFS share on the Docker host for the active database falls under the SQLite constraint. Actual mount type, permissions, and sync/locking semantics must be verified. Calling a path a "NAS dataset" neither proves nor disproves that it is local.

## Private HTTPS, DuckDNS, and proxy

- The verified Nginx Proxy Manager release is **v2.16.0**, published **September 24, 2026 at 09:59:08 UTC**. This is the provisional evidence baseline, not a version already installed or tested. The guide shows `jc21/nginx-proxy-manager:2.16.0`, volumes `/data` and `/etc/letsencrypt`, container ports 80/443, and admin port 81. [Release](https://github.com/NginxProxyManager/nginx-proxy-manager/releases/tag/v2.16.0), [official setup](https://nginxproxymanager.com/setup/).
- In tag v2.16.0, DuckDNS is registered as plugin `dns-duckdns`, package `certbot-dns-duckdns` with constraint `~=1.0`, credential `dns_duckdns_token`. Presence of the entry does not prove issuance or renewal on the server. [Tag provider manifest](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/v2.16.0/backend/certbot/dns-plugins.json).
- NPM installs the Certbot plugin for the chosen provider; documentation warns that maintenance and compatibility vary and that dependencies of different providers can conflict. [NPM, Certbot](https://nginxproxymanager.com/certbot/).
- DNS-01 proves domain control by publishing an `_acme-challenge` TXT record; it can issue certificates for web servers not exposed to the internet. It requires automatable DNS APIs, propagation, and appropriate credentials. HTTP-01, by contrast, requires port 80 reachable for validation. [Let's Encrypt, challenge types](https://letsencrypt.org/docs/challenge-types/).
- DuckDNS offers an HTTPS API for TXT records with an account token. The TXT record is shared across sub-subdomains of the DuckDNS name: independence of concurrent challenges under the same name must not be assumed. [DuckDNS API specification](https://www.duckdns.org/spec.jsp).
- AdGuard Home supports DNS rewrites from an exact name to an IP, as well as wildcards and CNAMEs. [AdGuard Home, configuration, rewrites](https://adguard-dns.io/kb/adguard-home/configuration/#filtering).
- The TrueNAS GUI defaults to ports **80/443** (configurable), so it may conflict with the standard NPM mapping. Actual ports were not detected. [TrueNAS 25.10, GUI settings](https://www.truenas.com/docs/scale/25.10/scaleuireference/systemsettings/generalsettingsscreens/#gui-settings-screen).
- **Inference, generic requirements to verify:** the proxy terminates TLS for the chosen name and forwards to the app over the private network. This requires a DNS name, a private address reachable by clients, an external HTTPS port, an internal destination, a trusted certificate with persistent renewal, outbound connectivity to ACME/DNS providers, and consistent origin/callback/trusted-header configuration. DNS-01 does not require router port forwarding. Any non-standard ports must appear in the external origin and callback. Actual ports and LAN/VPN reachability remain to be verified in the runtime environment; this research neither authorizes changing NAS configuration nor prescribes a proxy.

## Checks still missing

Remaining checks cover the patched SQLite artifact, load and checkpoints, backups with external files and excluded secrets, crash recovery, real mounts/ACLs, Compose on TrueNAS 25.10.7, port availability, exact-name resolution over LAN and VPN, DNS-01 issuance/renewal, and OAuth callbacks with the actual origin and port. These sources demonstrate available mechanisms; they are not evidence that scrobbl.rs has already implemented them.
