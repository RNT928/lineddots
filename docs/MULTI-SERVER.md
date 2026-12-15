# Multi-server: a main server and game servers

Lined can run as several machines:

- **Main server** at `lineddots.win` — the site, login, lobby list, chat, ranked, and
  the decision where each public match runs.
- **Game servers** at `server1.lineddots.win`, `server2.lineddots.win`, … — each one runs
  matches and reports its load.

Players only ever see and use `lineddots.win`. The game hostnames are addresses for
the match socket, and the app never shows them.

The single-server setup ([DEPLOYMENT.md](DEPLOYMENT.md) §3) stays the default.
Nothing here is needed until you run a second machine.

---

## 1. How one match works

```
player → lineddots.win (main) → picks a game server → browser opens the match
                                                   socket on server1.lineddots.win
```

1. A player presses **Create** or **Play Now** on `lineddots.win`.
2. The main server reads the node registry (which game servers are alive, their
   players and rooms) and picks the machine with the most free slots.
3. The main server asks it to create the match:
   `POST https://server1.lineddots.win/api/node/room`, signed with
   `LINED_NODE_SECRET`. Body: name, map, mode, capacity.
4. The game server creates the room and answers with its id.
5. The main server tells the browser: room `A4F2K` is on
   `https://server1.lineddots.win`. The browser opens
   `wss://server1.lineddots.win/ws/lined` and joins. The join screen shows the room
   and the hostname it is on.
6. The match runs only on that machine. The game server writes the result to the
   shared store and its load drops, so the next match can go there.

No game packet crosses the main server, so a match costs no extra hop. Delay is
the distance from the player to the game server, as before.

**Play Now** first looks for the fullest joinable room on any game server, and
asks for a new match only when none is open. That keeps a small population in
one room instead of several.

## 2. Roles and settings

| Variable | Example | Meaning |
| --- | --- | --- |
| `LINED_ROLE` | `main` / `game` | `main` = site + placement. `game` = runs matches and reports load. Unset = single server: this process does everything. |
| `LINED_NODE_SECRET` | *(secret, 16+ chars)* | Shared secret for the main → game room request. The same value on every machine. Unset or short = placement off, endpoint refuses all callers. |
| `LINED_PUBLIC_URL` | `https://server1.lineddots.win` | This machine's public origin, no trailing slash. **Required on a game server** (it is where the browser opens the match socket), empty on the main server. |
| `LINED_NODE_ID` | `server1` | Registry id. Defaults to the hostname of `LINED_PUBLIC_URL`. A restart keeps its own row. |
| `LINED_NODE_CAPACITY` | `120` | How many players in matches this machine should take. Placement only: the main server skips a machine at or above it and sends the match to the machine with the most free slots. It does not limit joins — a room's own capacity (2–8) does that. |
| `DATABASE_URL` | `postgres://…` | Shared store connection. If unset in production, the app connects through the container's `db.lineddots.win` tunnel proxy using `POSTGRES_PASSWORD`, `POSTGRES_USER` (default `postgres`) and `POSTGRES_DB` (default `postgres`). |
| `TUNNEL_TOKEN` | *(secret)* | Starts `cloudflared` on that machine (already wired). |
| `TUNNEL_PORT` | `8787` | Fixed loopback origin for the tunnel. |

There is no region setting. The room card shows the first part of the game
server's hostname (`server1.lineddots.win` → `server1`), which needs no setup.

### Where the settings go

One machine = one service. Each service gets the settings for its own role.

- **Each machine behind Cloudflare Tunnel:** keep one env file per machine,
  e.g. `/etc/lined/main.env` and `/etc/lined/server1.env`, and load it:
  Docker `docker run --env-file /etc/lined/main.env …`, Compose `env_file:`,
  or a systemd unit with `EnvironmentFile=/etc/lined/main.env`. Every machine
  gets `LINED_NODE_SECRET`, `DATABASE_URL`, `TUNNEL_TOKEN`; then `LINED_ROLE`,
  plus `LINED_PUBLIC_URL` and `LINED_NODE_CAPACITY` on a game machine. The
  cookie domain and network origins come from `lineddots.win` automatically.
  Keep those files out of git and readable by the service user only
  (`chmod 600`).
- **Cloudflare dashboard:** only each tunnel's token and its public hostname. No
  game setting lives there.
- **Docker:** `-e NAME=value` on `docker run`, or `--env-file lined.env`. The file
  stays on the machine and out of git.
- **Local dev:** copy `.env.example` to `.env` and edit it. `.env` is not
  committed. `.env.example` is the list of every variable; the app never reads it.

## 3. Hostnames, tunnels and DNS

One domain, one hostname per machine. Cloudflare picks the machine by hostname,
so a machine cannot share another machine's name.

| Hostname | Machine | Tunnel |
| --- | --- | --- |
| `lineddots.win` | main server | tunnel `main` |
| `server1.lineddots.win` | game server 1 | tunnel `server1` |
| `server2.lineddots.win` | game server 2 | tunnel `server2` |

Do **not** attach two machines to one tunnel. Replicas of a tunnel are failover
only: Cloudflare picks a connector, not a machine, so a join could land where the
room is not.

Per machine:

1. Cloudflare → **Networks → Tunnels → Create a tunnel** → copy the token.
2. Set it as `TUNNEL_TOKEN` and start the container.
3. Add a **public hostname** to that tunnel: the hostname above, service
   `HTTP` → `localhost:8787`. Cloudflare makes the DNS record.
4. Keep the proxy on (orange cloud). Do not add your own A/AAAA records.
5. WebSockets pass through a proxied record with no extra setting.

