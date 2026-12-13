# syntax=docker/dockerfile:1
#
# Lined — the `lined` toolchain image.
#
# `tooling/lined` is a source fork (the rebranded Lined: Rolldown, Oxc, Vite and
# the package manager), so building it means compiling Rust from source for
# around twenty minutes. That work does not change when the game does, so it is
# built once here and published to GHCR; the app image starts FROM this image
# and only runs `lined install` + `lined build`.
#
# Nothing here comes from a Node.js release. The runtime is our own fork in
# `tooling/lined/engine`, built in the first stage, and every later stage runs
# on it. The base is plain Debian: no `node` base image, no download.
#
# The published stage is deliberately slim: Debian plus the runtime, the
# installed CLI in /root/.lined and the bundled core the app builds against. The
# Rust toolchain, the upstream checkouts and target/ stay in the builder stage.

ARG DEBIAN_RELEASE=bookworm

# --- engine: build the Lined runtime ----------------------------------------
# The longest step (V8, roughly 30 to 60 minutes on four cores). It needs only a
# C++ toolchain, so it runs before anything needs a JavaScript runtime.
FROM debian:${DEBIAN_RELEASE}-slim AS engine
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /lined
COPY tooling/lined/engine/ ./engine/
# -j3 keeps peak memory inside a 16 GB runner; -j4 has run out of memory on V8.
ARG LINED_BUILD_JOBS=3
RUN LINED_BUILD_JOBS=${LINED_BUILD_JOBS} sh ./engine/build.sh

# --- builder: compile the toolchain -----------------------------------------
FROM debian:${DEBIAN_RELEASE}-slim AS build
ENV CI=1 \
    LINED_HOME=/root/.lined \
    LINED_NODE_BINARY=/opt/lined-runtime/node \
    DEBIAN_FRONTEND=noninteractive \
    CARGO_TERM_COLOR=never
# The upstream checkouts (rolldown/, vite/, oxc-node/) are vendored in this
# repository, so the build never clones them; see the guard below. git is still
# needed while Cargo builds the path dependencies.
# build-essential + python3 + cmake: @napi-rs builds the native `lined` binding,
# and Rolldown's mimalloc crates compile through CMake.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential python3 cmake git curl ca-certificates xz-utils \
    && rm -rf /var/lib/apt/lists/*
# pnpm 12 is a standalone executable: it needs no Node.js to install and none to
# run, which is what lets this stage start before a runtime exists.
ARG PNPM_VERSION=12.11.2
RUN mkdir -p /opt/pnpm-standalone \
    && curl -fsSL "https://github.com/pnpm/pnpm/releases/download/v${PNPM_VERSION}/pnpm-linux-x64.tar.gz" \
         | tar -xz -C /opt/pnpm-standalone
ENV PATH=/opt/pnpm-standalone:/root/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# The runtime the CLI and every task run on: our engine binary, named `node`
# because that is what a `#!/usr/bin/env node` shebang looks for. The directory
# holds nothing else, so it cannot shadow the `lined` command.
COPY --from=engine /lined/runtime/node /opt/lined-runtime/node
RUN ln -s /opt/lined-runtime/node /usr/local/bin/node \
    && node --version
# rust-toolchain.toml pins nightly-2026-08-02 with rust-src and two bare-metal
# targets; rustup provisions exactly that on the first cargo invocation.
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
WORKDIR /toolchain
COPY tooling/lined/ ./
# Vendored upstream sources: nothing is fetched from GitHub here. If a checkout is
# missing the build stops with a clear line instead of a cargo resolve error.
RUN test -d rolldown/crates/rolldown_binding \
    && test -d vite/packages/vite \
    && test -d oxc-node
RUN pnpm install --frozen-lockfile
# Rolldown's release binding, Vite (@lined/core), the CLI packages, the `lined`
# binary + trampoline, and the install into $LINED_HOME (so `lined` is on PATH).
RUN pnpm bootstrap-cli

# --- published toolchain ----------------------------------------------------
FROM debian:${DEBIAN_RELEASE}-slim AS toolchain
ENV LINED_HOME=/root/.lined \
    LINED_NODE_BINARY=/opt/lined-runtime/node \
    PATH=/root/.lined/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# git, curl, xz and ca-certificates: `lined` provisions package managers and
# tools at install time.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git curl ca-certificates xz-utils \
    && rm -rf /var/lib/apt/lists/*
# The app image serves as `node` (uid 1000), the user the old Node.js base image
# provided.
RUN groupadd --gid 1000 node \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash node
COPY --from=engine /lined/runtime/node /opt/lined-runtime/node
RUN ln -s /opt/lined-runtime/node /usr/local/bin/node \
    && node --version
COPY --from=build /root/.lined /root/.lined
# `pnpm bootstrap-cli` installs a local-dev CLI: $LINED_HOME/local-dev-*/
# node_modules/lined links to packages/cli and its dependencies link into the
# workspace's node_modules. Both have to travel with the image or `lined` cannot
# start.
COPY --from=build /toolchain/packages/cli /toolchain/packages/cli
COPY --from=build /toolchain/node_modules /toolchain/node_modules
# The core the toolchain built from the vendored Vite. The app image drops it in
# as the project's `vite`, because `lined build` refuses a project core that is
# not @lined/core at this exact version.
COPY --from=build /toolchain/packages/core /toolchain/packages/core
RUN ln -sf "$(command -v lined || find /root/.lined -maxdepth 4 -type f -name lined -perm -u+x | head -n 1)" /usr/local/bin/lined \
    && lined --version
