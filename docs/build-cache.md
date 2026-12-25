# Build Cache and Artifact Management

This guide describes the Cargo profile configuration, build-cache reuse across development, tests, and Docker, and artifact disk-space management in `scrobbl-rs`.

## Development (`dev`) and test profiles

`Cargo.toml` explicitly configures the `dev` profile:

```toml
[profile.dev]
debug = 0
incremental = true
```

### Why `debug = 0`

- By default, Cargo generates full debug symbol tables (`debug = 2` / DWARF / PDB / dSYM). In projects with large async and cryptographic dependency trees (Tokio, Axum, SQLx, Ring), this produces tens of thousands of intermediate object files (`.o`) and large test binaries (20–50 MiB each), significantly slowing down linking and filling disk space.
- With `debug = 0` (debug symbols disabled), compilation and linking are significantly faster and artifact size in `target/debug` drops by roughly 80–90%.
- `incremental = true` preserves incremental compilation history so Cargo and `rustc` only recompile modified functions and modules.

### Inheritance in tests (`profile.test`)

Under Cargo's rules, the `test` profile inherits directly from the `dev` profile. As a result:
- `cargo test` automatically inherits `debug = 0` and `incremental = true` without duplicating settings in the manifest.
- Test binaries benefit from the same faster linking and smaller disk footprint.

### How to temporarily re-enable debug information

When investigating a crash or running a debugger (LLDB/GDB) with full stack traces and symbols:

1. **Via Cargo environment variables (recommended, no file edits):**
   ```sh
   # For dev builds and runs:
   CARGO_PROFILE_DEV_DEBUG=2 cargo build --locked

   # For running tests:
   CARGO_PROFILE_TEST_DEBUG=2 cargo test --locked --test archive
   ```
2. **Via rustc flags:**
   ```sh
   RUSTFLAGS="-C debuginfo=2" cargo test --locked
   ```
3. **Via Cargo's `--config` option:**
   ```sh
   cargo build --locked --config 'profile.dev.debug=2'
   ```

> [!WARNING]
> Changing profile settings or debug flags alters the compiler fingerprint for the affected crates. Switching between `debug = 0` and `debug = 2` requires Cargo to recompile the affected crates with the new flags.

### Release profile (`release`)

The `release` profile keeps standard optimizations (`opt-level = 3`, `debug = 0`, standard LTO/strip linking) for maximum production performance.

---

## Persistent cache and `CARGO_TARGET_DIR`

Local checks, development, and test suites reuse compatible artifacts stored in the target directory.

All helper scripts and test suites respect the `CARGO_TARGET_DIR` environment variable:
- `scripts/e2e-server.cjs` (resolves the binary path and invokes `cargo build`)
- `scripts/package-distribution.py` (determines the default distribution output directory)
- `scripts/verify-spotify-archive.py` (determines the default binary for verification)
- `tests/*.spec.cjs` (resolve the `scrobbl-rs` executable respecting `CARGO_TARGET_DIR`)

If `CARGO_TARGET_DIR` is unset, it defaults to `target/` at the repository root.

### Best practices

- **Do not run automatic `cargo clean` commands:** wiping the cache deletes compiled dependencies and forces everything to be rebuilt from scratch.
- **Avoid throwaway target directories:** creating an isolated target directory per command duplicates disk usage and defeats caching.
- **Keep application data separate from build artifacts:** `SCROBBL_DATA_DIR` (test databases and temporary files) lives in isolated paths (`tmpdir`) and is cleaned up when tests finish, while `CARGO_TARGET_DIR` remains intact and persistent.

---

## Starting E2E tests (`scripts/e2e-server.cjs`)

In end-to-end checks, the mere existence of an executable at `target/debug/scrobbl-rs` does not guarantee that it matches the current sources.

`scripts/e2e-server.cjs`:
1. Invokes `cargo build --locked --bin scrobbl-rs`.
2. Delegates artifact freshness checks to Cargo:
   - If sources have not changed, Cargo finishes in fractions of a second (~0.1–0.2 s) without recompiling anything.
   - If a source file changed, Cargo incrementally recompiles only the modified code before startup.
3. Launches the resulting binary directly from `CARGO_TARGET_DIR`, ensuring proper signal handling (`SIGTERM`/`SIGINT`) and clean shutdown.
4. Removes the temporary `SCROBBL_DATA_DIR` directory on exit without touching the Cargo build cache.

---

## Dependency reuse in Docker (BuildKit)

The `Dockerfile` uses BuildKit cache mounts (`# syntax=docker/dockerfile:1`):

```dockerfile
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/work/target \
    cargo build --locked --release && \
    mkdir -p /artifacts && \
    cp /work/target/release/scrobbl-rs /artifacts/scrobbl-rs
```

### Mechanism and guarantees

1. **Cache mounts:** The Cargo registry, Git checkouts, and `/work/target` are mounted as persistent caches. When a commit only changes files under `src/`, Cargo reuses already-compiled dependency crates, cutting build times from minutes to a few seconds.
2. **Persistent copy before `RUN` completes:** Because cache mounts exist only for the duration of the `RUN` instruction, the compiled binary is copied to `/artifacts/scrobbl-rs` before the command finishes. The `runtime` stage then retrieves it via `COPY --from=build /artifacts/scrobbl-rs /usr/local/bin/scrobbl-rs`.
3. **Integrity and traceability:**
   - `VCS_REF` and `SCROBBL_BUILD_REF` are faithfully preserved in OCI labels and the binary.
   - `cargo vendor` and `package-distribution.py` produce the complete bundle of licenses, corresponding sources, and distribution metadata.
   - Runtime volumes and database files remain completely untouched.

---

## Space/time tradeoff and cleaning stale artifacts

### The cache tradeoff

- **Benefit:** Keeping the Cargo cache avoids recompiling 200+ dependencies and delivers near-instant build/test cycles (~0.1 s no-op, ~1 s incremental app changes).
- **Cost:** Cargo naturally accumulates artifacts under `target/debug/deps` and `.fingerprint` across commits and compiler-flag changes.

### Targeted cleanup of stale artifacts

If disk space requires trimming artifacts accumulated over time:

- **Do not delete the entire `target` directory:** wiping the whole directory destroys compiled dependencies.
- **Remove only the local package artifacts:**
  ```sh
  cargo clean -p scrobbl-rs
  ```
  This removes historical test binaries and intermediate objects built for `scrobbl-rs`, freeing several gigabytes of stale space while **preserving all compiled third-party libraries**. The next rebuild takes only a few seconds.
- **Do not touch application data:** `data/archive.db`, `data/private/auth.db`, and Docker volumes must never be included in build cleanup operations.
