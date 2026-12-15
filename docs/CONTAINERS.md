# The split stack: one container per part, one tunnel per container

`docker-compose.yml` runs Lined as eleven containers on one host. Each one has its
own Cloudflare tunnel and its own subdomain.

```
browser / admin
  │  lined.win           ── tunnel ── site        pages, shell, core API, its matches
  │  auth.lined.win      ── tunnel ── auth        sign in, 2FA, passkeys, email
  │  player.lined.win    ── tunnel ── player      stats, profile, shop, ranked
  │  economy.lined.win   ── tunnel ── economy     inventory, cases, market, trades
  │  moderation.lined.win ─ tunnel ── moderation  verdict, reports, telemetry
  │  posture.lined.win   ── tunnel ── provider    Cloudflare One posture score
  │  chat.lined.win      ── tunnel ── chat        /api/chat, /ws/chat
  │  replays.lined.win   ── tunnel ── replays   /api/replays, /api/match-replays
  │  server1.lined.win   ── tunnel ── game      /api/node/room, /ws/lined
  │  server2.lined.win   ── tunnel ── game2     /api/node/room, /ws/lined
  └  db.lined.win (TCP)  ── tunnel ── db        PostgreSQL
```

Nothing publishes a port. Each container dials out to Cloudflare, and Cloudflare
sends the traffic back in, so the host needs no open inbound port and no public
IP.

Ten images:

