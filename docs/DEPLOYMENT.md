# Deployment

The main image ships as **one game-server process** that serves the built client,
the site API, and the `/ws/lined` game socket on a single port (default `8787`).
The auth, player, economy, moderation, chat and replays routes live in separate
images; run the split stack in [`docker-compose.yml`](../docker-compose.yml) for
the full feature set (see [CONTAINERS.md](CONTAINERS.md)). Put a TLS terminator /
reverse proxy in front and the site is live.

For what the process actually does, see the [README](../README.md) and
[ARCHITECTURE](./ARCHITECTURE.md).

---

## 1. Docker

The repo includes a multi-stage [`Dockerfile`](../Dockerfile):

1. **toolchain** — `FROM ghcr.io/lineddots/lined-toolchain:latest`, the published
   `lined` CLI (see [Toolchain image](#toolchain-image) below).
2. **build** — `lined install --frozen-lockfile` and
   `lined build --config lined.config.ts` compile the client to `dist/`, and a
   production-only `lined install --prod` produces the runtime dependency tree.
3. **runtime** — the same toolchain image, production deps only, `dist/`,
   `server/`, and the THREE-free shared modules under `src/game/`. The container
   entry is `scripts/supervisor.mjs`, which starts the app itself as
   `linedx server/index.ts` and can swap in a newer build without a restart (see
   [Self-updating container](#self-updating-container-app-changes-do-not-replace-it)).
   Everything runs on the Node.js that `lined` resolves; nothing calls `node`.

```bash
docker build -t lined .
docker run -p 8787:8787 -v "$PWD/data:/app/data" lined
```

The image runs on the Node.js 24 LTS that `lined` resolves (`engines`, not a
pinned `node:*` tag) and drops to the `node` user before serving. Its
entrypoint fixes data-volume ownership so existing volumes from the former root
process remain usable.

### Toolchain image

Compiling the toolchain (`tooling/lined`: Rolldown, Oxc and the CLI from the
vendored sources) takes ~20 minutes of Rust, so it is its own image and its own
workflow:

- [`toolchain.Dockerfile`](../toolchain.Dockerfile) builds it,
  [`.github/workflows/toolchain.yml`](../.github/workflows/toolchain.yml)
  publishes it as `ghcr.io/lineddots/lined-toolchain` when `tooling/lined`,
  `toolchain.Dockerfile` or `.dockerignore` changes.
- [`.github/workflows/image.yml`](../.github/workflows/image.yml) builds the app
  image `FROM` that tag and pushes `ghcr.io/lineddots/lineddots`. A push that
  changes the toolchain is skipped there and rebuilt after the toolchain run
  finishes, so the app never builds against the previous CLI.

`docker build .` pulls the published toolchain image. To build the toolchain
yourself (offline, from this checkout):

```bash
docker build -f toolchain.Dockerfile -t ghcr.io/lineddots/lined-toolchain:latest .
docker build --build-arg TOOLCHAIN_IMAGE=ghcr.io/lineddots/lined-toolchain:sha-<12 hex> -t lined .
```

The SQLite stats DB lives at `/app/data`, so **mount a persistent volume there**
or you'll lose all stats/accounts when the container is replaced. Open
<http://localhost:8787>.

All settings are optional; pass one with `-e`, e.g.:

```bash
docker run -p 8787:8787 -v "$PWD/data:/app/data" \
  -e ADMIN_USERNAMES=YourName \
  lined
```

---

## 2. Reverse proxy with TLS

Terminate TLS at a reverse proxy and forward to the container/process on
`localhost:8787`. The game uses a WebSocket on the **same origin** as the page
(`/ws/lined`), so the proxy must let that connection upgrade.

### Caddy (recommended — WS upgrades are automatic)

```caddyfile
arena.example.com {
    reverse_proxy localhost:8787
}
```

Caddy provisions TLS automatically and proxies WebSocket upgrades transparently,
so `/ws/lined` just works — no extra config.

### nginx

You must explicitly forward the `Upgrade` / `Connection` headers on the WS path
(`location /ws/lined { proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; proxy_http_version 1.1; proxy_pass http://localhost:8787; }`),
otherwise the game socket fails to connect.

When fronting the app with a real domain, forward the browser's `Host` and the
scheme in `X-Forwarded-Proto` (`proxy_set_header Host $host;` and
`proxy_set_header X-Forwarded-Proto $scheme;` on nginx). The origin allow-list
and the links in account email then use that domain with no other setting.

### Cloudflare Tunnel (no open inbound port)

The image includes `cloudflared`, Cloudflare's tunnel connector. It dials **out**
to Cloudflare, so the container needs no open port, no public IP and no
certificate of its own. A domain on Cloudflare then reaches it through the
tunnel:

```
player → Cloudflare (lineddots.win) → tunnel → container :${TUNNEL_PORT}
```

1. Add the domain to Cloudflare (change the registrar's nameservers).
2. Cloudflare → **Networks → Tunnels** → create a tunnel → copy the token.
3. Set `TUNNEL_TOKEN` on the container. The tunnel starts with it; leave the
   variable unset and nothing changes.
4. In the tunnel, add a **public hostname**: the domain →
   `http://localhost:8787` (`TUNNEL_PORT` if you changed it).
5. Nothing else to set. `cloudflared` passes the public `Host` and
   `X-Forwarded-Proto: https`, so the origin allow-list and the links in account
   email use the public domain.

The supervisor listens on `TUNNEL_PORT` (default `8787`, loopback only) as well
as on the platform's `PORT`. A changing `PORT` therefore never moves the tunnel
origin, and `cloudflared` is retried every 5 seconds if it stops.

WebSockets pass through the tunnel. Cloudflare closes an idle WebSocket, so the
server's and the client's 15-second pings keep the game socket open.

> Cloudflare puts its own edge IP in front of the request, so the origin cannot
> use the socket peer. The supervisor reads Cloudflare's `CF-Connecting-IP` on
> the tunnel listener and passes the visitor IP to the game process, so rate
> limits, bans and the under-attack gate key on the player. A client copy of
> that internal header is dropped on both listeners — see
> [Proxy identity](#proxy-identity-and-security-checks).

---

## 3. Railway (PaaS alternative)

The current path is a machine of your own behind a Cloudflare Tunnel (§2): one
container, one tunnel, one env file. This section is the managed-platform
alternative.

Lined is an ideal fit for Railway: one always-on container with
WebSockets, a persistent volume, and a free HTTPS domain. The repo ships a
[`railway.json`](../railway.json) that builds from the `Dockerfile` and
health-checks `/api/health`.

**One-time setup**

1. **Create the project** — Railway → _New Project → Deploy from GitHub_ (or
   `railway init` then `railway up`). It auto-detects the `Dockerfile` +
   `railway.json`.
2. **Add a Volume mounted at `/app/data`** (service → _Volumes_). The SQLite
   stats DB lives there; without it, stats reset on every redeploy.
3. **Pick the region closest to your players** (service → _Settings → Region_).
   It's an FPS — round-trip latency is the whole game, and you're single-region
   by design.
4. **Generate a domain** (_Settings → Networking → Generate Domain_). The app
   takes the host from each request, so there is no origin variable to set.
5. **Create your admin account** — the **first account to register** on a fresh
   database is made admin automatically, so just sign up first. To add more
   admins later, set `ADMIN_USERNAMES` (_Variables_) to those existing handles
   and redeploy. Public registration cannot claim a configured admin name.
   Promotion happens on boot.

> **Critical: one instance per host.** The game server holds all room/match
> state in memory and stats in local SQLite, so it must not be horizontally
> scaled. Keep replicas at **1** (the default; `railway.json` also pins
> `numReplicas: 1`). Two+ processes behind one hostname would split players
> across isolated servers and fork the SQLite file.
>
> Region nodes are the supported way to run more than one server: one host per
> region, one Postgres store for all of them, and one Cloudflare Tunnel per
> host. See [MULTI-SERVER.md](MULTI-SERVER.md).

**Notes**

- Railway injects `PORT`; the server already binds to it — no port config needed.
- WebSockets + TLS are handled at Railway's edge, so `/ws/lined` works on the
  generated domain with no extra setup.
- Use a plan where the service **does not sleep** — a sleeping multiplayer server
  means dead lobbies (idle-sleep is a hobby-tier behavior).
- Healthcheck is `/api/health` (already set in `railway.json`).
- Cost: a small always-on container is a few dollars/month on usage pricing.

### Self-updating container (app changes do not replace it)

The container starts `scripts/supervisor.mjs` instead of the app. The supervisor
owns the public port and runs the app in slots behind it:

```
public :PORT ──► supervisor ──► active slot (baked image, then app releases)
                       └──────► retiring slot until its last socket closes
```

- HTTP and every new WebSocket go to the active slot. An open socket stays on
the process that accepted it, so a match keeps running after an update.
- A replaced slot is stopped when it has no WebSockets left (a match needs live
  sockets). `DRAIN_MAX_MS` is the hard cap for a socket that never closes.
- The supervisor polls the GitHub release `app-latest`, downloads the asset for
  its image (`lined-app-`, `lined-auth-`, `lined-player-`, `lined-economy-`,
  `lined-moderation-`, `lined-chat-`, `lined-replays-` or `lined-game-` plus
  the commit), unpacks it in `/tmp`, starts it, waits for
  `/api/health`, then switches. A missing asset (CI still building) is retried on
  the next poll.

`.github/workflows/image.yml` publishes one asset per image on every `master`
push: `lined-app-<commit>.tar.gz` for the site, plus `lined-auth-`, `lined-player-`,
`lined-economy-`, `lined-moderation-`, `lined-chat-`, `lined-replays-` and
`lined-game-` assets for the other app images. Each
supervisor detects its image and polls its own asset. This does not deploy.
Self-update is on by default; staff can turn it off or ask for a check from
Admin → Update. A push that changes a file which lives *only* in the container
(`Dockerfile`, `toolchain.Dockerfile`, `.dockerignore`,
`scripts/docker-entrypoint.sh`, `scripts/supervisor.mjs`) still needs a new
container, so redeploy the Railway service by hand after such a push.

The split stack's `db` container has no app supervisor. Its compose `updater`
service runs Watchtower with label mode, watches only `db`, and recreates it when
`ghcr.io/lineddots/lined-db:latest` changes. It mounts the Docker socket, so that
service has root-level control of the Docker host. `db.Dockerfile` pins
PostgreSQL 17, so automatic updates stay within that major version.

The entrypoint also sends a start command that still launches the app directly
(`lined run start`, `linedx server/index.ts`) through the supervisor when the
image ships `scripts/supervisor.mjs`, because the Railway dashboard's start
command outranks `railway.json`.

**Known limits**

- Room state is in one process. After a switch, a *new* page load cannot join a
  room that is still running on the retiring slot; its players finish normally.
- The lobby list still shows those matches. Every process publishes its public
  rooms to the shared DB (`lined_live_room`), and the active slot lists the other
  live rows as old-server entries: visible, but marked "old server — can’t be
  joined". A row expires 20 s after its process stops refreshing it.
- `/api/live` still counts only the active slot, so it briefly misses the
  matches on a retiring slot.
- Anything outside a deploy (host restart, crash, OOM) still replaces the
  container. Live matches end then, as before.

### Other PaaS (fly.io, Render, …)

Same single-service shape: build the `Dockerfile`, bind the injected `PORT`,
mount a volume at `/app/data`, forward `Host` and `X-Forwarded-Proto`, and keep
it to **one instance**. On **fly.io**: `fly launch` detects the Dockerfile, `fly volumes
create data`, mount it at `/app/data` in `fly.toml`; TLS + WS upgrades are
automatic.

---

## 4. Environment variables

See [`.env.example`](../.env.example) for the canonical list. In
containers/PaaS, set them in the platform's env config rather than a `.env`
file. `LINED_DB_ENCRYPTION_KEY` is required when `NODE_ENV=production`; the
other variables keep their defaults.

| Variable        | Default                    | Purpose                                                                                          |
| --------------- | -------------------------- | ------------------------------------------------------------------------------------------------ |
| `PORT`          | `8787`                     | Port the game server listens on (set this to the PaaS-injected port).                            |
| `HOST`          | `0.0.0.0` (prod)           | Bind address.                                                                                     |
| `DATABASE_URL`  | _(unset)_                  | Postgres connection string. When unset in production, the app connects through the container's `db.lineddots.win` tunnel proxy as `POSTGRES_USER` to `POSTGRES_DB` with `POSTGRES_PASSWORD` (defaults: user `postgres`, database `postgres`). Unset with no `POSTGRES_PASSWORD` is allowed only in local development, where SQLite is used. |
| `POSTGRES_PASSWORD` | _(unset)_              | Shared database password. Used to build the tunnel connection when `DATABASE_URL` is unset. |
| `POSTGRES_USER` | `postgres`                 | Database role for the tunnel connection. Match the `db` container's `POSTGRES_USER`. |
| `POSTGRES_DB`   | `postgres`                 | Database name for the tunnel connection. Match the `db` container's `POSTGRES_DB`. |
| `DATA_DIR`      | `./data`                   | Local-development data directory for the SQLite DB.                                               |
| `DATABASE_PATH` | `./data/lined.sqlite`      | Explicit local SQLite file path (overrides `DATA_DIR`).                                           |
| `TUNNEL_TOKEN`  | _(unset)_                  | Cloudflare Tunnel token. Set it to start `cloudflared` in the container; unset runs the image as before. |
| `TUNNEL_PORT`   | `8787`                     | Loopback port the tunnel uses as its origin. The supervisor listens here too when it differs from `PORT`. |
| `LINED_ROLE`    | _(unset)_                  | `main` = site + match placement, `game` = runs matches for a main server. Unset = single server. See [MULTI-SERVER.md](MULTI-SERVER.md). |
| `LINED_NODE_SECRET` | _(unset)_              | Shared secret (16+ chars) for the main → game room request. Same on every machine; unset = placement off. |
| `LINED_DB_ENCRYPTION_KEY` | _(unset)_       | AES-256-GCM key for selected sensitive database columns. Required in production; same on every app container. Generate with `openssl rand -hex 32`. Changing it makes old encrypted values unreadable. |
| `LINED_NODE_ID` | hostname of `LINED_PUBLIC_URL` | Registry id for this machine. Multi-server only.                              |
| `LINED_NODE_CAPACITY` | `200`                | Soft player limit used when the main server places a match.                   |
| `LINED_PUBLIC_URL` | _(unset)_               | This machine's public origin, e.g. `https://server1.lineddots.win`. Required on a game server; empty on the main server. |
| `TRUST_PROXY_HOPS` | `1` on Railway, `0` elsewhere | Trusted ingress count; XFF proxies count from the right. The backend must be reachable only through those proxies. |
| `TRUST_PROXY_HEADER` | `x-real-ip` on Railway, `x-forwarded-for` elsewhere | Railway overwrites the visitor IP in `X-Real-IP`; other proxies use the configured XFF chain. |
| `ADMIN_USERNAMES` | _(unset)_                | Extra admin usernames (comma/space-separated, case-insensitive). Existing accounts promoted on boot; configured names cannot register. The first account on a fresh DB is already admin. |
| `SELF_UPDATE`   | on                         | Set `0` to start with release polling off; staff can also change it in Admin → Update.           |
| `UPDATE_REPO`   | `lineddots/lineddots`      | GitHub repo the `app-latest` release comes from.                                                  |
| `UPDATE_TAG`    | `app-latest`               | Release tag holding the per-image update tarballs.                                               |
| `POLL_MS`       | `300000`                   | How often the supervisor checks for a new release.                                                |
| `DRAIN_MAX_MS`  | `1800000`                  | Hard cap before a replaced slot is stopped, even with a socket still open.                        |

> `DATA_DIR` / `DATABASE_PATH` must resolve to your persistent volume. With the
> Docker image's default `/app/data` volume, the defaults already do.

## Edge caching and under-attack mode

The origin publishes its own cache policy; a CDN in front only has to respect it.

### What the origin sends

Every response carries two cache headers: `Cache-Control` for the browser and
`CDN-Cache-Control` for the edge (Cloudflare prefers the latter). The policy
lives in one place, [`server/cdn.ts`](../server/cdn.ts), and the admin console
shows it live (**Operate → Edge → CDN cache policy**).

| Response | Browser | CDN edge |
| --- | --- | --- |
| `/assets/*` (Vite, content-hashed) | 1 year, immutable | 1 year, immutable |
| Stable public files (`models/`, `sounds/`, fonts, og-image) | 1 day + stale-while-revalidate 1 week | 1 week + stale-while-revalidate |
| Shared replay bytes (`/r/<id>`) | 1 year, immutable | 1 year, immutable |
| Weekly-challenge replay | 60 s | 5 min |
| `/api/live` (public aggregate counts) | 5 s | 15 s |
| Profiles, leaderboard, content pages | 60 s / 1 h | **not cached** |
| App shell (`/`, `/play`, `/download`, …) | revalidate every load | **not cached** |
| Everything else under `/api` | `no-store` | `no-store` |

Pages are deliberately edge-private. A page held at the edge is served without
the origin seeing the request, which would bypass under-attack mode and keep a
pre-deploy shell alive. Assets are the bandwidth — `soldier.glb` alone is 2.1 MB
and shares the origin's egress with the game socket — so they are what the CDN
should hold.

### Cloudflare settings

- **Cache rules:** cache `/assets/*` plus the extensions Cloudflare caches by
default (`js`, `css`, `png`, `woff2`, `glb`, `ogg`, …). Do **not** add a "Cache
Everything" rule for HTML: it would override the origin's `private` edge policy
and freeze the shell.
- **Bypass cache** for `/api/*` and `/ws/*` (the socket) — or bypass `/api/*`
except `/api/live`, which opts itself in with a short `CDN-Cache-Control`.
- **No purge is needed after a deploy:** asset names change and pages are never
edge-cached. Purge only if a caching rule ignores the origin's headers.

### Under-attack mode

The origin's version of Cloudflare's "I'm Under Attack": while it is on, every
page request is answered `503` with a small "checking your browser" page that
solves a proof-of-work before the site is served
([`server/attack-mode.ts`](../server/attack-mode.ts)). A signed, IP-bound pass
then lasts 30 minutes, so a visitor verifies once. Challenges are single-use and
both endpoints are rate-limited per IP.

Turn it on from **/admin → Operate → Edge**, with an optional auto-off window and
a reason that lands in the audit log (`admin.attack_mode_on` /
`admin.attack_mode_off`). To boot straight into it, set `ATTACK_MODE=1` and
redeploy. Difficulty is `ATTACK_POW_BITS` (default 15, about 32k hashes).

It also arms itself. The server counts page requests (never `/api/*` or the
socket) in two 30-second buckets and turns the gate on when the last minute held
more than `ATTACK_AUTO_TOTAL_RPM` page requests overall (default 1200, about 20
per second) or more than `ATTACK_AUTO_PER_IP_RPM` from one address (default 90 —
far above a human, well below a useful flood). An automatic window runs for
`ATTACK_AUTO_MINUTES` (default 15) and lifts itself after `ATTACK_AUTO_CALM_SECONDS`
(default 60) back under those numbers, so it needs no operator awake.

A human always wins: turning it on or off from the console overrides the
detector, and a manual **off** stands it down for ten minutes — the way to say
"this surge is legitimate" without the gate re-arming a tick later. `ATTACK_AUTO=0`
disables detection entirely and leaves the manual switch and `ATTACK_MODE` as
the only ways in. The Edge tab shows the live measurement, the thresholds and
whether the current window is `Automatic`.

What it does and does not cover:

- Players already in a match keep playing: `/ws/lined` is never gated, and a
  reconnect only needs the pass once.
- `/api/*` keeps its own per-IP limits; a challenge there would break the
  desktop client. `/api/health` (the Railway healthcheck) always answers.
- Static assets and CDN-cached files stay available, so the challenge page loads
  instantly under load.
- It raises the cost of scraping pages and keeps the origin's event loop free for
game traffic. For a large volumetric flood, Cloudflare's own IUM (Security →
  Settings) and L3/4 protection remain the first line.

Check it from a shell:

```bash
curl -sI https://lineddots.up.railway.app/assets/ | grep -i 'cache-control\|cdn-cache-control'
curl -sI https://lineddots.up.railway.app/ | grep -i 'cache-control\|cdn-cache-control'
# while under attack, a page request is 503 with the challenge body:
curl -si https://lineddots.up.railway.app/play | head -20
```

## Proxy identity and security checks

Railway overrides a Docker image's entrypoint when a start command is configured.
The command in `railway.json` explicitly invokes `lined-entrypoint` so existing
volume ownership is prepared and the game process runs as the unprivileged `node` user.

For Cloudflare → Railway → game server, Railway is the one trusted immediate
proxy. A production check on 2026-09-29 verified that Railway overwrites
`X-Real-IP` to the visitor's address on the Railway URL, even when the caller
supplies another value. This is the shared
identity source for HTTP, WebSockets and game rewards. Railway's XFF chain also
contains another edge address, so selecting its rightmost value gives the wrong
identity. `CF-Connecting-IP` is ignored because direct Railway callers can forge
it. See [Railway's request headers](https://docs.railway.com/networking/public-networking/specs-and-limits).

Through the tunnel there is no Railway hop: `cloudflared` connects from loopback,
so the peer address would be the tunnel itself for every player. The supervisor
therefore resolves the visitor from the Cloudflare-set `CF-Connecting-IP` (the
edge overwrites any player value) and passes it in `x-lined-client-ip`, which it
strips from every incoming request on both listeners. `clientIp` accepts that
header only from a loopback peer, so a public port cannot forge it. HTTP,
WebSockets and game identity all use it.

Outside Railway, configure only append-only proxy hops that cannot be bypassed;
the default trusts no proxy. Do not increase `TRUST_PROXY_HOPS` to expose
client-supplied headers.

The cookie session expires after 30 days on the server, and session tokens are
stored as SHA-256 hashes. Existing sessions older than that require a new login.
Metrics bearer tokens authorize only reads under `/api/admin/metrics/`.

Run `lined run test:security`, `lined run typecheck`, `lined run lint` and
`lined pm audit` before shipping. The client build is what the
[Image workflow](../.github/workflows/image.yml) runs on every push to `master`
(and again after each toolchain rebuild); a local `lined run build` needs the
toolchain, as described above. CodeQL analyzes JavaScript/TypeScript on pull
requests and weekly. GitHub dependency alerts, security updates, secret scanning
and push protection must remain enabled.
