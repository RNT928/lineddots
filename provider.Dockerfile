# syntax=docker/dockerfile:1
#
# Lined — the Cloudflare One service provider image.
#
# It answers one route: the device posture poll Cloudflare Zero Trust sends to
# posture.lineddots.win. No client bundle, no dist/, no page routes, no game socket.
# The image copies only the provider folder, so `server/index.ts` starts only
# the `provider` part. This image skips `lined build` and stays small and quick
# to build.
#
# It is separate from the app image (Dockerfile) for the same reason the game
# image is: one subdomain, one Dockerfile, one image to publish and roll back.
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
ENV NODE_ENV=production \
    LINED_HOME=/opt/lined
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
# (posture.lineddots.win). It starts only when TUNNEL_TOKEN is set.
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
# The shared server files, the provider folder and the shared game modules.
COPY server/*.ts server/*.mjs ./server/
COPY server/services/provider ./server/services/provider
COPY src/game ./src/game
COPY tsconfig*.json ./
COPY scripts/supervisor.mjs ./scripts/supervisor.mjs
RUN chown -R node:node /app
# Fail the image build, not the deploy, if the toolchain is broken.
RUN gosu node lined --version && gosu node node --version
COPY scripts/docker-entrypoint.sh /usr/local/bin/lined-entrypoint
RUN chmod 755 /usr/local/bin/lined-entrypoint
ENTRYPOINT ["lined-entrypoint"]
EXPOSE 8787
CMD ["linedx", "server/index.ts"]
