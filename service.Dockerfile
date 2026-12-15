# syntax=docker/dockerfile:1
#
# Lined — the server-only image for one split-stack service.
#
# Each service builds its own image from a target in this file: auth, player,
# economy, moderation, chat or replays (for example `--target auth`). A target
# copies only its own route folder and the shared server files it needs. The
# target sets `LINED_SERVICES`, so the running container does not need the env
# var. The image has no client bundle and no `dist/`, so it builds fast and stays
# small.
#
# The site keeps its own image (`Dockerfile`, ghcr.io/lineddots/lineddots) because
# it serves the client. The provider, game and database keep their own images too.
#
# The toolchain image already provides `lined`, the `linedx` runner and our own
# runtime (`/opt/lined-runtime/node`). Nothing here downloads a Node.js release.

ARG TOOLCHAIN_IMAGE=ghcr.io/lineddots/lined-toolchain:latest
FROM ${TOOLCHAIN_IMAGE} AS toolchain

# --- production dependencies --------------------------------------------------
# The server's runtime imports: express, ws, better-sqlite3, pg, cookie-parser.
# No devDependencies, so no toolchain packages or Vite in the tree.
FROM toolchain AS deps
WORKDIR /prod
COPY package.json package-lock.json .npmrc ./
RUN lined install --frozen-lockfile --prod

# --- runtime ------------------------------------------------------------------
FROM toolchain AS runtime
WORKDIR /app
# The entrypoint otherwise turns `server/index.ts` into the in-place release
# supervisor (scripts/supervisor.mjs), which this image does not ship: a service
# container is replaced by a deploy. LINED_SUPERVISOR=0 keeps the direct start.
ENV NODE_ENV=production \
    PORT=8787 \
    LINED_HOME=/opt/lined \
    LINED_SUPERVISOR=0
# gosu: the entrypoint fixes ownership of the data directory as root, then drops
# to the unprivileged user. The toolchain image creates that user as `node`.
#
# `lined` installs its bin links as symlinks to the absolute path of the active
# binary (`/root/.lined/<version>/bin/lined`). A plain copy to /opt/lined would
# leave them pointing into /root, which `node` cannot traverse, so copy first and
# repoint every link that still names the old root.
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
# Cloudflare Tunnel connector: each container has its own tunnel and subdomain.
# It starts only when TUNNEL_TOKEN is set.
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
COPY --from=deps /prod/node_modules ./node_modules
COPY --from=deps /prod/package.json ./
# The shared server files and the shared game modules the store layer imports.
# Each service target below copies its own folder under server/services.
COPY server/*.ts server/*.mjs ./server/
COPY src/game ./src/game
COPY tsconfig*.json ./
RUN chown -R node:node /app
# Fail the image build, not the deploy, if the toolchain is broken.
RUN gosu node lined --version && gosu node node --version
COPY scripts/docker-entrypoint.sh /usr/local/bin/lined-entrypoint
RUN chmod 755 /usr/local/bin/lined-entrypoint
ENTRYPOINT ["lined-entrypoint"]
EXPOSE 8787
CMD ["linedx", "server/index.ts"]

# --- auth ---------------------------------------------------------------------
FROM runtime AS auth
ENV LINED_SERVICES=auth
COPY server/services/auth ./server/services/auth
RUN chown -R node:node /app

# --- player -------------------------------------------------------------------
FROM runtime AS player
ENV LINED_SERVICES=player
COPY server/services/player ./server/services/player
RUN chown -R node:node /app

# --- economy ------------------------------------------------------------------
# The economy routes share the player rate-limit helpers in player/stats.ts.
FROM runtime AS economy
ENV LINED_SERVICES=economy
COPY server/services/economy ./server/services/economy
COPY server/services/player/stats.ts ./server/services/player/stats.ts
RUN chown -R node:node /app

# --- moderation ---------------------------------------------------------------
FROM runtime AS moderation
ENV LINED_SERVICES=moderation
COPY server/services/moderation ./server/services/moderation
RUN chown -R node:node /app

# --- chat ---------------------------------------------------------------------
FROM runtime AS chat
ENV LINED_SERVICES=chat
COPY server/services/chat ./server/services/chat
RUN chown -R node:node /app

# --- replays ------------------------------------------------------------------
FROM runtime AS replays
ENV LINED_SERVICES=replays
COPY server/services/replays ./server/services/replays
RUN chown -R node:node /app
