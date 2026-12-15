#!/bin/sh
# Lined — the database container's entry.
#
# Starts this container's Cloudflare Tunnel connector (when TUNNEL_TOKEN is set),
# then runs the stock PostgreSQL entrypoint unchanged. The tunnel is a TCP
# hostname in Cloudflare pointing at 127.0.0.1:5432, so the store has a public
# address (db.<domain>) without an open port on the host.
#
# Without a token nothing starts, and the container behaves like plain
# PostgreSQL on the compose network.
set -eu

run_tunnel() {
  while true; do
    # The token is read from the environment, so it never shows up in the
    # process list.
    cloudflared tunnel --no-autoupdate run \
      || echo "[tunnel] cloudflared stopped; retrying in 5s"
    sleep 5
  done
}

if [ -n "${TUNNEL_TOKEN:-}" ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    echo "[tunnel] connecting to Cloudflare (origin tcp://127.0.0.1:5432)"
    run_tunnel &
  else
    echo "[tunnel] TUNNEL_TOKEN is set but cloudflared is not installed" >&2
  fi
fi

# /usr/local/bin/docker-entrypoint.sh is the stock image's entrypoint: it
# prepares the data directory, initialises the cluster on first start, and execs
# `postgres`.
exec docker-entrypoint.sh "$@"
