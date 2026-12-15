# syntax=docker/dockerfile:1
#
# Lined — the server-only image for one split-stack service.
#
# Each service uses this file with its own `LINED_SERVICES` build argument and
# its own image: lined-auth, lined-player, lined-economy, lined-moderation,
# lined-chat and lined-replays. The Dockerfile bakes the part into the image, so
# the running container does not need the env var. The image has no client bundle
# and no `dist/`, so it builds fast and stays small.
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
ARG LINED_SERVICES
WORKDIR /app
# The service part is fixed at build time: auth, player, economy, moderation,
# chat or replays. The build fails if the arg is missing.
RUN test -n "$LINED_SERVICES"
# The entrypoint otherwise turns `server/index.ts` into the in-place release
# supervisor (scripts/supervisor.mjs), which this image does not ship: a service
# container is replaced by a deploy. LINED_SUPERVISOR=0 keeps the direct start.
ENV NODE_ENV=production \
    PORT=8787 \
    LINED_HOME=/opt/lined \
    LINED_SERVICES=${LINED_SERVICES} \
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
# The server and the shared game modules its store layer imports.
COPY server ./server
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
