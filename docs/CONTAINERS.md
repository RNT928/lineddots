# The split stack: one container per part, one tunnel per container

`docker-compose.yml` runs Lined as six containers on one host. Five are public,
and each one has its own Cloudflare tunnel and its own subdomain. The sixth is
the database, and it is internal only.

```
browser
  │  lined.win           ── tunnel ── site      pages, shell, /api, its own matches
  │  chat.lined.win      ── tunnel ── chat      /api/chat, /ws/chat
  │  replays.lined.win   ── tunnel ── replays   /api/replays, /api/match-replays
  │  server1.lined.win   ── tunnel ── game      /api/node/room, /ws/lined
  │  server2.lined.win   ── tunnel ── game2     /api/node/room, /ws/lined
  └  (nothing)                         db        PostgreSQL, compose network only
```

Nothing publishes a port. Each container dials out to Cloudflare, and Cloudflare
sends the traffic back in, so the host needs no open inbound port and no public
IP.

## 1. One container serves one part

A container serves only the parts its `LINED_SERVICES` names. Unset means `all`:
one process serves everything, which is the single-container server. Nothing in
the stack serves "all" — that is the point of the split.

| Container | `LINED_SERVICES` | Serves | Does not serve |
| --- | --- | --- | --- |
| site | `web,api,game` | The client (`dist/`), the shell, the server-rendered pages, every `/api` route except chat and replays, and the matches it hosts itself | chat, replays |
| chat | `chat` | `/api/chat/*`, `/ws/chat` | everything else |
| replays | `replays` | `/api/replays`, `/api/match-replays` (upload and download) | everything else |
| game, game2 | `game` | `/api/node/room`, `/ws/lined` | pages, API, chat, replays |
| db | — | PostgreSQL | — |

A container refuses the sockets and the routes of a part it does not run. Ask
the chat container for `/ws/lined` and it closes the socket; ask it for `/api/stats`
and it answers 404.

## 2. Every feature, and where it runs

| Feature | Container |
| --- | --- |
| The client bundle, the SPA shell, `/play`, `/download`, the labs | site |
| Server-rendered pages: leaderboards, profiles `/u/<name>`, support tickets, search pages | site |
| Accounts, login, sessions, second factors, passkeys | site |
| Lobby, play now, ranked, private rooms, friends, presence, live counts | site |
| The match socket for a match the site hosts (ranked, private, the fallback) | site |
| Community chat: history, posting, typing, who is online | chat |
| Shared replays and match replays: upload, download, `/r/<id>` data | replays |
| Public matches placed by load | game, game2 |
| The admin API and `/admin` (staff, economy, bans, ticket replies, the server list) | site |
| Stats, leaderboard reads, weekly challenge, telemetry, feedback, anti-cheat reports | site |
| Under-attack mode and its proof-of-work gate | site |
| The store: accounts, stats, rooms, chat, replays | db |

## 3. How the browser reaches five origins

The client is built once. The site container serves `/lined-endpoints.js`, a
small same-origin file that says where the other parts answer:

```js
self.__LINED_ENDPOINTS__ = {
  chat: 'https://chat.lined.win',
  replays: 'https://replays.lined.win',
  game: 'https://server1.lined.win',
};
```

`src/backend.ts` reads it at startup: `apiFetch` (everything on the site),
`chatApiFetch`, `replayApiFetch`, `chatServerUrl`, and the match origin a placed
room carries. With nothing set, every URL is same-origin as before.

Three settings make a cross-subdomain request work:

- `COOKIE_DOMAIN` (`lined.win`): the session cookie belongs to every subdomain,
  so a login on the site is valid on the chat, on replays and on a match server.
  The subdomains share one registrable domain, so `SameSite=Lax` still sends the
  cookie and still blocks other sites.
- `LINED_WEB_ORIGINS`: the site's origin. The chat, replays and game containers
  answer its CORS preflight with credentials and accept its state-changing
  calls. Any other origin gets no CORS headers and is refused.
- `LINED_NETWORK_ORIGINS`: every public origin of the stack. The page's
  connection policy and each container's socket origin check read it. A match
  placed on server2 needs `server2` in this list.

