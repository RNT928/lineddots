# The split stack: one container per part, one tunnel per container

`docker-compose.yml` runs Lined as ten Lined containers on one host, plus a
small `updater` container. Each Lined container has its own Cloudflare tunnel and
its own subdomain.

```
browser / admin
  │  lineddots.win           ── tunnel ── site        pages, shell, core API, its matches
  │  auth.lineddots.win      ── tunnel ── auth        sign in, 2FA, passkeys, email
  │  player.lineddots.win    ── tunnel ── player      stats, profile, shop, ranked
  │  economy.lineddots.win   ── tunnel ── economy     inventory, cases, market, trades
  │  moderation.lineddots.win ─ tunnel ── moderation  verdict, reports, telemetry
  │  chat.lineddots.win      ── tunnel ── chat        /api/chat, /ws/chat
  │  replays.lineddots.win   ── tunnel ── replays   /api/replays, /api/match-replays
  │  server1.lineddots.win   ── tunnel ── game      /api/node/room, /ws/lined
  │  server2.lineddots.win   ── tunnel ── game2     /api/node/room, /ws/lined
  └  db.lineddots.win (TCP)  ── tunnel ── db        PostgreSQL
```

The `updater` container has no tunnel. It mounts the Docker socket and watches
only `db` through a label. The app containers update themselves in process.

Nothing publishes a port. Each container dials out to Cloudflare, and Cloudflare
sends the traffic back in, so the host needs no open inbound port and no public
IP.

Nine images:

| Image | Dockerfile | Container |
| --- | --- | --- |
| `ghcr.io/lineddots/lineddots` | [`Dockerfile`](../Dockerfile) | site — the client, the shell, the core API and its own matches |
| `ghcr.io/lineddots/lined-auth` | [`service.Dockerfile`](../service.Dockerfile) | auth — sign in, 2FA, passkeys, email |
| `ghcr.io/lineddots/lined-player` | [`service.Dockerfile`](../service.Dockerfile) | player — stats, profile, shop, ranked |
| `ghcr.io/lineddots/lined-economy` | [`service.Dockerfile`](../service.Dockerfile) | economy — inventory, cases, market, trades |
| `ghcr.io/lineddots/lined-moderation` | [`service.Dockerfile`](../service.Dockerfile) | moderation — verdict, anti-cheat, feedback |
| `ghcr.io/lineddots/lined-chat` | [`service.Dockerfile`](../service.Dockerfile) | chat — chat API and socket |
| `ghcr.io/lineddots/lined-replays` | [`service.Dockerfile`](../service.Dockerfile) | replays — replay upload and download |
| `ghcr.io/lineddots/lined-game` | [`game.Dockerfile`](../game.Dockerfile) | game, game2 — the match server only, no client, no `dist/` |
| `ghcr.io/lineddots/lined-db` | [`db.Dockerfile`](../db.Dockerfile) | db — PostgreSQL plus its tunnel connector |

GitHub's **Packages** list shows published images, not running containers. Each
service has its own image, so the package name matches the service. The
workflows publish them:

