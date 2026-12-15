# syntax=docker/dockerfile:1
#
# Lined — the site image (ghcr.io/lineddots/lineddots).
#
# It runs the site and the matches the site hosts. The auth, player, economy,
# moderation, chat and replays routes live under server/services and are not
# copied into this image; those containers use service.Dockerfile. The provider,
# game and database have their own Dockerfiles.
#
# Everything here runs on our own toolchain, `tooling/lined` (the Rust Lined fork
# that ships the `lined` command: Vite, Rolldown, Oxc, the package manager).
# `lined` installs the dependencies and runs the production build, and the server
# starts through `lined run start` (`linedx server/index.ts`). The Node.js all of
# that runs on is our own runtime from the toolchain image: nothing in this image
# downloads a Node.js release.
#
# `tooling/lined` is a source fork: Rolldown and Oxc are compiled from source,
# which takes ~20 minutes. That is the job of toolchain.Dockerfile, which
# publishes the installed toolchain as its own image; this Dockerfile starts
# from that image, so a normal app build never compiles Rust. A push that only
# touches the app reuses every layer here and finishes in a few minutes.

# --- stage 1: the published toolchain ---------------------------------------
# Built by toolchain.Dockerfile — on changes under tooling/lined/, and by the
# image workflow if the tag is missing. Override TOOLCHAIN_IMAGE to pin a tag.
ARG TOOLCHAIN_IMAGE=ghcr.io/lineddots/lined-toolchain:latest
FROM ${TOOLCHAIN_IMAGE} AS toolchain

# --- stage 2: build the app with the toolchain ------------------------------
FROM toolchain AS build
ENV CI=1
WORKDIR /app
# Dependencies first so this layer is cached across source-only changes.
# `.npmrc` comes along because it carries `legacy-peer-deps` (see the file):
# typescript-eslint 8 refuses the TypeScript 7 this project uses, and npm
# stops with ERESOLVE without it.
COPY package.json package-lock.json .npmrc ./
RUN lined install --frozen-lockfile
COPY . .
# `lined.config.ts` imports `@lined/core`: Lined's own core, built from the
# vendored Vite sources in the toolchain stage. This links that build into
# node_modules and rewrites the `vite` specifier inside the React and Tailwind
# plugins to it.
RUN linedx scripts/link-core.mjs
RUN lined build --config lined.config.ts

# --- still the build stage: production-only dependencies -------------------
# Its own directory and install: `--prod` over the full install in /app would
# keep the devDependencies (including the toolchain) in the tree.
WORKDIR /prod
COPY package.json package-lock.json .npmrc ./
RUN lined install --frozen-lockfile --prod

# --- stage 3: runtime -------------------------------------------------------
# Same toolchain image as the build, so `lined` is what starts the server and
# `/opt/lined-runtime/node` (our runtime, inherited from that image) is the
# Node.js it runs on. The unprivileged user gets its own copy of the toolchain's
# global install (Lined writes state and caches there).
FROM toolchain AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    LINED_HOME=/opt/lined
# gosu: the entrypoint fixes ownership of the data volume as root, then drops
# to the unprivileged user for the server.
#
# `lined` installs `bin/lined` (and the tool shims beside it) as symlinks to the
# absolute path of the active binary — `/root/.lined/<version>/bin/lined`. A
# plain copy to /opt/lined would leave them pointing into /root, which the
# unprivileged user cannot traverse, so the server would start with
# `exec: "lined": executable file not found in $PATH`. Copy first, then repoint
# every link that still names the old root at its new location; `current` is
# already relative, so it survives the copy untouched.
RUN apt-get update && apt-get install -y --no-install-recommends gosu ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && cp -a /root/.lined /opt/lined \
    && find /opt/lined -type l | while IFS= read -r link; do \
         target="$(readlink "$link")"; \
         case "$target" in \
           /root/.lined/*) ln -sfn "/opt/lined/${target#/root/.lined/}" "$link" ;; \
         esac; \
       done \
    && ln -sfn /opt/lined/bin/lined /usr/local/bin/lined \
    && chown -R node:node /opt/lined
ENV PATH=/opt/lined/bin:$PATH
# Cloudflare Tunnel connector. It lets a Cloudflare domain (for example
# lineddots.win) reach this container with no open inbound port and no public IP:
# cloudflared dials out to Cloudflare, and Cloudflare sends the traffic back in.
# Installed from Cloudflare's signed apt repository, so apt verifies the package.
# The tunnel only starts when TUNNEL_TOKEN is set (see docker-entrypoint.sh);
# without it the image runs exactly as before.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && mkdir -p --mode=0755 /usr/share/keyrings \
    && curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
         -o /usr/share/keyrings/cloudflare-main.gpg \
    && echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
         > /etc/apt/sources.list.d/cloudflared.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends cloudflared \
    && rm -rf /var/lib/apt/lists/* \
    && cloudflared --version
COPY --from=build /prod/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
# The shared server files only. The site image must not contain the service
# routes under server/services.
COPY server/*.ts server/*.mjs ./server/
RUN test ! -e server/services
# The shared (THREE-free) game modules it imports at runtime:
# src/game/{constants,arena-data,types}.ts.
COPY src/game ./src/game
COPY tsconfig*.json ./
# The supervisor owns the public port and swaps app releases without replacing
# the container (see scripts/supervisor.mjs).
COPY scripts/supervisor.mjs ./scripts/supervisor.mjs
RUN chown -R node:node /app
# Resolve the runtime and the CLI as the user the container serves as, so a
# broken toolchain install fails the image build instead of the deploy.
RUN gosu node lined --version && gosu node node --version
COPY scripts/docker-entrypoint.sh /usr/local/bin/lined-entrypoint
RUN chmod 755 /usr/local/bin/lined-entrypoint
ENTRYPOINT ["lined-entrypoint"]
EXPOSE 8787
# The SQLite stats DB lives at /app/data — mount a persistent volume there so it
# survives container churn. On Railway, attach a Railway Volume at /app/data
# (the platform rejects a Dockerfile `VOLUME`); for plain Docker, bind-mount it:
# `docker run -v "$PWD/data:/app/data" …`.
# The supervisor starts the baked app itself and polls for app releases, so a
# normal deploy never replaces this container and live matches finish on the
# process that hosts them. Self-update is on by default; staff can turn it off
# from the admin dashboard, or start with SELF_UPDATE=0.
CMD ["linedx", "scripts/supervisor.mjs"]
