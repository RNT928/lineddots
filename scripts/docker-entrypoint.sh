#!/bin/sh
set -eu

# A start command that still launches the app directly goes through the
# supervisor instead. Every app image ships one. LINED_SUPERVISOR=0 keeps the
# plain app start.
if [ "${LINED_SUPERVISOR:-1}" != "0" ] && [ -f /app/scripts/supervisor.mjs ]; then
  case " $* " in
    *" lined run start "*|*" lined run serve "*|*" server/index.ts "*|*" server/index.js "*|\
    *" npm start "*|*" npm run start "*|*" yarn start "*|*" pnpm start "*)
      set -- linedx scripts/supervisor.mjs
      ;;
  esac
fi

# Cloudflare Tunnel (optional). With TUNNEL_TOKEN set, cloudflared makes an
# outbound connection to Cloudflare, and a Cloudflare domain reaches this
# container through it — no open inbound port, no public IP, and TLS is handled
# at Cloudflare. The token comes from Cloudflare: Networks → Tunnels.
#
# The tunnel's public hostname is configured in Cloudflare and must point at
# http://localhost:${TUNNEL_PORT:-8787}. The supervisor listens on that fixed
# port for the tunnel as well as on PORT, so a platform-injected PORT does not
# move the origin. WebSockets (/ws/lined, /ws/chat) travel the same tunnel.
#
# Without the token nothing starts, so the image behaves exactly as before.
run_cloudflared() {
  if [ "$(id -u)" = 0 ]; then
    gosu node cloudflared "$@"
  else
    cloudflared "$@"
  fi
}
if [ -n "${TUNNEL_TOKEN:-}" ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    echo "[tunnel] connecting to Cloudflare (origin http://127.0.0.1:${TUNNEL_PORT:-8787})"
    (
      while true; do
        # TUNNEL_TOKEN is read from the environment, so the token never shows
        # up in the process list.
        run_cloudflared tunnel --no-autoupdate run \
          || echo "[tunnel] cloudflared stopped; retrying in 5s"
        sleep 5
      done
    ) &
  else
    echo "[tunnel] TUNNEL_TOKEN is set but cloudflared is not installed" >&2
  fi
fi

# Shared database access. Every app container opens a local proxy at
# 127.0.0.1:5432 that reaches the Postgres hostname db.lineddots.win through
# Cloudflare Tunnel. The app can then use the shared database with no
# DATABASE_URL and no local SQLite fallback.
if command -v cloudflared >/dev/null 2>&1; then
  echo "[db-tunnel] connecting to db.lineddots.win on 127.0.0.1:5432"
  (
    while true; do
      run_cloudflared access tcp --hostname db.lineddots.win --url 127.0.0.1:5432 \
        || echo "[db-tunnel] cloudflared stopped; retrying in 5s"
      sleep 5
    done
  ) &
  # Wait briefly for the local listener before the app's first query. A short
  # node probe avoids opening a raw Postgres connection from a shell tool.
  i=0
  while [ "$i" -lt 60 ]; do
    if node -e "const s=require('net').connect(5432,'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),500)" >/dev/null 2>&1; then
      echo "[db-tunnel] local proxy ready on 127.0.0.1:5432"
      break
    fi
    i=$((i + 1))
    sleep 0.5
  done
  if [ "$i" -ge 60 ]; then
    echo "[db-tunnel] local proxy did not start" >&2
  fi
else
  echo "[db-tunnel] cloudflared is not installed" >&2
fi

# Existing Railway volumes may contain files created by the old root process.
# Prepare only the data volume as root, then drop privileges for the server.
if [ "$(id -u)" = 0 ]; then
  data_dir="${DATA_DIR:-/app/data}"
  mkdir -p "$data_dir"
  chown -R node:node "$data_dir"
  chmod 700 "$data_dir"
  exec gosu node "$@"
fi
exec "$@"
