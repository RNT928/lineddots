
# Lined backend — API, multiplayer and database
FROM node:24-trixie-slim

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8787

# Install gosu so the entrypoint can prepare the data folder
# and then run the server as the non-root node user.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gosu \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

# Install production dependencies only.
COPY package*.json ./
RUN npm ci --omit=dev \
    && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx \
              /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Copy the backend and the shared game modules it needs.
COPY server ./server
COPY src/game ./src/game
COPY tsconfig*.json ./

# Preserve the existing SQLite data-directory permissions.
COPY scripts/docker-entrypoint.sh /usr/local/bin/lined-entrypoint
RUN chmod 755 /usr/local/bin/lined-entrypoint

ENTRYPOINT ["lined-entrypoint"]

EXPOSE 8787

CMD ["node", "--import", "tsx", "server/index.ts"]
