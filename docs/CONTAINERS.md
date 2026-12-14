# The split stack: one container per part, one tunnel per container

`docker-compose.yml` runs Lined as four containers on one host. Three of them are
public, and each one has its own Cloudflare tunnel and its own subdomain. The
fourth is the database, and it is internal only.

```
browser
  │  lined.win            ── tunnel ── site   pages, shell, /api, its own matches
  │  chat.lined.win       ── tunnel ── chat   /api/chat, /ws/chat
  │  server1.lined.win    ── tunnel ── game   /api/node/room, /ws/lined
  └  (nothing)                            db   PostgreSQL, compose network only
```

Nothing publishes a port. Each container dials out to Cloudflare, and Cloudflare
sends the traffic back in, so the host needs no open inbound port and no public
IP.

## 1. What each container runs

One image, three roles. `LINED_SERVICES` chooses the parts a container starts
(`server/index.ts`). Unset means `all`: the single-container server, unchanged.

| Container | `LINED_SERVICES` | Serves |
| --- | --- | --- |
| site | `web,api,game` | The client (`dist/`), the SPA shell, the server-rendered pages, every `/api` route, and the matches it hosts itself (ranked, private, and the fallback when no game container answers) |
| chat | `chat` | `/api/chat/*` and `/ws/chat` |
| game | `game` | `/api/node/room` and `/ws/lined`; placement sends public matches here |
| db | — | PostgreSQL, the shared store |

A container refuses the sockets of a part it does not run, and it does not mount
the routes of a part it does not run.

## 2. How the browser reaches three origins

The client is built once. The site container serves `/lined-endpoints.js`, a
small same-origin file that says where the chat and match sockets answer:

```js
self.__LINED_ENDPOINTS__ = { chat: 'https://chat.lined.win', game: 'https://server1.lined.win' };
```

`src/backend.ts` reads it at startup. With nothing set, every URL is same-origin
as before.

Three settings make a cross-subdomain request work:

- `COOKIE_DOMAIN` (`lined.win`): the session cookie belongs to every subdomain,
  so a login on the site is valid on the chat and on a match server. The
  subdomains share one registrable domain, so `SameSite=Lax` still sends the
  cookie and still blocks other sites.
- `LINED_WEB_ORIGINS`: the site's origin. The chat and game containers answer
  its CORS preflight with credentials and accept its state-changing calls. Any
  other origin gets no CORS headers and is refused.
- `LINED_NETWORK_ORIGINS`: every public origin of the stack. The page's
  connection policy and each container's socket origin check read it.

## 3. Tunnels

One tunnel per container, one public hostname per tunnel. Do not attach two
containers to one tunnel: Cloudflare picks a connector, not a machine, so a
request can land where the work is not.

Per container:

1. Cloudflare → **Networks → Tunnels → Create a tunnel**, copy the token.
2. Put the token in `.env` (`SITE_TUNNEL_TOKEN`, `CHAT_TUNNEL_TOKEN`,
   `GAME_TUNNEL_TOKEN`).
3. Add one **public hostname** to that tunnel: the hostname from the table
   above, service `HTTP` → `localhost:8787`.
4. Keep the proxy on (orange cloud). Do not add your own A/AAAA records.
5. WebSockets pass through a proxied record with no extra setting.

| Hostname | Type | Content | Proxy |
| --- | --- | --- | --- |
| `lined.win` | CNAME | `<tunnel-site>.cfargotunnel.com` | Proxied |
| `chat.lined.win` | CNAME | `<tunnel-chat>.cfargotunnel.com` | Proxied |
| `server1.lined.win` | CNAME | `<tunnel-game>.cfargotunnel.com` | Proxied |

## 4. Start it

```
cp .env.stack.example .env      # fill in the tokens, the secret and the domains
docker compose up -d --build
docker compose ps               # every service healthy
docker compose logs -f site     # "Lined server ready … (web + api + game)"
```

The image is the same for all three app containers: compose builds it once
(`site`) and reuses it (`chat`, `game`).

`SELF_UPDATE=0` is set on purpose. The supervisor replays the app without
replacing the container, which is right for one container that owns the port.
Here each container owns its own port, so update by rebuilding the stack.

## 5. A second match server

Add one more service with the same image, its own tunnel and its own subdomain:

```yaml
  game2:
    image: lined-app
    environment:
      <<: *lined-env
      LINED_SERVICES: game
      LINED_ROLE: game
      LINED_PUBLIC_URL: https://server2.lined.win
      LINED_NODE_CAPACITY: 120
      TUNNEL_TOKEN: ${GAME2_TUNNEL_TOKEN:?set GAME2_TUNNEL_TOKEN}
```

Then add `https://server2.lined.win` to `LINED_NETWORK_ORIGINS` (every
container) and start it. Placement picks the machine with the most free slots.

## 6. What stays together, and why

- **The pages and the API are one container.** Under-attack mode arms and lifts
  itself from page traffic, and the admin switch that turns it on lives in the
  API. Split across two processes it would gate one container and be switched on
  the other. The same is true of the live counts and the friends presence the
  lobby and the API read: they come from the match socket table of the process
  that hosts the matches.
- **The site keeps a match socket.** Ranked duels and private rooms need both
  players (or the invite code) on one machine, and they stay where the lobby is.
  The site is also the fallback when no game container answers, so a game
  container outage degrades to one machine instead of a dead lobby.
- **The database has no tunnel.** It has no public hostname and no port on the
  host. Only the three app containers reach it, on the compose network.

## 7. Check it

- `https://lined.win/api/health` → `{"ok":true,"build":true}`.
- `https://chat.lined.win/api/health` and
  `https://server1.lined.win/api/health` → both `ok`.
- Sign in on `lined.win`, open `/chat`: the message list loads from
  `chat.lined.win`, and the socket badge says live.
- Create a public match: the lobby card shows `server1`, and the match joins on
  `server1.lined.win`.
- `/admin → Operate → Servers` lists the game container with its players and
  the time of its last beat.