| Package | Workflow | Rebuilds when |
| --- | --- | --- |
| `lined-toolchain` | [`toolchain.yml`](../.github/workflows/toolchain.yml) | `tooling/lined` or `toolchain.Dockerfile` changes |
| `lineddots` | [`image.yml`](../.github/workflows/image.yml) | any push to `master`, or a new toolchain |
| `lined-auth` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-player` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-economy` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-moderation` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-chat` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-replays` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-game` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-db` | [`containers.yml`](../.github/workflows/containers.yml) | `db.Dockerfile` or `scripts/db-entrypoint.sh` changes |

`docker compose up --build` builds the images locally under those same names;
`docker compose up` pulls them instead.

## 1. One container serves one part

Each image contains only the files for its part. The server reads the files on
disk and starts the part they belong to. A service image has only its own folder
under `server/services` plus the shared server files. The site image has none and
runs `web,api,game`. A game image has none and no `dist/`. Local
development has every folder, so it runs all parts. Nothing in the stack serves
"all" — that is the point of the split.

| Container | Serves | Does not serve |
| --- | --- | --- |
| site | The client (`dist/`), the shell, the server-rendered pages, the core API (lobby, friends, release, subscription, admin), and the matches it hosts itself | auth, player, economy, moderation, chat, replays |
| auth | `/api/auth/*`: sign in, register, logout, password, 2FA, passkeys, email links, the robot check | everything else |
| player | `/api/stats`, `/api/profile`, `/api/season`, `/api/equip`, `/api/shop`, `/api/challenges`, `/api/challenge`, `/api/leaderboard`, `/api/ranked` | everything else |
| economy | `/api/inventory`, `/api/cases`, `/api/inbox`, `/api/codes`, `/api/market`, `/api/trades`, `/api/players/:name/inventory` | everything else |
| moderation | `/api/verdict`, `/api/anticheat/*`, `/api/telemetry`, `/api/feedback` | everything else |
| chat | `/api/chat/*`, `/ws/chat` | everything else |
| replays | `/api/replays`, `/api/match-replays` (upload and download) | everything else |
| game, game2 | `/api/node/room`, `/ws/lined` | pages, API, chat, replays |
| db | PostgreSQL on `db:5432` and on `db.lineddots.win` | — |

A container refuses the sockets and the routes of a part it does not run. Ask
the chat container for `/ws/lined` and it closes the socket; ask it for `/api/stats`
and it answers 404.

## 2. Every feature, and where it runs

| Feature | Container |
| --- | --- |
| The client bundle, the SPA shell, `/play`, `/download`, the labs | site |
| Server-rendered pages: leaderboards, profiles `/u/<name>`, support tickets, search pages | site |
| Accounts, sign in, register, logout, password change, sessions | auth |
| Second factors (authenticator app, recovery codes) and passkeys | auth |
| Email links: confirm an address, verify, forgot and reset a password | auth |
| The robot check on register and sign in | auth |
| Lobby, play now, ranked, private rooms, friends, presence, live counts | site |
| The match socket for a match the site hosts (ranked, private, the fallback) | site |
| Community chat: history, posting, typing, who is online | chat |
| Shared replays and match replays: upload, download, `/r/<id>` data | replays |
| Public matches placed by load | game, game2 |
| The admin API and `/admin` (staff, economy, bans, ticket replies, the server list) | site |
| Career stats, profile, season, shop, equip, weekly challenge, leaderboard, ranked | player |
| Inventory, cases, inbox, credits, market, trades | economy |
| Verdict review queue, anti-cheat reports, telemetry, feedback | moderation |
| Under-attack mode and its proof-of-work gate | site |
| The store: accounts, stats, rooms, chat, replays | db |
| Field-level encryption of selected columns: account emails, email links, TOTP secrets, private mail, chat messages, support tickets | all app containers (`server/db-crypto.ts`) |

## 3. How the browser reaches five origins

The client is built once. The site container serves `/lined-endpoints.js`, a
small same-origin file that says where the other parts answer:

```js
self.__LINED_ENDPOINTS__ = {
  auth: 'https://auth.lineddots.win',
  player: 'https://player.lineddots.win',
  economy: 'https://economy.lineddots.win',
  moderation: 'https://moderation.lineddots.win',
  chat: 'https://chat.lineddots.win',
  replays: 'https://replays.lineddots.win',
  game: 'https://server1.lineddots.win',
};
```

`src/backend.ts` reads it at startup and routes each `/api` path to its origin
from one prefix table, so a call site names only the path. `apiFetch` covers the
site and the table, and `authApiFetch`, `chatApiFetch` and `replayApiFetch` stay
for the paths that must not drift. `chatServerUrl` and the match origin a placed
room carries come from the same file. With nothing set, every URL is on the
same origin as before.

A passkey belongs to the page, not to the host that answers the ceremony: the
browser signs the site's origin, so the passkey domain is `lineddots.win` and the
auth container checks against the site origin `https://lineddots.win`. Without it,
a passkey made on the site would be refused on `auth.lineddots.win`.

The server derives these values from the `lineddots.win` domain. They do not live
in `.env`:

- The session cookie belongs to `lineddots.win` and every subdomain, so a login
  on the site is valid on the chat, on replays and on a match server. The
  subdomains share one registrable domain, so `SameSite=Lax` still sends the
  cookie and still blocks other sites.
- `https://lineddots.win` is the page origin. The chat, replays and game
  containers answer its CORS preflight with credentials and accept its
  state-changing calls. Any other origin gets no CORS headers and is refused.
- The network origins are every public origin of the stack
  (`lineddots.win`, `auth`, `player`, `economy`, `moderation`, `chat`, `replays`,
  `server1`, `server2`). The page's connection policy and each container's
  socket origin check read them.

## 4. Tunnels

One tunnel per container, one public hostname per tunnel. Do not attach two
containers to one tunnel: Cloudflare picks a connector, not a machine, so a
request can land where the work is not.

Per container:

1. Cloudflare → **Networks → Tunnels → Create a tunnel**, copy the token.
2. Put the token in `.env` (`SITE_TUNNEL_TOKEN`, `AUTH_TUNNEL_TOKEN`,
   `PLAYER_TUNNEL_TOKEN`, `ECONOMY_TUNNEL_TOKEN`, `MODERATION_TUNNEL_TOKEN`,
   `CHAT_TUNNEL_TOKEN`, `REPLAYS_TUNNEL_TOKEN`, `GAME_TUNNEL_TOKEN`,
   `GAME2_TUNNEL_TOKEN`, `DB_TUNNEL_TOKEN`).
3. Add one **public hostname** to that tunnel: the hostname from the table
   above. The web containers use `HTTP` → `localhost:8787`; the database uses
   `TCP` → `localhost:5432`.
4. Keep the proxy on (orange cloud). Do not add your own A/AAAA records.
5. WebSockets pass through a proxied record with no extra setting.

| Hostname | Type | Content | Service | Proxy |
| --- | --- | --- | --- | --- |
| `lineddots.win` | CNAME | `<tunnel-site>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `auth.lineddots.win` | CNAME | `<tunnel-auth>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `player.lineddots.win` | CNAME | `<tunnel-player>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `economy.lineddots.win` | CNAME | `<tunnel-economy>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `moderation.lineddots.win` | CNAME | `<tunnel-moderation>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `chat.lineddots.win` | CNAME | `<tunnel-chat>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `replays.lineddots.win` | CNAME | `<tunnel-replays>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `server1.lineddots.win` | CNAME | `<tunnel-game>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `server2.lineddots.win` | CNAME | `<tunnel-game2>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `db.lineddots.win` | CNAME | `<tunnel-db>.cfargotunnel.com` | TCP `localhost:5432` | Proxied |

### Reaching the database

The store is not a web service, so it has no browser URL. A client opens a local
port through the tunnel and then speaks PostgreSQL to that port:

```
cloudflared access tcp --hostname db.lineddots.win --url 127.0.0.1:5432
psql "postgres://<user>:<password>@127.0.0.1:5432/<database>"
# Compose container roles: user lined, database lined.
```

- Compose containers use `db:5432` on the compose network through
  `DATABASE_URL`. Without `DATABASE_URL` (for example on Railway), every app
  container starts `cloudflared access tcp --hostname db.lineddots.win --url
  127.0.0.1:5432` and builds the connection from the shared
  `POSTGRES_PASSWORD`. The role and database come from `POSTGRES_USER` and
  `POSTGRES_DB`; both default to `postgres`, the stock db image default. The app
  also starts that proxy itself when the local port is closed, so a self-updated
  release works in an older container image.
- A human connects to `db.lineddots.win` with `cloudflared access`, and
  PostgreSQL asks for the password from every remote client. Use a long
  password, and rotate it if it ever leaves your machine.
- `DB_TUNNEL_TOKEN` is required. The `db` container always starts its own
  tunnel connector for `db.lineddots.win`.

## 5. Start it

```
cp .env.stack.example .env      # fill in the tokens, the secrets and the domains
docker compose up -d --build
docker compose ps               # every service healthy
docker compose logs -f site     # "Lined server ready … (web + api + game)"
```

The images are in GitHub Container Registry. If the package stays private, log in
once before pulling (`docker compose pull` instead of `--build`):

```
echo "<a token with read:packages>" | docker login ghcr.io -u <your-user> --password-stdin
```

The site uses `lineddots`. Each other app container has its own image, built from
its own target in `service.Dockerfile` (`auth`, `player`, `economy`,
`moderation`, `chat` or `replays`).

Every app image runs the supervisor, and self-update is on by default. The
supervisor owns the port and runs the app behind it. Admin → Update shows the
other compose containers and can turn self-update on or off for each one. Update
by rebuilding the stack for changes that need a new image.

The `db` container has no app supervisor. A small `updater` service runs
`ghcr.io/nicholas-fedor/watchtower`, which pulls a new `lined-db:latest` image
and recreates `db` when its digest changes. It watches only the labeled `db`
service. `db.Dockerfile` pins PostgreSQL 17, so automatic updates stay within
that major version; a major upgrade needs a dump and restore by hand.

The `updater` mounts `/var/run/docker.sock`. That socket gives the container
root-level control of the Docker host, so keep the host private and treat access
to the Docker daemon as admin access. If `lined-db` is a private GHCR package,
give the updater registry credentials or run `docker login` on the host and
mount the Docker config into the updater container.

### Fewer containers

Delete a service and its tunnel token; the rest keep running.

- Drop `game2` for one region. Add it back when a second machine pays for itself.
- Drop `auth`, `player`, `economy` or `moderation`: remove the service and its
  tunnel token only if you do not need that feature. The site image does not copy
  those routes, so it cannot serve them.
- Drop `replays`: remove the service and its tunnel token only if you do not need
  shared replays. The site image does not copy the replay routes.
- Drop `chat`: remove the service and its tunnel token only if you do not need
  chat. The site image does not copy the chat routes.

## 6. What stays on the site, and why

- **The pages and the API are one container.** Under-attack mode arms and lifts
  itself from page traffic, and the switch that turns it on lives in the API.
  Split across two processes it would gate one container and be switched on the
  other.
- **Sign-in, 2FA, passkeys, email and the robot check are one container.** A
  login that asks for a second factor mints a ticket in memory, and the step
  that redeems it must read the same memory. The robot check works the same way.
  Keeping them together also means the brute-force limits see every attempt.
- **The admin API is on the site.** It kicks players, ends live matches and reads
  the match tables, so it has to share a process with the match socket. If you
  want it behind Cloudflare Access, put a WAF rule on `/api/admin*` and `/admin`
  for `lineddots.win`; do not move it to its own container.
- **Support ticket pages are on the site.** They are HTML forms at
  `/support/ticket`, reached from the site and from email links, and a form POST
  cannot follow a redirect to another hostname without losing its body. The
  ticket API behind them is part of the admin API, so it stays with it.
- **The lobby, friends, release notes and the subscription are on the site.**
  Friends read live presence out of the match socket table, and the lobby needs
  the live counts; both come from the process that hosts the matches.
- **The site keeps a match socket.** Ranked duels and private rooms need both
  players (or the invite code) on one machine, and they stay where the lobby is.
  The site is also the fallback when no game container answers, so a game
  container outage degrades to one machine instead of a dead lobby.
- **The database has its own tunnel.** Compose containers reach it as
  `db:5432` on the compose network. Each app container also runs a local
  `cloudflared access` proxy to `db.lineddots.win` at `127.0.0.1:5432`, so a
  deployment without `DATABASE_URL` still uses the shared Postgres store. It is
  behind the password and publishes no port on the host. If the hostname has a
  Cloudflare Access policy, set the same `TUNNEL_SERVICE_TOKEN_ID` and
  `TUNNEL_SERVICE_TOKEN_SECRET` on every app container.
- **Every app container uses the shared Postgres store.** Production refuses to
  start without `DATABASE_URL` or `POSTGRES_PASSWORD`, so a missing variable
  cannot silently fall back to a container-local SQLite file and split accounts
  or sessions across services.
- **Only selected fields are encrypted, not the whole database.** App containers
  encrypt sensitive columns with AES-256-GCM using `LINED_DB_ENCRYPTION_KEY`:
  account emails (plus a keyed lookup hash), email-link addresses, TOTP secrets,
  private mail, chat messages and support-ticket text. Older plaintext rows are
  encrypted on boot. Keep the key safe and the same on every app container;
  without it in production the app refuses to start, and a different key cannot
  read the old values.

## 7. Check it

- `https://lineddots.win/api/health` → `{"ok":true,"build":true}`.
- `https://auth.lineddots.win/api/health`, `https://player.lineddots.win/api/health`,
  `https://economy.lineddots.win/api/health`, `https://moderation.lineddots.win/api/health`,
  `https://chat.lineddots.win/api/health`, `https://replays.lineddots.win/api/health`,
  `https://server1.lineddots.win/api/health`, `https://server2.lineddots.win/api/health`
  → all `ok`.
- `/api/chat`, `/api/auth/me`, `/api/stats` and `/api/inventory` on the site
  answer 404 (their containers own them), and `/ws/lined` on the chat container
  closes.
- Sign in on `lineddots.win`: the request goes to `auth.lineddots.win`, the session
  cookie is set for `lineddots.win`, and a page reload keeps you signed in.
- Open `/chat`: the message list loads from `chat.lineddots.win`, and the socket
  badge says live.
- Share a replay: the link is `/r/<id>` on the site, and the bytes come from
  `replays.lineddots.win`.
- Create a public match: the lobby card shows `server1` or `server2`, and the
  match joins on that hostname.
- `/admin → Operate → Servers` lists both game containers with their players and
  the time of their last beat.
- `docker compose exec db pg_isready -U lined` → `accepting connections`. With
  `cloudflared access tcp --hostname db.lineddots.win --url 127.0.0.1:5432`
  opens the same store from your machine.
