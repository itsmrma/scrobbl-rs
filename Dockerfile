# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1 AS frontend
WORKDIR /work
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts
COPY frontend ./frontend
COPY vite.config.mts ./
COPY scripts/lint-frontend.cjs ./scripts/lint-frontend.cjs
COPY scripts/frontend-notices.cjs ./scripts/frontend-notices.cjs
COPY scripts/verify-no-demo-leak.cjs ./scripts/verify-no-demo-leak.cjs
RUN npm run build

FROM rust:1.100.1-bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85 AS build
# python3 packages distribution notices and corresponding sources.
RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 \
    && rm -rf /var/lib/apt/lists/* && rustup component add rust-docs
WORKDIR /work
COPY . .
COPY --from=frontend /work/static/dist ./static/dist
COPY --from=frontend /work/node_modules ./node_modules
ARG VCS_REF=unknown
ENV SCROBBL_BUILD_REF=$VCS_REF
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/work/target \
    cargo build --locked --release && \
    mkdir -p /artifacts && \
    cp /work/target/release/scrobbl-rs /artifacts/scrobbl-rs
# Keep exact dependency source, native licenses and build inputs alongside every binary.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    mkdir -p .cargo && cargo vendor --locked vendor > .cargo/config.toml
RUN python3 scripts/package-distribution.py --revision "$VCS_REF" --output /distribution

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/* \
    && groupadd --gid 10001 scrobbl && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin scrobbl \
    && install -d -o 10001 -g 10001 -m 0700 /data
WORKDIR /app
COPY --from=build /artifacts/scrobbl-rs /usr/local/bin/scrobbl-rs
COPY --from=build /distribution /usr/share/scrobbl-rs
# Debian preserves installed system-library copyright/license files here.
RUN dpkg-query -W -f='${Package}\t${Version}\n' > /usr/share/scrobbl-rs/system-packages.tsv \
    && mkdir /usr/share/scrobbl-rs/system-licenses \
    && cp -a /usr/share/doc/. /usr/share/scrobbl-rs/system-licenses/
ARG VCS_REF=unknown
ARG VERSION=development
LABEL org.opencontainers.image.source="https://github.com/itsmrma/scrobbl-rs" \
      org.opencontainers.image.revision="$VCS_REF" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.licenses="GPL-3.0-or-later" \
      org.opencontainers.image.title="scrobbl.rs"
ENV SCROBBL_BIND=0.0.0.0 SCROBBL_PORT=3210 SCROBBL_DATA_DIR=/data \
    SCROBBL_EXTERNAL_ORIGIN=http://127.0.0.1:3210 MALLOC_ARENA_MAX=2 \
    SQLITE_TMPDIR=/data/tmp
USER 10001:10001
EXPOSE 3210
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD ["/usr/local/bin/scrobbl-rs", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/scrobbl-rs"]