| Name | Type | Content | Proxy |
| --- | --- | --- | --- |
| `lineddots.win` | CNAME | `<tunnel-main>.cfargotunnel.com` | Proxied |
| `server1.lineddots.win` | CNAME | `<tunnel-server1>.cfargotunnel.com` | Proxied |
| `server2.lineddots.win` | CNAME | `<tunnel-server2>.cfargotunnel.com` | Proxied |

A CNAME on the bare domain is fine: Cloudflare flattens it at the zone apex.

## 4. Example env

Main server:

```
LINED_ROLE=main
LINED_NODE_SECRET=<the same 32+ char secret on every machine>
DATABASE_URL=postgres://…
TUNNEL_TOKEN=<token of tunnel main>
```

Game server 1:

```
LINED_ROLE=game
LINED_NODE_SECRET=<the same secret>
LINED_PUBLIC_URL=https://server1.lineddots.win
LINED_NODE_CAPACITY=200
DATABASE_URL=postgres://…
TUNNEL_TOKEN=<token of tunnel server1>
```

Game server 2 is the same with `server2.lineddots.win` and its own token.

Wire the machines so the main server can reach each game server's hostname. The
public hostname works; a private network between the machines is better, because
the room request then never leaves it.

### Login does not survive a refresh

- The shared cookie domain is `lineddots.win`. With the site on `localhost`, an
  IP, or another domain, the cookie falls back to a host-only cookie and the
  server logs once that `lineddots.win` does not cover the request host.
- The site must be https. A `Secure` cookie on `http://` is dropped. The server
  logs `serving the session cookie as Secure over http://…` once.
- An old cookie can sit beside the new one. The server tries every `igsession`
  value it receives, and logout clears both the domain and host-only cookie.
- To check: read the `Set-Cookie` header of the login response, and the
  `igsession` cookie in the browser's storage.

## 5. What runs where

| Feature | Where it runs |
| --- | --- |
| Site, login, accounts, lobby list, chat, presence, friends | Main server |
| Placement: create, Play Now | Main server |
| Public matches | Game servers (main server only if no game server answers) |
| Ranked duels | The node that holds the ranked queue, so the main server today |
| Private / invite rooms | The node that made them, so the main server today |
| Room list | Shared: every machine publishes its rooms to `lined_live_room` |

### Managing game servers from the console

**/admin → Operate → Servers** lists every machine in the node registry with
its players, matches, and the time of its last beat.

- **Stop new matches** drains a machine: the matches running there finish, and
the main server places no new match there. That is how to empty a machine
before an update.
- **Allow matches** puts it back into placement.
- **Capacity cap** (`POST /api/admin/servers/:id/capacity`, body
`{ "capacity": 40 }` or `{ "capacity": null }`) makes placement use that number
instead of the machine's own `LINED_NODE_CAPACITY`. It survives heartbeats, so it
is a way to keep a machine half-empty for an hour without a restart. `null`, or
**Use its own**, clears it.
- **Stop all** / **Allow all** (`POST /api/admin/servers/drain`, body
`{ "draining": true }`) drains or resumes every machine at once, for a
fleet-wide update.
- **Forget** (`DELETE /api/admin/servers/:id`) removes a row whose beat is older
than 15 s. A machine that still reports is refused with 409: it would come back
on its next beat.
- A machine with an old beat shows as **Offline**, and its drain button is
disabled.
- Every action is audit-logged: `admin.node_drain` / `admin.node_resume`,
`admin.node_capacity`, `admin.node_forget`.
- A drain or cap clears if the machine stays away for 10 minutes (its row is
dropped), so a returning machine starts fresh.

## 6. Limits and known gaps

- **Placement is by load only.** The main server does not know where the player
  is, so it picks the most free slots, then the fewest players. Location-aware
  placement needs the player's country from an edge header, as a follow-up.
- **Ranked and private rooms are not placed.** Their handshake needs both players
  or the invite code on one node. They stay on the main server, so it does run
  some matches. Moving them needs a ticket: main mints a short code, game server
  accepts it without the cookie.
- **The main server is a fallback game server.** When no game server answers in
  4 s, it creates the room locally. That keeps a fresh setup playable, and it
  means a game-server outage degrades to one machine, not to a dead lobby.
- **One account in two matches.** The "already playing" check is per node, so an
  account can hold a slot on two machines. Fix: a `lined_playing` row per
  account, claimed on join and cleared on leave.
- **Chat and presence are per node.** They stay on the main server, where the
  page lives, so this is consistent for players.
- **No cross-node quick match after placement.** Play Now does read the game
  servers' rooms, so it joins the fullest live one across machines.
- **The room request is HTTP.** A game server that is up but slow is skipped
  after 4 s, and the main server falls back to a local room.

## 7. Checklist

- [ ] `lineddots.win` active on Cloudflare (nameservers changed).
- [ ] One tunnel and one public hostname per machine: `lineddots.win`,
      `server1.lineddots.win`, …
- [ ] A shared store reachable from every machine (`DATABASE_URL` or `POSTGRES_PASSWORD` through the db tunnel).
- [ ] The same `LINED_NODE_SECRET` (16+ chars) on every machine.
- [ ] Main: `LINED_ROLE=main`, no `LINED_PUBLIC_URL`.
- [ ] Each game server: `LINED_ROLE=game` plus its own `LINED_PUBLIC_URL`.
- [ ] One always-on machine per region, close to its players (latency is the
      game).
- [ ] A test run: create a match on `lineddots.win`, check the lobby card shows the
      game server's name, then join it.
