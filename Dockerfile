# syntax=docker/dockerfile:1.7

# ---------- lunar ----------
# The Lunar compiler (github.com/aag2807/lunar): the CLI compiles js/lunar to
# the Lua the browser runs, and lunar.wasm is the compiler /playground loads.
# Pinned to a commit on feat/wasm-playground; LUNAR_REF also takes a branch or
# tag. To build against a local checkout instead:
#   docker build --build-context lunar-src=../lunar .
ARG LUNAR_REPO=https://github.com/aag2807/lunar.git
ARG LUNAR_REF=8459f7300585c81e8a64d1dd72d17cffecd6db23

FROM golang:1.23-bookworm AS lunar-clone
ARG LUNAR_REPO
ARG LUNAR_REF
RUN git clone --filter=blob:none "$LUNAR_REPO" /src && cd /src \
 && (git checkout --detach "origin/$LUNAR_REF" 2>/dev/null || git checkout --detach "$LUNAR_REF")

# The sources at the root of a stage, so --build-context lunar-src=<dir> can
# stand in for it.
FROM scratch AS lunar-src
COPY --from=lunar-clone /src /

FROM golang:1.23-bookworm AS lunar
COPY --from=lunar-src / /lunar
WORKDIR /lunar
RUN make build-lunar wasm && ./dist/lunar --version

# ---------- build stage ----------
# Compiles the C server, runs webpack, then compiles the Lunar sources.
# node:20-bookworm-slim = Debian bookworm + Node 20. Bookworm's own nodejs
# package is v18, which is missing Array.prototype.toSorted that newer
# webpack plugins require.
FROM node:20-bookworm-slim AS build

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        build-essential \
        libcurl4-openssl-dev \
        libssl-dev \
        zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src

# Resolve npm deps in a separate layer so source edits don't bust the cache.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Project source. .dockerignore keeps node_modules / .env / build artifacts out.
COPY . .

# The Lunar compiler and its wasm build (scripts/build-lunar.mjs reads LUNAR_DIR).
COPY --from=lunar /lunar/dist /lunar/dist
ENV LUNAR_DIR=/lunar

# Commit shown by /api/status. .git is not in the build context, so the
# Makefile's own git lookup would say "dev"; `make docker-build` passes it.
ARG BUILD_SHA=dev

# public/framework (webpack + lunar.wasm), public/lua (from js/lunar), then the C binary.
RUN npm run build && make BUILD_SHA="$BUILD_SHA"

# ---------- runtime stage ----------
# Minimal image: just the C binary, views, public assets, and the libcurl runtime.
FROM debian:bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive

# ca-certificates: needed for outbound TLS to api.resend.com
# libcurl4:        runtime for our libcurl Resend call (pulls libssl3 as a dep)
# curl:            for the container healthcheck probe
# tini:            PID 1 init — forwards SIGTERM and reaps zombies
# zlib1g:          gzip response compression
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        libcurl4 \
        zlib1g \
        curl \
        tini \
    && rm -rf /var/lib/apt/lists/*

# Run as a non-root user. 8080 is unprivileged so this is fine.
RUN useradd --system --create-home --shell /usr/sbin/nologin app

WORKDIR /app

COPY --from=build --chown=app:app /src/server /app/server
COPY --from=build --chown=app:app /src/views  /app/views
COPY --from=build --chown=app:app /src/public /app/public

USER app

EXPOSE 8080

# .env is intentionally NOT baked in. Provide it at runtime via:
#   docker run -v "$(pwd)/.env:/app/.env:ro" ...
#   or via docker compose (see docker-compose.yml)
# $PORT (set by Cloud Run) takes precedence over the argv port.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["./server", "8080"]