## 4. Tunnels

One tunnel per container, one public hostname per tunnel. Do not attach two
containers to one tunnel: Cloudflare picks a connector, not a machine, so a
request can land where the work is not.

Per container:

1. Cloudflare → **Networks → Tunnels → Create a tunnel**, copy the token.
2. Put the token in `.env` (`SITE_TUNNEL_TOKEN`, `CHAT_TUNNEL_TOKEN`,
   `REPLAYS_TUNNEL_TOKEN`, `GAME_TUNNEL_TOKEN`, `GAME2_TUNNEL_TOKEN`).
3. Add one **public hostname** to that tunnel: the hostname from the table
   above, service `HTTP` → `localhost:8787`.
4. Keep the proxy on (orange cloud). Do not add your own A/AAAA records.
5. WebSockets pass through a proxied record with no extra setting.

| Hostname | Type | Content | Proxy |
| --- | --- | --- | --- |
| `lined.win` | CNAME | `<tunnel-site>.cfargotunnel.com` | Proxied |
| `chat.lined.win` | CNAME | `<tunnel-chat>.cfargotunnel.com` | Proxied |
| `replays.lined.win` | CNAME | `<tunnel-replays>.cfargotunnel.com` | Proxied |
| `server1.lined.win` | CNAME | `<tunnel-game>.cfargotunnel.com` | Proxied |
| `server2.lined.win` | CNAME | `<tunnel-game2>.cfargotunnel.com` | Proxied |

## 5. Start it

```
cp .env.stack.example .env      # fill in the tokens, the secrets and the domains
docker compose up -d --build
docker compose ps               # every service healthy
docker compose logs -f site     # "Lined server ready … (web + api + game)"
```

The image is the same for every app container: compose builds it once (`site`)
and reuses it.

`SELF_UPDATE=0` is set on purpose. The supervisor replays the app without
replacing the container, which is right for one container that owns the port.
Here each container owns its own port, so update by rebuilding the stack.

### Fewer containers

Delete a service and its tunnel token; the rest keep running.

- Drop `game2` for one region. Add it back when a second machine pays for itself.
- Drop `replays`: clear `LINED_REPLAYS_ORIGIN` and the site serves them again.
- Drop `chat`: clear `LINED_CHAT_ORIGIN` and set `LINED_SERVICES=web,api,game,chat`
  on the site.

## 6. What stays on the site, and why

- **The pages and the API are one container.** Under-attack mode arms and lifts
  itself from page traffic, and the switch that turns it on lives in the API.
  Split across two processes it would gate one container and be switched on the
  other.
- **The admin API is on the site.** It kicks players, ends live matches and reads
  the match tables, so it has to share a process with the match socket. If you
  want it behind Cloudflare Access, put a WAF rule on `/api/admin*` and `/admin`
  for `lined.win`; do not move it to its own container.
- **The site keeps a match socket.** Ranked duels and private rooms need both
  players (or the invite code) on one machine, and they stay where the lobby is.
  The site is also the fallback when no game container answers, so a game
  container outage degrades to one machine instead of a dead lobby.
- **The database has no tunnel.** It has no public hostname and no port on the
  host. Only the app containers reach it, on the compose network.

## 7. Check it

- `https://lined.win/api/health` → `{"ok":true,"build":true}`.
- `https://chat.lined.win/api/health`, `https://replays.lined.win/api/health`,
  `https://server1.lined.win/api/health`, `https://server2.lined.win/api/health`
  → all `ok`.
- `/api/chat` on the site answers 404 (the chat container owns it), and
  `/ws/lined` on the chat container closes.
- Sign in on `lined.win`, open `/chat`: the message list loads from
  `chat.lined.win`, and the socket badge says live.
- Share a replay: the link is `/r/<id>` on the site, and the bytes come from
  `replays.lined.win`.
- Create a public match: the lobby card shows `server1` or `server2`, and the
  match joins on that hostname.
- `/admin → Operate → Servers` lists both game containers with their players and
  the time of their last beat.