| Image | Dockerfile | Container |
| --- | --- | --- |
| `ghcr.io/lineddots/lineddots` | [`Dockerfile`](../Dockerfile) | site — the client, the shell, the core API and its own matches |
| `ghcr.io/lineddots/lined-auth` | [`service.Dockerfile`](../service.Dockerfile) | auth — sign in, 2FA, passkeys, email |
| `ghcr.io/lineddots/lined-player` | [`service.Dockerfile`](../service.Dockerfile) | player — stats, profile, shop, ranked |
| `ghcr.io/lineddots/lined-economy` | [`service.Dockerfile`](../service.Dockerfile) | economy — inventory, cases, market, trades |
| `ghcr.io/lineddots/lined-moderation` | [`service.Dockerfile`](../service.Dockerfile) | moderation — verdict, anti-cheat, feedback |
| `ghcr.io/lineddots/lined-chat` | [`service.Dockerfile`](../service.Dockerfile) | chat — chat API and socket |
| `ghcr.io/lineddots/lined-replays` | [`service.Dockerfile`](../service.Dockerfile) | replays — replay upload and download |
| `ghcr.io/lineddots/lined-provider` | [`provider.Dockerfile`](../provider.Dockerfile) | provider — the Cloudflare posture poll, no client, no `dist/` |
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
| `lined-provider` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-game` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |
| `lined-db` | [`containers.yml`](../.github/workflows/containers.yml) | any push to `master`, or a new toolchain |

`docker compose up --build` builds the images locally under those same names;
`docker compose up` pulls them instead. Set `LINED_APP_IMAGE`,
`LINED_AUTH_IMAGE`, `LINED_PLAYER_IMAGE`, `LINED_ECONOMY_IMAGE`,
`LINED_MODERATION_IMAGE`, `LINED_CHAT_IMAGE`, `LINED_REPLAYS_IMAGE`,
`LINED_PROVIDER_IMAGE`, `LINED_GAME_IMAGE` or `LINED_DB_IMAGE` to use another
registry.

## 1. One container serves one part

Each image bakes its `LINED_SERVICES` value in at build time: the site image runs
`web,api,game`, and each service target runs its own part. Each service image
copies only its own folder under `server/services` plus the shared server files.
It does not copy the other services. Nothing in the stack serves "all" — that is
the point of the split.

| Container | `LINED_SERVICES` | Serves | Does not serve |
| --- | --- | --- | --- |
| site | `web,api,game` | The client (`dist/`), the shell, the server-rendered pages, the core API (lobby, friends, release, subscription, admin), and the matches it hosts itself | auth, player, economy, moderation, chat, replays |
| auth | `auth` | `/api/auth/*`: sign in, register, logout, password, 2FA, passkeys, email links, the robot check | everything else |
| player | `player` | `/api/stats`, `/api/profile`, `/api/season`, `/api/equip`, `/api/shop`, `/api/challenges`, `/api/challenge`, `/api/leaderboard`, `/api/ranked` | everything else |
| economy | `economy` | `/api/inventory`, `/api/cases`, `/api/inbox`, `/api/codes`, `/api/market`, `/api/trades`, `/api/players/:name/inventory` | everything else |
| moderation | `moderation` | `/api/verdict`, `/api/anticheat/*`, `/api/telemetry`, `/api/feedback` | everything else |
| provider | `provider` | `POST /` and `POST /posture`: the Cloudflare One posture poll ([docs](POSTURE-PROVIDER.md)) | everything else |
| chat | `chat` | `/api/chat/*`, `/ws/chat` | everything else |
| replays | `replays` | `/api/replays`, `/api/match-replays` (upload and download) | everything else |
| game, game2 | `game` | `/api/node/room`, `/ws/lined` | pages, API, chat, replays |
| db | — | PostgreSQL on `db:5432` and on `db.lined.win` | — |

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
| Cloudflare One device posture score for a device's Lined account | provider |
| Under-attack mode and its proof-of-work gate | site |
| The store: accounts, stats, rooms, chat, replays | db |

## 3. How the browser reaches five origins

The client is built once. The site container serves `/lined-endpoints.js`, a
small same-origin file that says where the other parts answer:

```js
self.__LINED_ENDPOINTS__ = {
  auth: 'https://auth.lined.win',
  player: 'https://player.lined.win',
  economy: 'https://economy.lined.win',
  moderation: 'https://moderation.lined.win',
  chat: 'https://chat.lined.win',
  replays: 'https://replays.lined.win',
  game: 'https://server1.lined.win',
};
```

`src/backend.ts` reads it at startup and routes each `/api` path to its origin
from one prefix table, so a call site names only the path. `apiFetch` covers the
site and the table, and `authApiFetch`, `chatApiFetch` and `replayApiFetch` stay
for the paths that must not drift. `chatServerUrl` and the match origin a placed
room carries come from the same file. With nothing set, every URL is on the
same origin as before.

A passkey belongs to the page, not to the host that answers the ceremony: the
browser signs the site's origin, so `LINED_RP_ID` is `lined.win` and the auth
container checks against `LINED_WEB_ORIGINS` (`https://lined.win`). Without it,
a passkey made on the site would be refused on `auth.lined.win`.

The compose file fixes these values for lined.win. They do not live in `.env`:

- `COOKIE_DOMAIN=lined.win`: the session cookie belongs to every subdomain, so a
  login on the site is valid on the chat, on replays and on a match server. The
  subdomains share one registrable domain, so `SameSite=Lax` still sends the
  cookie and still blocks other sites.
- `LINED_WEB_ORIGINS=https://lined.win`: the site's origin. The chat, replays and
  game containers answer its CORS preflight with credentials and accept its
  state-changing calls. Any other origin gets no CORS headers and is refused.
- `LINED_NETWORK_ORIGINS`: every public origin of the stack
  (`lined.win`, `auth`, `player`, `economy`, `moderation`, `chat`, `replays`,
  `server1`, `server2`), fixed in compose. The page's connection policy and each
  container's socket origin check read it.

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
| `lined.win` | CNAME | `<tunnel-site>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `auth.lined.win` | CNAME | `<tunnel-auth>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `player.lined.win` | CNAME | `<tunnel-player>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `economy.lined.win` | CNAME | `<tunnel-economy>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `moderation.lined.win` | CNAME | `<tunnel-moderation>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `posture.lined.win` | CNAME | `<tunnel-provider>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `chat.lined.win` | CNAME | `<tunnel-chat>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `replays.lined.win` | CNAME | `<tunnel-replays>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `server1.lined.win` | CNAME | `<tunnel-game>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `server2.lined.win` | CNAME | `<tunnel-game2>.cfargotunnel.com` | HTTP `localhost:8787` | Proxied |
| `db.lined.win` | CNAME | `<tunnel-db>.cfargotunnel.com` | TCP `localhost:5432` | Proxied |

### Reaching the database

The store is not a web service, so it has no browser URL. A client opens a local
port through the tunnel and then speaks PostgreSQL to that port:

```
cloudflared access tcp --hostname db.lined.win --url 127.0.0.1:5432
psql "postgres://lined:<password>@127.0.0.1:5432/lined"
```

- The app containers never use the tunnel: they dial `db:5432` on the compose
  network.
- The hostname is only useful with `cloudflared access`, and PostgreSQL asks for
  the password from every remote client. Use a long password, and rotate it if
  it ever leaves your machine.
- If you do not want a public hostname for the store, leave `DB_TUNNEL_TOKEN`
  empty: the container then runs plain PostgreSQL on the compose network.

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

`SELF_UPDATE=0` is set on purpose. The supervisor replays the app without
replacing the container, which is right for one container that owns the port.
Here each container owns its own port, so update by rebuilding the stack.

### Fewer containers

Delete a service and its tunnel token; the rest keep running.

- Drop `game2` for one region. Add it back when a second machine pays for itself.
- Drop `auth`, `player`, `economy` or `moderation`: remove the service, its
  tunnel token and its origin in the compose file's fixed values, only if you do
  not need that feature. The site image does not copy those routes, so it cannot
  serve them.
- Drop `replays`: remove the service and its tunnel token only if you do not need
  shared replays. The site image does not copy the replay routes.
- Drop `chat`: remove the service and its tunnel token only if you do not need
  chat. The site image does not copy the chat routes.
- Drop the database's public hostname: leave `DB_TUNNEL_TOKEN` empty. The `db`
  container keeps its own `db.Dockerfile`; only its tunnel stops.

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
  for `lined.win`; do not move it to its own container.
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
- **The database keeps its tunnel optional.** The app containers reach it as
  `db:5432` on the compose network; `db.lined.win` exists for a human with
  `cloudflared access` and `psql`. It is a TCP hostname, behind the password, and
  it publishes no port on the host.

## 7. Check it

- `https://lined.win/api/health` → `{"ok":true,"build":true}`.
- `https://auth.lined.win/api/health`, `https://player.lined.win/api/health`,
  `https://economy.lined.win/api/health`, `https://moderation.lined.win/api/health`,
  `https://posture.lined.win/api/health`,
  `https://chat.lined.win/api/health`, `https://replays.lined.win/api/health`,
  `https://server1.lined.win/api/health`, `https://server2.lined.win/api/health`
  → all `ok`.
- `/api/chat`, `/api/auth/me`, `/api/stats` and `/api/inventory` on the site
  answer 404 (their containers own them), and `/ws/lined` on the chat container
  closes.
- Sign in on `lined.win`: the request goes to `auth.lined.win`, the session
  cookie is set for `lined.win`, and a page reload keeps you signed in.
- Open `/chat`: the message list loads from `chat.lined.win`, and the socket
  badge says live.
- Share a replay: the link is `/r/<id>` on the site, and the bytes come from
  `replays.lined.win`.
- Create a public match: the lobby card shows `server1` or `server2`, and the
  match joins on that hostname.
- `/admin → Operate → Servers` lists both game containers with their players and
  the time of their last beat.
- `https://posture.lined.win/` → the provider's score table. A `POST` with a
  signed-in Lined address scores `100`. Full setup in
  [POSTURE-PROVIDER.md](POSTURE-PROVIDER.md).
- `docker compose exec db pg_isready -U lined` → `accepting connections`. With
  `DB_TUNNEL_TOKEN` set, `cloudflared access tcp --hostname db.lined.win --url
  127.0.0.1:5432` opens the same store from your machine.
