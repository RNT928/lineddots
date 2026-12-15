# syntax=docker/dockerfile:1
#
# Lined — the match server image.
#
# A game server runs matches and nothing else: no client bundle, no page routes,
# no API beyond the room request the site sends. `server/index.ts` starts only
# the `game` part (LINED_SERVICES=game), so this image skips the client build
# and ships no `dist/`.
#
# It is separate from the app image (Dockerfile) on purpose: a match server is
# deployed to more machines than the site, in regions closer to players, and its
# image stays smaller and builds faster because it never runs `lined build`.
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
# supervisor (scripts/supervisor.mjs), which this image does not ship: a match
# server is replaced by a deploy. LINED_SUPERVISOR=0 keeps the direct start.
ENV NODE_ENV=production \
    PORT=8787 \
    LINED_HOME=/opt/lined \
    LINED_SERVICES=game \
    LINED_ROLE=game \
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
# Cloudflare Tunnel connector: this container's own tunnel, its own subdomain
# (for example server1.lineddots.win). It starts only when TUNNEL_TOKEN is set.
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
# The shared server files only. A game server runs no service routes.
COPY server/*.ts server/*.mjs ./server/
RUN test ! -e server/services
# The THREE-free game modules it imports at runtime: the rules, maps, items,
# progression and replay codec shared with the client.
COPY src/game ./src/game
COPY tsconfig*.json ./
RUN chown -R node:node /app
# Fail the image build, not the deploy, if the toolchain is broken.
RUN gosu node lined --version && gosu node node --version
COPY scripts/docker-entrypoint.sh /usr/local/bin/lined-entrypoint
RUN chmod 755 /usr/local/bin/lined-entrypoint
ENTRYPOINT ["lined-entrypoint"]
EXPOSE 8787
# No supervisor here: a match server owns its port and is replaced by a deploy,
# not by an in-place release swap. Live matches finish on the process that hosts
# them because draining (see docs/MULTI-SERVER.md) sends new matches elsewhere.
CMD ["linedx", "server/index.ts"]
