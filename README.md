<div align="center">

# ⚡ Lined

**The No.1 FPS Game**

A browser-based, server-authoritative, FPS game.<br/>
<a href="https://lineddots.up.railway.app/
"><strong>▶ &nbsp;PLAY NOW — lineddots.up.railway.app</strong></a><br/>
<sub>free · no download · no install · optional account</sub>

<br/>

[![CI](https://github.com/lineddots/lineddots/actions/workflows/ci.yml/badge.svg)](https://github.com/lineddots/lineddots/actions/workflows/ci.yml)
[![License: Lined 1.0](https://img.shields.io/badge/license-Lined_1.0-blue.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-end_to_end-3178c6.svg)](tsconfig.json)

<br/>

<img src="public/og-image.png" alt="Lined — a browser-based Quake-style railgun FPS" width="720" />

<sub>Raw **Three.js** rendering · **64 Hz binary netcode** with lag compensation · one **lined**-run process (Express + `ws` + SQLite)</sub>

</div>

---

## Features

- **Seven guns in four slots.** A loadout picked in the menu: primary (**Railgun**, **Pulse Rifle**, **Shotgun**, **Sniper**, **RPG**), secondary (**Handgun**, **Revolver**), plus the **Blade** and a thrown **Frag**. Every gun has a magazine and a reload (5 rounds in the railgun, 30 in the rifle, 2 rockets in the RPG); the blade is a 2.6 m swing, and a frag fuses for 2.1 s and recharges in 14 s.
- **100 HP, no regen.** A railgun headshot still ends a fight outright and a body shot leaves a target at 20, so cleanup matters. The sniper (92) and revolver (55) hit nearly as hard, the rifle trades damage for rate, and the shotgun's seven-pellet spread is a deterministic pattern shared by the client and the server.
- **Quake-style movement.** Strafe-jump acceleration, air control, directional dash, double-jump, wall-jump, a damage-free boost-jump off surfaces, and a **ground slide** that carries momentum — jump out of one to keep the speed.
- **Four characters, one ability each.** Vanguard keeps the Boost Jump; Oracle gets **8 Eyes** (left, rear and right views across the top of the screen); Trapper plants **Trip Mines** that blow when an enemy walks over them; Phantom's **Cloak** hides its body from every other player for a few seconds. Right mouse fires the ability, and the HUD pip counts its cooldown.
- **Rewatch and share runs.** Every recording opens in a first-person viewer with kill markers on the timeline, a scrub-through kill feed, kill-to-kill skipping, 0.25×–2× speed, and a **Copy link** button that publishes the run to a permanent `/r/<id>` page anyone can watch without an account.
- **Game modes.** **Free-for-all**, **Duel** (1v1) and **Team Deathmatch** (Red vs Blue) in any match; online also **Capture the Flag** (first to 3 captures), **Last Man Standing** (no respawns) and **Gun Game** (a frag climbs the ladder rifle → shotgun → rail, first to tier 10), plus a login-only **Ranked Duel** Elo ladder (Bronze → Grandmaster, 8-week seasons). Offline adds **Bomb Defusal** — 5v5 spike rounds: plant, defend or defuse, first to 4. Pre-match 3-2-1 countdown, mercy-rule blowout ends.
- **Server-authoritative multiplayer** with serious netcode (see [below](#the-netcode) — it's the most interesting engineering in the repo):
  - Lag compensation — the server rewinds every target to the shooter's render time before raycasting hitboxes. What you saw is what you hit.
  - 64 Hz binary snapshots, clock sync, fixed-delay interpolation of remotes, dead-reckoning through packet loss.
  - Anti-cheat: fire-rate gate, shot-origin sanity, horizontal **and vertical** speed clamps, message-rate flood guard, and a statistical **aimbot heuristic** (rolling hit/headshot-rate throttle).
  - **Reconnect / session resume** — a mid-match drop holds your slot + score for a grace window.
- **Rooms & lobby.** Quick-match per mode, public custom lobbies, and private invite-code matches. End-of-match **map voting** + a **3D podium** of the top 3 (wearing their hats, playing their emotes). Watch any live public match; the post-match scoreboard carries K/D, accuracy, best streak and ping.
- **Proximity voice chat.** Turn it on in Settings → Audio for a peer-to-peer voice mesh in online matches: hold `V` to talk, `M` mics yourself, and every voice is panned to the speaker's body in the arena (near players are loud, far ones fade out). Audio goes straight between players over WebRTC (a public STUN server handles NAT traversal; there is no TURN relay, so a strict NAT can still fail to connect) — the game server only relays the handshake, never the audio. Off by default; enemies hear you too.
- **Friends & parties.** Add friends by name, see who's online (menu / lobby / in match), join or watch their lobby, and invite them into yours from a waiting private room. Invites expire in 10 minutes.
- **Profiles & recovery.** Server-rendered public profile pages (`/u/name`) with career stats, ranked standing, cosmetics and recent matches, plus an account-less **recovery code** that restores your progress on a new browser without an email.
- **Weekly challenge + replays.** A fixed weekly speedrun gauntlet with full-run **replay recording** — anyone can rewatch the leaderboard's runs in a first-person replay viewer.
- **Progression.** XP / levels / credits bound to an optional account (guest progress stays local), a **Career Road** of level rewards, daily/weekly **challenges**, a first-win-of-the-day bonus, and a free 12-tier **season track** (500 XP a tier, paying credits, case keys and a fresh three-piece cosmetic set) that resets with the ranked season.
- **Cosmetics Locker.** Hats, kill-effects, rail-beam colors, "unusual" particles, emotes, killcam playercards, spawn effects, titles, crosshairs, and **announcer voice packs**. Level- or credit-gated, with an unboxing spinner and a live 3D preview. Purely visual — never an advantage. Ownership-checked server-side.
- **Map editor.** A browser editor at `/editor` that exports a map as JSON — paste it into Solo vs bots to play it. No server, no account.
- **Update log.** In-menu patch notes, newest first, split into New / Changes / Fixes, with an unread badge until you have read the current entries.
- **Offline play.** Bots with adjustable difficulty (human-like aim/movement, wearing cosmetics), solo FFA/TDM/Duel/**Bomb Defusal**, a training range, and **community maps** from the editor pasted in as JSON — no server needed.
- **Juice + feedback.** Killcams, multi-kill medals, announcer (with optional captions), shockwave hit-markers, a red damage vignette, and a fully configurable crosshair.
- **Stats + leaderboards.** Per-browser K/D, accuracy, streaks, headshots (no login required) and a server-wide leaderboard with **All-time / Weekly / Daily** windows.
- **Onboarding & accessibility.** First-run name prompt + controls primer; reduced-effects toggle, announcer captions + a screen-reader live region, bright-enemy colorblind aid, full keybind remapping, and UI scaling.
- **Admin dashboard** (`/admin`) — KPIs, activity/retention timeseries, match + player drill-downs, and a moderated **player feedback / bug report** inbox (in-game "Send feedback" lands there, filterable by bug / feature request / general).

---

## The netcode

The hot path is engineered like a real arena shooter, not a tech demo. The
short version:

| Piece | How it works |
| --- | --- |
| **Tick rates** | Client sim, position upload, and server snapshots all run at **64 Hz**. Hits are event-driven and sub-tick. |
| **Binary wire** | The two hot messages are hand-packed binary ([`netcodec.ts`](src/game/netcodec.ts)): state rows quantize position to i16 at 1/256 m (≈3.9 mm) and angles to i16 — an 8-player frame is **234 B**, about 27 B of which is each player's row — while position uploads stay f32 so the server can resample them. Everything rare stays JSON. |
| **State/meta split** | Per-tick snapshots carry only numbers; identity + cosmetics ride a separate `meta` channel sent **only on change**. |
| **Tick-stamped motion** | Uploads carry the client's own 64 Hz sim tick, so frame pacing and send bursts can't stretch or compress a player's movement. The server plays each sender's timeline back at `now − playout`, where playout covers the 95th percentile of that sender's recent arrival lateness plus one tick (interpolated, with a short capped bridge for the rare late sample). The **same resampled pose** goes into the snapshot and lag-comp history, so render == rewind *by construction*. |
| **Lag compensation** | Shots carry the shooter's `renderTime`; the server rewinds every hitbox to exactly what was on the shooter's screen (favor-the-shooter, clamped at **500 ms**). |
| **Interpolation** | Remotes render behind the server clock by a **ping-aware** delay, sized from the 95th percentile of snapshot age (55–220 ms) and eased rather than snapped on roster changes — never driven by the arrival time of any single packet. The legacy roster-scaled schedule (110 ms @ 2p → 170 ms @ 8p) is still available with `?interp=fixed`. Dead-reckoning covers brief loss. |
| **Transport** | WebSocket with `TCP_NODELAY`; snapshots are skipped while a viewer socket has more than 1 KiB queued, so a backed-up link drains toward fresh truth. Behind it sits an unreliable **transport seam** (`sendUnreliable` / `onUnreliableBytes`, both sides) that's already in the main line — a WebTransport datagram channel is built and locally E2E-verified on branch `netcode/udp-webtransport`, gated on UDP ingress ([the plan](docs/NETCODE-UDP-PLAN.md)). |
| **Headroom** | [`scripts/netcode-stress.ts`](scripts/netcode-stress.ts) drives any rooms × players (30 × 8 by default) against one server at a full 64 Hz of position uploads, reporting RTT percentiles alongside the server's own tick cadence; `loopLagMs` on `/api/live` is the always-on event-loop health gauge. |

Deep dives: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
[`docs/NETCODE-UDP-PLAN.md`](docs/NETCODE-UDP-PLAN.md) ·
[`docs/NETCODE-TCP-LOAD.md`](docs/NETCODE-TCP-LOAD.md)

---

## Tech stack

| Layer        | Choice                                                              |
| ------------ | ------------------------------------------------------------------ |
| Rendering    | `@lined/engine` (Three.js 0.184, rebranded; imperative, one WebGL canvas; the HUD is DOM) |
| Client app   | React 19 + React Router, bundled by `lined` (this repo's toolchain) |
| Styling      | Tailwind CSS v4                                                     |
| Game server  | [`ws`](https://github.com/websockets/ws) on the `lined` runtime (this repo's fork of Node.js, `tooling/lined/engine`), run via `linedx` |
| HTTP / API   | Express (static client + stats/auth/admin APIs)                     |
| Store        | SQLite via `better-sqlite3` (WAL), **or PostgreSQL through `DATABASE_URL` or the `db.lineddots.win` tunnel** — the same SQL through a synchronous bridge and a dialect-compat layer. No ORM, no migration framework (schema is created idempotently in code). |
| Language     | TypeScript end to end (the optional Windows client in `native/` is C++ / D3D11) |

No game engine and no game-networking library: Three.js draws the world, `ws`
carries the bytes, and the codec, prediction, interpolation and lag
compensation are all in this repo. React never enters the 3D loop — it only
receives a HUD snapshot at ~20 Hz.

### Toolchain

Dev and build run on `lined`, this repo's own toolchain: a fork of Vite 8 with
Rolldown, Oxc and the package manager rebranded for Lined and vendored in
[`tooling/lined`](tooling/lined). Nothing is fetched from upstream — the
Rolldown, Vite and Oxc checkouts are committed there and built from source.
That compile is the slow part (~20 min of Rust) and only reruns when
`tooling/lined` changes, so [`toolchain.Dockerfile`](toolchain.Dockerfile)
publishes it as the `ghcr.io/lineddots/lined-toolchain` image
([`.github/workflows/toolchain.yml`](.github/workflows/toolchain.yml)). The app
[`Dockerfile`](Dockerfile) starts `FROM` that image and only runs
`lined install` + `lined build`, which is why a normal deploy takes minutes
([`.github/workflows/image.yml`](.github/workflows/image.yml) builds and pushes
that app image on pushes to `master`, and again after each toolchain rebuild).
The project config is [`lined.config.ts`](lined.config.ts); `lined` also carries
the runtime the server uses (`lined env which node`).

[`lined.config.ts`](lined.config.ts) imports `defineConfig` from `@lined/core`:
Lined's own build tool in [`tooling/lined`](tooling/lined), built by the
toolchain from the vendored Vite sources. Core is not on npm and its `dist/` is
build output, so [`scripts/link-core.mjs`](scripts/link-core.mjs) links the
built copy into `node_modules` before `dev`, `build` and `typecheck` run.

No build-tool name but Lined's is left in the graph. The React and Tailwind
plugins are published packages that import `vite` and `vite/internal`, so
[`scripts/rebrand-plugins.mjs`](scripts/rebrand-plugins.mjs) rewrites those
specifiers to `@lined/core` and `@lined/core/internal` in the installed tree.
The plugins' own code and licence are untouched; only the name it resolves by
changes. The [`Dockerfile`](Dockerfile) gets it from the toolchain
image, so the reproducible path on a clean checkout is that image:

```bash
# pulls ghcr.io/lineddots/lined-toolchain and builds the client + server image
docker build -t lined .
docker run -p 8787:8787 -v "$PWD/data:/app/data" lined
```

If the registry pull is not available to you, compile the same toolchain once
with `docker build -f toolchain.Dockerfile -t
ghcr.io/lineddots/lined-toolchain:latest .` (~20 minutes) and the app build
above reuses it. `TOOLCHAIN_IMAGE=<tag>` overrides the base image.

---

## Quick start

**Prerequisites:** **`lined`** on your `PATH` — it is this repo's package
manager, task runner and bundler (see [Toolchain](#toolchain)), and it installs
the JavaScript runtime the game runs on (`engines` is `>=24.11 <25 || >=26`, the
range the linedx loader supports). You don't need Node.js, npm or tsx installed
yourself.

The runtime itself is Lined's own: `tooling/lined/engine` is a fork of the
Node.js source tree, renamed to `lined`. Build it once with
`tooling/lined/engine/build.sh` (30 to 60 minutes), which puts the binary at
`tooling/lined/runtime/node`. `lined` runs that binary for every task, so it
downloads no Node.js release. The images do the same: `toolchain.Dockerfile`
builds the engine and no stage starts from a Node.js base image.

```bash
git clone https://github.com/lineddots/lineddots.git
cd lined
lined install       # --frozen-lockfile in CI/Docker: exactly the committed lockfile
lined run dev       # or `linedr dev`
```

`lined install` reads the committed `package-lock.json`; `lined run <task>` runs
the `package.json` scripts. `lined dev` / `lined build` are the direct
client-server commands behind those tasks.

On a clean checkout the `dev` task needs the toolchain build first: `vite` is
`@lined/core`, and its `dist/` is build output. See [Toolchain](#toolchain) for
the Docker path while `lined` is not installed yet.

`lined run dev` runs two processes together (via `concurrently`):

- **Lined** dev server (`lined`) on <http://localhost:5173> — the client, with HMR.
- **Game server** on `:8787` — the WebSocket game + APIs.

The dev server proxies `/api` and `/ws/lined` to the game server, so the browser
always talks to a **single origin** — exactly like production. Open
<http://localhost:5173> and hit **Enter the arena**.

You can also run them separately: `lined run dev:web` and `lined run dev:server`.

### Production

```bash
lined run build    # lined build --config lined.config.ts -> dist/
lined run start    # NODE_ENV=production linedx server/index.ts
# or both at once:
lined run serve
```

Agents read the pages as text: any page route asked for with
`Accept: text/markdown` answers with Markdown instead of HTML (YAML frontmatter,
the page body, then any JSON-LD), with `Vary: Accept` and an estimated
`x-markdown-tokens` count. A browser sends no such header, so it keeps getting
HTML. See [`server/markdown.ts`](server/markdown.ts).

In production the main image (default port `8787`) serves the built client from
`dist/`, the site and game APIs under `/api`, and the game socket at `/ws/lined`
— all on one port. For auth, player, economy, moderation, chat and replays, run
the split stack in [`docker-compose.yml`](docker-compose.yml) (see
[`docs/CONTAINERS.md`](docs/CONTAINERS.md)). Put any TLS terminator / reverse
proxy / CDN in front of it; the WebSocket rides the same origin. See
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the Railway + Cloudflare setup
the live site runs on.

To split the system across containers — site, sign-in, player data, economy,
moderation, chat, replays, two match servers and the database, each on its own
subdomain behind its own Cloudflare tunnel — run
[`docker-compose.yml`](docker-compose.yml) and follow
[`docs/CONTAINERS.md`](docs/CONTAINERS.md). Each service has its own image: the
site uses the main image, the other app containers each build from
[`service.Dockerfile`](service.Dockerfile), the match server uses
[`game.Dockerfile`](game.Dockerfile), and the database uses
[`db.Dockerfile`](db.Dockerfile).

### Native Windows app (`.exe`)

`native/` is a native C++ client for Windows: **Win32 + Direct3D 11**, with no
Electron, no Chromium and no HTML, CSS or JavaScript in the executable. It is a
staged port — it currently ships a complete offline free-for-all against the
site's bots: the real maps with their own themes (sampled materials, sun and
coloured lamp lighting, accent trim, floor paint, fog, tone mapping, each map's
sky), the browser client's movement and weapons, bots ported from its AI, health,
respawns, the frag limit, kill feed and scoreboard. Online multiplayer, the other
game modes, cosmetics, audio and the training range are later stages.

```powershell
cmake -S native -B native/build -A x64
cmake --build native/build --config Release
native\build\Release\Lined.exe
```

[`.github/workflows/native.yml`](.github/workflows/native.yml) builds it on
`windows-latest`, runs the portable core tests with `ctest` and uploads the
`lined-native-windows-x64` artifact. See [`native/README.md`](native/README.md).

---

## Controls

| Input              | Action                              |
| ------------------ | ----------------------------------- |
| Mouse              | Aim                                 |
| Left click         | Fire railgun (one shot, one kill)   |
| Right click        | Character ability (Boost Jump / Aimbot / 8 Eyes) |
| `W` `A` `S` `D`    | Move                                |
| `Space`            | Jump (double-jump in the air)       |
| `Shift`            | Dash (directional, on a cooldown)   |
| Jump into a wall   | Wall-jump                           |
| `V` (hold)         | Push-to-talk (voice chat, when on)  |
| `M`                | Mute microphone                     |
| `Esc`              | Release mouse / open the menu       |

All keybinds, mouse sensitivity (cm/360), FOV, crosshair, and volumes are
configurable in the in-game **Settings** menu and persist in `localStorage`.

---

## Game modes

Pick a mode in the menu before Quick Match or Create Match (quick-match only
pairs you with rooms of the same mode).

| Mode | Players | Win condition |
| ---- | ------- | ------------- |
| **Free-for-all** | up to 8 | First player to the frag limit ends the match → map vote. |
| **Duel (1v1)** | 2 | A single race to the frag limit — no rounds, no pauses. Leaving mid-match forfeits. A login-only **Ranked Duel** ladder uses the same format with Elo. |
| **Team Deathmatch** | up to 8 | Red vs Blue. Friendly fire is off; first team to the team frag limit wins. |

Mode tunables (frag/round limits, team sizes, colors) live in
`src/game/constants.ts` and are shared verbatim by the client and the
authoritative server.

---

## Configuration

Copy `.env.example` to `.env` (or set the vars in your process manager). The
table lists the core ones; `LINED_DB_ENCRYPTION_KEY` is required in production
and encrypts selected sensitive database columns. The rest are optional:

| Variable        | Default            | Purpose                                                        |
| --------------- | ------------------ | -------------------------------------------------------------- |
| `PORT`          | `8787`             | Port the game server listens on.                               |
| `HOST`          | `0.0.0.0` (prod)   | Bind address.                                                  |
| `DATABASE_URL`  | _(unset)_          | Postgres connection string. In production without it, the app uses the `db.lineddots.win` tunnel proxy and `POSTGRES_PASSWORD`. Local development uses SQLite when both are unset. |
| `POSTGRES_PASSWORD` | _(unset)_      | Shared database password for the `db.lineddots.win` tunnel connection. |
| `POSTGRES_USER` | `postgres`         | Database role for the tunnel connection. |
| `POSTGRES_DB`   | `postgres`         | Database name for the tunnel connection. |
| `DATA_DIR`      | `./data`           | Local-development data directory for the SQLite DB.            |
| `DATABASE_PATH` | `./data/lined.sqlite` | Explicit local SQLite file path (overrides `DATA_DIR`).    |
| `ADMIN_USERNAMES` | _(unset)_        | Extra account names auto-promoted to admin. The first account on a fresh DB is admin already. |
| `LINED_DB_ENCRYPTION_KEY` | _(unset)_ | Required in production. AES-256-GCM key for account emails, 2FA secrets, mail, chat and ticket text. |

---

## Project structure

```
lined/
├─ index.html             # client entry (meta/OG/JSON-LD + crawlable noscript)
├─ lined.config.ts        # React + Tailwind plugins; dev proxy for /api + /ws
├─ src/
│  ├─ main.tsx            # React root + router (/ and /play)
│  ├─ pages/Landing.tsx   # marketing / controls splash
│  ├─ LinedClient.tsx  # the game client: canvas mount, HUD, menus, lobby
│  ├─ AdminDashboard.tsx  # /admin — metrics, players, feedback moderation
│  └─ game/               # the Three.js engine (framework-agnostic)
│     ├─ game.ts          #   main loop, match/HUD orchestration
│     ├─ player.ts        #   kinematic character controller
│     ├─ locomotion.ts    #   strafe-jump / air-accel / dash math
│     ├─ weapon.ts        #   railgun + hitscan
│     ├─ map.ts           #   arena geometry + collision
│     ├─ net.ts           #   client netcode: interpolation, clock sync, seam
│     ├─ netcodec.ts      #   binary wire codec (shared with the server)
│     ├─ bots.ts          #   offline bot AI
│     ├─ replay*.ts       #   weekly-challenge replay codec/recorder/viewer
│     ├─ cosmetics.ts     #   the locker: slots, unlock rules, catalog
│     └─ …                #   audio, effects, hats, input, training, podium
├─ server/
│  ├─ index.ts            # http + express static + /api + WS upgrade routing
│  ├─ lined-game.ts    # authoritative game server (modes, rooms, lag comp, anti-cheat)
│  ├─ db.ts               # better-sqlite3 store (stats, accounts, feedback, audit)
│  ├─ auth.ts             # optional username/password accounts (cookie session)
│  ├─ admin.ts            # admin metrics API + feedback moderation
│  ├─ feedback.ts         # in-game feedback/bug-report endpoint
│  ├─ stats.ts, leaderboard.ts, ranked.ts, challenge.ts
├─ scripts/               # netcode load/stress harnesses
├─ public/                # models, sounds, og-image, robots.txt, sitemap.xml
└─ docs/                  # architecture + netcode + ops docs (see below)
```

The modules under `src/game/` that the server imports (`arena-data`,
`constants`, `types`, `netcodec`) are deliberately Three.js-free — the server
owns spawns, tunables, and the wire format without pulling in a renderer.

---

## Documentation

| Doc | What's inside |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | How the pieces fit: engine modules, netcode, lag compensation, anti-cheat boundary, wire protocol. |
| [`docs/NETCODE-UDP-PLAN.md`](docs/NETCODE-UDP-PLAN.md) | The TCP head-of-line ceiling and the WebTransport/QUIC migration (phases, status, host constraints). |
| [`docs/NETCODE-TCP-LOAD.md`](docs/NETCODE-TCP-LOAD.md) | Load-harness methodology + the baselines the netcode is held to. |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Production setup: Railway origin + Cloudflare CDN in front. |
| [`docs/CONTAINERS.md`](docs/CONTAINERS.md) | Split stack: one container and one Cloudflare tunnel per part, each on its own subdomain. |
| [`docs/ADMIN-METRICS-API.md`](docs/ADMIN-METRICS-API.md) | Token-gated read-only metrics API for dashboards/monitoring. |
| [`docs/progression.md`](docs/progression.md) | XP / levels / credits / unlock design. |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Where this is going. |
| [`docs/distribution-kit.md`](docs/distribution-kit.md) | Launch kit: portal listings, embeds, store copy. |
| [`docs/lined-plan.md`](docs/lined-plan.md) | The original design doc (some of it aspirational). |

---

## Stats & privacy

Accounts are **optional**: you play as a guest by default, and can register an
optional username/password account (no email required) to carry your XP, levels,
cosmetics, and rank across devices — progression is bound to the account
server-side. Casual/offline stats are reported by the client, so they're clamped
server-side but **best-effort and not anti-cheated**; ranked Duel Elo and
multiplayer match results, by contrast, are server-authoritative.

---

## Audio assets

Announcer voice lines and multi-kill medal callouts ship as `.ogg` files in
`public/sounds/lined/`. The railgun **fire / hit / kill** SFX have no bundled
clip and are **synthesized procedurally** via the Web Audio API at runtime. Drop
a matching `.ogg` at the path listed in `src/game/audio.ts` (`SOUND_URLS`) to
override any sound; missing announcer lines fall back to speech synthesis.

---

## Tasks

`lined run <task>` runs a `package.json` script (`linedr <task>` is shorthand);
`lined install` is the install step.

| Task               | What it does                                              |
| ------------------ | -------------------------------------------------------- |
| `lined run dev`    | Lined dev server + game server together (dev).            |
| `lined run dev:web` / `dev:server` | Each on its own.                          |
| `lined run build`  | Production client build to `dist/`.                       |
| `lined run start`  | Run the production server (expects `dist/`).              |
| `lined run serve`  | `build` then `start`.                                     |
| `lined run typecheck` | Type-check client and server projects.                 |
| `lined run lint`   | ESLint.                                                   |
| `lined run netcode:load` | Netcode load harness against a local server.        |

---

## Contributing

PRs and issues welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Contributions
require agreeing to the lightweight [Contributor License Agreement](CLA.md) via
the checkbox in the pull request template. Found a bug or have an idea? Use the
in-game **Send feedback** button (it lands in the admin panel) or
[open an issue](https://github.com/lineddots/lineddots/issues/new/choose).

## Security

Report vulnerabilities — and any way to cheat (forge stats, bypass server
validation) — privately. See [SECURITY.md](SECURITY.md).

## License

The **source code** is licensed under **The Lined License 1.0** — see [`LICENSE`](LICENSE).
Lined is **source-available**, not open source: you may read, run, modify and share the
code for personal, non-commercial purposes. **Commercial use** and **public deployment**
(running your own public server, even if it is free to players) need a separate written
license.

**Game assets** (3D models, audio, fonts) are licensed separately — see [`NOTICE`](NOTICE).

**Contributions** are accepted under the [Contributor License Agreement](CLA.md).

**Third-party components** keep their own licenses: MIT for the renderer and the
vendored toolchain forks, AGPL-3.0 for the vendored UltimateAntiCheat engine — which is
why the native client build is distributed under AGPL-3.0.
