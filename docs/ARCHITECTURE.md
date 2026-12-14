# Architecture

How Lined fits together: the client engine, the authoritative game
server, the netcode (including lag compensation and the anti-cheat boundary),
and the wire protocol.

For the high-level "what is this / how do I run it," see the
[README](../README.md). For the original (partly aspirational) design rationale,
see [`lined-plan.md`](lined-plan.md).

---

## 1. Topology

```
                    ┌──────────────────────── browser ────────────────────────┐
                    │  React (menus / HUD / lobby)   Three.js (<canvas> world) │
                    │            src/LinedClient.tsx + src/game/*           │
                    └───────────────┬───────────────────────────┬─────────────┘
                                    │ /api/stats (HTTP)          │ /ws/lined (WS)
                                    ▼                            ▼
                    ┌──────────────────────────  game server  ─────────────────────────┐
                    │  express: static dist/ + stats API        ws: authoritative game  │
                    │  server/index.ts → server/stats.ts        server/lined-game.ts │
                    │                    → server/db.ts (SQLite)                          │
                    └────────────────────────────────────────────────────────────────────┘
```

- **Dev:** the `lined` dev server (Lined's own build tool, `@lined/core`)
  serves the client on `:5173` and proxies `/api` + `/ws` to the game server on
  `:8787`. One origin in the browser.
- **Prod:** the game server serves the built client *and* both endpoints from a
  single port. Same origin.

The browser only ever sees one origin, so the client derives its WebSocket URL
straight from `window.location` (`ws[s]://<host>/ws/lined`) — no env config.

---

## 2. Client engine (`src/game/`)

React owns the **menus, HUD, and lobby UI**. Three.js owns the **canvas world**.
They meet at exactly one seam: `LinedClient.tsx` mounts a `<canvas>`,
constructs a `Game`, and subscribes to a HUD listener for per-frame state
(health-free, so: ammo cooldown, frags, killfeed, medals, banners). All
hot-path state lives in plain objects and typed arrays — never React state — so
the 60–144 Hz render loop never triggers reconciliation.

Module map:

| Module            | Responsibility |
| ----------------- | -------------- |
| `game.ts`         | The main loop. Owns the scene, camera, match state, HUD/medal orchestration, and the net client. Entry point for everything. |
| `player.ts`       | The local player: a **kinematic capsule** character controller (not a physics rigid body). |
| `locomotion.ts`   | The movement math: ground friction/accel, Quake-style **air acceleration** (capped projection onto wishdir), dash, double-jump, wall-jump. |
| `weapon.ts`       | Railgun: cooldown, client-side hitscan ray, tracer/impact spawning. |
| `map.ts`          | Builds the rendered arena from a map's boxes + its look: lightmap bake, merged per-slot meshes, trim, dressing. |
| `arena-map-data.ts` | **THREE-free.** The map registry (`MAPS`, `mapById`) and the `ArenaMap` type. Each arena's collision boxes, bounds and hand-placed spawns live in `maps/<id>.ts`, authored with the helpers in `maps/kit.ts` (`shell`, `B`, `steps`, `sym`, tagged boxes). |
| `world/looks/<id>.ts` | Each map's look: procedural texture recipes, baked light rig, per-tag slots/tints, floor inlays, skyline, sky, fog, exposure. `world/themes.ts` maps ids to looks; `world/theme-kit.ts` holds the types + light helpers. |
| `arena-data.ts`   | **THREE-free.** Server view of the maps (bounds + spawns, derived from `MAPS`), the map pools, vote constants, room-code length — the table both client and server read. |
| `constants.ts`    | **THREE-free.** Tunables: frag limit, cooldowns, speeds, eye height, sensitivity defaults, keybinds. |
| `types.ts`        | **THREE-free.** Shared structural types (`Vec3`, `AABB`, …). |
| `net.ts`          | Client netcode: the `LobbyClient`, snapshot buffering, and **interpolation** of remote players against a delayed render clock. |
| `remote-player.ts`| A remote avatar: skinned model, interpolated transform, nameplate. |
| `bots.ts`         | Offline bot body: model, animation, cosmetics, respawn; wraps a `BotBrain`. Offline only — bots have map geometry; the online server does not. |
| `bot-brain.ts`    | **THREE-free.** Bot AI: perception (view cone + LOS, hearing gunfire/footsteps, memory, spawn reads), human-like aim (smoothed crosshair chasing a lagged *perceived* target), nav-driven movement with real jumps/boosts, combat strafing and repositioning, per-difficulty skill (`BOT_DIFFICULTY` in `constants.ts`). |
| `bot-nav.ts`      | **THREE-free.** Per-map nav graph built from the boxes (standing nodes; walk / jump / double-jump / boost / drop links; core component; per-node visibility → power positions), A*, box spatial index, spawn helpers. QA headless with `lined run bots:sim`. |
| `audio.ts`        | Procedural weapon SFX (Web Audio) + announcer/medal voice lines (`.ogg`, TTS fallback), with an SFX/announcer volume split. |
| `effects.ts`      | Tracers, impacts, muzzle flashes, hit sparks. |
| `renderer.ts`     | WebGL renderer + environment setup. |
| `textures.ts`     | Procedural texture generation. |
| `medals.ts`       | Streak/medal state machine (first blood, multi-kills, sprees, headshots). |
| `input.ts`        | Pointer lock, mouse-to-yaw/pitch with raw-input + cm/360 sensitivity, keybind resolution. |
| `cosmetics.ts`    | **THREE-free.** The single cosmetic manifest — every kill-effect / rail-colour / hat / unusual / card / emote, its rarity + unlock source, and the cross-slot helpers (`slotOf`, `defaultUnlockedIds`, `levelGrantsAt`) the progression backend reads. |
| `progression.ts`  | **THREE-free.** XP curve + level math shared by client (XP bar) and server (level grants). |
| `challenges.ts`   | **THREE-free.** Daily/weekly challenge definitions + period keys. |
| `hats.ts`         | `WornHat`: a glTF hat seated on the model's `mixamorigHead` each frame (auto-fit, world-follower) + the "unusual" additive particle effects. |
| `emotes.ts`       | Procedural emote poses (`buildEmoteRig` + `applyEmote`): whole-body transforms + arm-bone overrides layered on the idle clip. Shared by the podium + the Locker preview. |
| `podium.ts`       | `PodiumScene`: the self-contained end-of-match top-3 pedestal (soldiers + hats + emotes + label sprites). |
| `character-preview.ts` | `CharacterPreview`: the Locker's live 3D loadout viewer (soldier + hat/unusual + emote + showcase rail beam → kill burst), one focused view per tab. |

The three **THREE-free** modules are the contract between client and server: the
server imports `constants`, `arena-data`, and `types` directly and never pulls in
a renderer.

---

## 3. Movement model

Movement is the skill ceiling, so it is hand-rolled rather than handed to a
physics engine. The player is a kinematic capsule:

- **Ground:** friction then acceleration toward `wishdir`, capped at run speed.
- **Air:** acceleration is applied as a *projection* of `wishdir` onto velocity
  with a separate air cap — the classic Q3 trick that lets strafe-jumping
  accelerate you past straight-run speed.
- **Dash:** an impulse along the input direction on a cooldown.
- **Jumps:** ground jump + a limited number of air jumps; **wall-jump** when
  touching a wall.

The same tunables (`constants.ts`) feed both the client controller and the
server's sanity checks, so honest movement never trips anti-cheat.

---

## 4. Netcode

### Connection & clock

On connect the server sends `welcome { clientId, serverTime }`. The client
periodically `ping { ts }` / receives `pong { ts, serverTime }` to estimate RTT
and align to the **server clock**, trusting the lowest-RTT of the last 8 pongs
(the least-queued, most symmetric sample) and slewing toward it. Everything
time-related (snapshot interpolation, lag-comp rewind) is expressed in
server-clock milliseconds.

### Snapshots & interpolation

The server broadcasts a `state` snapshot at **64 Hz** to every occupied room as
a **binary frame** (`src/game/netcodec.ts`): positions/angles quantized to i16
(3.9 mm / ~0.005° steps), frags/deaths/invuln/ping as u16 — ~30–35 bytes per
player per tick, no `JSON.parse` on the hot path. Slow-changing identity
(name, team, cosmetics, badges) rides a separate **`meta` channel** sent only
on change, so the per-tick row is all numbers.

The client buffers snapshots and **renders remote players in the past** by a
**ping-aware** interpolation delay: each snapshot's *age on arrival*
(estimated server now − its timestamp, measured in the same clock the delay is
applied in, so clock-estimate error cancels) goes into a ~4 s window; the
target is the window's 3rd-largest age + one snapshot interval + 10 ms,
clamped to 55–220 ms. The applied delay moves toward the target at a bounded,
asymmetric rate (rises ≤ 4 %, falls ≤ 2 % playback speed), so the render clock
never wobbles with arrival timing — the failure mode of the earlier EMA-driven
buffer. A 20 ms-ping player renders remotes ~50 ms closer to real time than
the old fixed 110–170 ms; a 150 ms-ping player no longer underruns.
`?interp=fixed` restores the fixed, roster-scaled schedule. On buffer underrun
(loss / a stall) remotes **dead-reckon** from their last velocity for up to
120 ms instead of freezing. The local player is **not** interpolated — it's
simulated immediately for responsiveness.

Both hot messages cross a **transport seam** (`sendUnreliable` /
`onUnreliableBytes`) rather than touching the WebSocket directly. Today the
seam is backed by the same WS; it exists so an unreliable datagram transport
(WebTransport/QUIC — see `docs/NETCODE-UDP-PLAN.md`) can carry them without
touching game code. Snapshots are idempotent absolute state, so a lost or
reordered frame is simply skipped.

### Position updates

The client uploads `pos` every sim tick (**64 Hz**) as a 26-byte binary frame
(`BIN_POS_TICK`) that carries the pose **and the client's sim tick**. That tick
is the point: the client steps its sim inside `requestAnimationFrame`, so on a
60 Hz display every ~16th frame flushes two uploads together, 144 Hz alternates
~14/21 ms gaps, and any hitch flushes several at once. Stamped by *arrival*,
each flush read as "no time passed, then a jump" and every viewer saw that
player micro-stutter even at 20 ms ping (and the speed clamp, dividing by the
arrival gap, dropped real movement). Stamped by *tick*, samples sit exactly
15.625 ms apart on the sender's own timeline whatever the frame pacing or the
network did.

The server plays each sender's timeline back at `now − playout`, where
`playout` covers the 95th percentile of that sender's recent arrival lateness
(~2.5 s window) + half a tick, slewed at bounded asymmetric rates. Rare late
bursts (a sender's GC pause) are bridged by ≤ 48 ms of extrapolation instead
of raising everyone's view of that player; clients send one unchanged pose
before going quiet, so a stop is always zero velocity and extrapolation can't
coast past it. A `HOLD` flag marks gaps where sends were skipped because
nothing changed. Anti-speedhack, on a monotonic arrival clock: the speed
clamp's dt is the claimed sim dt but never more than the real time since the
last accepted upload + 50 ms (banked time can't be spent in one blink), and the
sim clock may not run ahead of its lead baseline by more than 250 ms (a
persistent overrun re-seeds rather than freezing an honest player). Uploads are
sanity-checked (finite, in-arena coordinates, bounded angles wrapped in closed
form, a u32 tick). Legacy `BIN_POS` uploads (no tick) still use the older
arrival-time resampler.

The resampled-and-quantized pose is what goes into BOTH the snapshot and the
lag-comp **position history** — so what a shooter renders and what the server
rewinds to are equal *by construction*.

Harnesses: `scripts/netcode-jitter.ts` (uplink smoothness, legacy vs tick
stamping, emulated frame pacing/hitches/jitter), `scripts/netcode-view.ts`
(end-to-end through the real `NetClient`, emulated downlink stalls),
`scripts/netcode-stress.ts` (server load), `scripts/netcode-load.ts`.

---

## 5. Server authority & lag compensation

The server decides **every hit**. The client never reports a kill — it reports a
*shot ray*.

When a player fires, the client sends:

```
shoot { ox, oy, oz,  dx, dy, dz,  maxDist?,  renderTime? }
```

- `o*` — ray origin (the shooter's eye), `d*` — ray direction (normalized server-side).
- `maxDist` — the distance at which the shot hit a **wall** on the client. The
  server owns no map geometry, so the client supplies this wall cap; the server
  only needs to know "the ray was occluded at this range."
- `renderTime` — the server-clock time the shooter was *displaying others at*
  (i.e. the interpolation delay). This is the key to lag comp.

The server then, for the shooter's room:

1. **Rewinds** every other player to `renderTime` by interpolating their
   position history — reconstructing what the shooter actually saw.
2. Builds each rewound player's **AABB hitbox** (`PLAYER_RADIUS` × `PLAYER_HEIGHT`)
   and raycasts the shot against them.
3. Takes the **nearest** hit inside `maxDist` (so walls still block) and resolves
   a kill — headshot if the hit Y is in the top fraction of the box.

A kill broadcasts `kill { killerId, victimId, headshot, victimPos, respawnPos }`;
the victim is respawned server-side with brief spawn invulnerability. Reaching
the frag limit opens the end-of-match map vote.

This is why online play has **no bots**: bots need map geometry to navigate, and
the server intentionally has none.

---

## 6. Anti-cheat boundary

Because the server is authoritative for hits and score, a modified client is the
threat model. The server is *geometry-free*, so anti-cheat is distance/rate
based rather than occlusion based:

- **Fire-rate gate** — shots faster than the railgun cooldown (minus a small
  jitter tolerance) are dropped.
- **Shot-origin sanity** — the ray origin must be within a few meters of the
  shooter's authoritative server-side eye, so a modified client can't place the
  origin flush against a victim and fire "through" walls.
- **Speed clamp** — `pos` updates implying faster-than-possible movement are
  rejected (they'd otherwise poison both the broadcast snapshot and the
  lag-comp rewind buffer).
- **Rewind clamp** — a shot may only rewind targets so far into the past, so a
  spoofed `renderTime` can't resurrect long-dead positions.
- **Message-rate flood guard** — a socket exceeding an inbound message budget per
  second is closed.

These make modified clients *bounded*, not impossible — stats are explicitly
unranked and best-effort.

Every trip is also recorded (`server/anticheat.ts`) and scored
(`server/anticheat-enforce.ts`), so the account behind a modified client gets a
consequence without a moderator watching:

- **Kick** — 4 guard trips inside 2 minutes is a burst no jittery connection
  produces, so the account is dropped from its live match (the slot is taken
  away, not held for the resume grace, and the client is told why).
- **Ban** — the trip weights add up to 150 points inside 24 hours (move speed
  30, shot origin 25, fire rate 9, frag rate 7, flood/chat 3/2) and the account
  is banned through the same `setBanned` path staff use: sessions revoked, live
  sockets closed, reason stored on the account and written to the audit log
  (`anticheat.kick` / `anticheat.ban`). Staff accounts are never auto-banned.

Guests have no account to act on, so they only get the guards' own drops. The
policy is visible in admin → Anti-cheat, and `ANTICHEAT_ENFORCE=off` is the kill
switch when a tuning change needs reviewing before the 24h window rolls over.

### Player verdicts (`server/verdict.ts`, `/verdict`)

The detector makes the call automatically; Verdict is the player-side review of
that evidence, and it is a trust role rather than a page anyone can open.

- **Eligibility** — signed in, currently unbanned, and never banned (`banned_at`
  is 0 too). Guessing reviewers are kept out by an entrance exam, not by a form.
- **Entrance exam** — 10 dossiers the anti-cheat already knows the answer to
  (half confirmed cheats, half clean players, shuffled per draw). 8/10 passes;
  a fail locks the exam for 24 h. Passing seeds the reviewer's accuracy.
- **Cases** — an enforcement action (kick or ban) opens the offender's case with
  truth `cheat` and the detections that earned it, plus a control case from a
  peer in the same match who tripped nothing (truth `clean`). The control is
  what makes the queue gradeable: voting "cheat" on everything scores badly.
  Cases accept votes for 24 h and are graded when they close.
- **Footage** — every room keeps a rolling five-minute capture of the poses it
  broadcasts, plus frags and beams (`server/room-replay.ts`, sampled on the same
  snapshot tick that feeds lag compensation). When a case opens, the server
  encodes that window in the client's replay-codec format riding the reviewed
  account's eyes, stores it gzipped (`lined_verdict_replays`) and serves it only
  to verified reviewers at `GET /api/verdict/cases/:id/replay`. Because the
  server records it, a modified client cannot hide the moment; the review page
  plays it with the existing `ReplayViewer` and jumps to each signal's timestamp.
  Entrance-exam dossiers are generated, so they get a **constructed** practice
  clip instead (`server/exam-replay.ts`): synthetic actors walking the case
  map's real spawns, with the case's claimed signal scripted in (teleports,
  off-body origins, rapid fire, frag spam) or a clean run for a clean case. Real
  player footage never goes to unvetted exam takers. The same builder backs the
  **practice clips** an active reviewer can regenerate from `/verdict` (five
  dossiers, answers revealed, never graded, replaced on each request), so the
  watch-and-call skill stays available after the exam is over. An unfinished
  exam resumes its existing draw, so any dossier missing a clip (drawn before
  the builder shipped) gets one on read; nothing sits on a dead "no clip" card.
- **Verdicts** — cheating, with one or more methods (the detector's own signal
  names: speed, shot-through-cover, rapid fire, frag spam, flood), or clean.
- **XP** — paid only when the case closed with the player confirmed cheating and
  the reviewer called it: 60 XP plus 15 per correctly identified method (45 cap),
  granted through the normal level/road ledger (`grantBonusXp`). A clean case
  contributes accuracy but no XP.
- **Rewards** — the Juror (10 cases, 70% accuracy) and Arbiter (50, 85%) titles.
  They are entitlements computed live from the reviewer record, never item
  instances, so they cannot be transferred, traded or listed on the market.

---

## 7. Rooms, lobby & map voting (`server/lined-game.ts`)

Every match is a **Room**. A socket is either a **lister** (browsing the lobby)
or **in** exactly one room. Each room has a **mode** (`ffa` | `duel` | `tdm`)
chosen at create/quick-match time; the mode drives capacity and the win
condition, evaluated server-side after every kill:

- **FFA** — first player to `MATCH_FRAG_LIMIT` ends the match → map vote.
- **Duel** — capacity 2. A single continuous 1v1 race: first to
  `DUEL_FRAG_LIMIT` ends the match → map vote (no rounds, no between-round
  pauses). A mid-match leave forfeits to the survivor. **Ranked Duel** reuses
  this exact format (a room with `isRanked`) but ends in an Elo update + room
  dissolve instead of a vote — see "Ranked ladder" below.
- **TDM** — players are balanced onto two teams on join (`team` index 0/1).
  Friendly fire is rejected in `handleShoot`; the first team whose summed frags
  reach `TDM_FRAG_LIMIT` wins (the win rides `vote-start` as `winnerTeam`).

- **Quick-match** drops you into the fullest joinable public room, or makes one.
- **Create** makes a public ("Custom Lobby") or private (invite-code) room.
- **Join** enters a room by id/code; fails with `join-failed { reason }` if it's
  gone or full.

Lobby listers receive `rooms` updates (public, occupied rooms only). When a
player reaches the frag limit the room enters a **vote**: `vote-start` ships a
ballot of maps (excluding the current one); players `vote { mapId }`;
`vote-update` streams the tally; `vote-result` picks the winner (random on ties),
resets the scoreboard, and repositions everyone onto the new map after a short
breather. Empty rooms are reaped on a grace timer (longer for never-joined
invite rooms so a shared code doesn't race a reap).

---

## 8. Wire protocol summary

**Client → server:** `hello` · `list` · `create` · `quickmatch` · `join` ·
`leave` · `vote` · `pos` · `ping` · `shoot`
(`create` and `quickmatch` carry a `mode` — `ffa` | `duel` | `tdm`.)

**Server → client:** `welcome` · `rooms` · `created` · `matched` · `joined` ·
`join-failed` · `peer-joined` · `peer-left` · `state` · `kill` · `respawn` ·
`vote-start` · `vote-update` · `vote-result` · `round` · `pong`
(`joined` carries `mode`/`team`/`roundsToWin`; `state` players carry `team`;
`vote-start` carries `winnerTeam` for TDM; `round` is the Duel between-round
reset with the round tally.)

The wire format is JSON. (The original plan called for a hand-packed binary
snapshot path; JSON is what ships today and is comfortable at the current snapshot
rate — see the plan doc for the binary-protocol notes if you want to revisit it.)

---

## 9. Stats subsystem

`/api/stats` (Express, `server/stats.ts`) is auth-free:

- First request mints a random id into an `httpOnly`, `SameSite=Lax` cookie
  (`igpid`); subsequent requests carry it back. No login, no external provider.
- `GET` returns the player's aggregate stats; `POST` records one match.
- Reported integers are **clamped** server-side, then applied as an **atomic
  SQL upsert** (`column + delta`, with `max()` for bests) in `server/db.ts`, so
  concurrent submits can't clobber each other.

The store is a few SQLite tables created on first import — no ORM, no migrations
(additive columns are added via guarded `ALTER TABLE`). It lives under `DATA_DIR`
(default `./data`).

**Progression** rides the same cookie + table. `POST /api/stats` derives XP from
the clamped delta (curve `floor(100·n^1.5)`), grants level-gated unlocks + credits,
and returns `xpGained` / `level` / `leveledUp` / `newUnlocks` / `creditsGained`.
`GET /api/profile` returns level / XP / credits / unlocked + equipped cosmetics;
`POST /api/equip`, `/api/shop/buy`, `/api/shop/open-case`, and `/api/challenges*`
manage the Locker + daily/weekly challenges. Definitions live in the THREE-free
`src/game/cosmetics.ts` manifest (no DB rows for cosmetic definitions). In MP the
`igpid` cookie also rides the WS upgrade so the game server can **ownership-check**
cosmetic equips.

`GET /api/leaderboard?sort=kills|wins|accuracy&window=all|weekly|daily&limit=N`
(`server/leaderboard.ts`) — one prepared statement per (sort × window), no user
input reaching SQL. `all` reads `lined_stats`; `weekly`/`daily` read
`lined_period_stats` (buckets keyed `d:YYYYMMDD` / `w:<Monday>`, upserted on
online matches only). It pins the caller's own rank, floors the accuracy board at
≥5 games, and only surfaces players with `total_games > 0`. To keep the board from
being trivially inflated, `POST /api/stats` is rate-limited (a dependency-free
in-memory sliding window: ~30 submits per identity per minute, keyed by the player
cookie or IP).

---

## 10. Ranked ladder & seasons (`server/db.ts`, `server/ranked.ts`)

Ranked Duel is a login-only first-to-15 1v1 queue. The rating is written only by
the game server from its own match result (`endRankedMatch` →
`recordRankedResult`); the client never sends an Elo value. Two boards ride that
one result:

- `lined_ranked` — the **career** ladder. Never resets; keeps the all-time peak.
- `lined_ranked_season` — the **season** ladder, keyed `(season_key, player_id)`
  with `season_key = 's<N>'`. A new season key *is* the reset: the first ranked
  match of a season inserts a fresh row at the base rating (1000), so everyone
  starts from the same floor, and older seasons stay in the table as history (the
  profile exposes the previous season's final placement).

Seasons are time-based and independent of the cosmetic item seasons: season 1
starts Monday 2026-01-05 00:00 UTC and each lasts 8 UTC weeks (`RANKED_SEASON_*`
in `src/game/constants.ts`, shared by client + server so both label the same
window). There is no scheduled reset job — the key simply rolls over.

Both boards use symmetric Elo, each computed from that board's own rating pair
(K 40 for a player's first 10 games, 16 at 2100+, else 24), so a returning player
doesn't carry a stale Elo into the new season. `weight` < 1 damps a repeat
opponent's change (anti match-fixing). Matchmaking pairs on the season rating once
this season's 5 placements are in, and on the career rating before that (a fresh
season has everyone at base, so career seeds skill into the pairing).

`GET /api/ranked/me` → `{ profile | null, season }`; `profile` carries the career
fields plus `season` (`null` = no games this season), `lastSeason` and
`seasonInfo`. `GET /api/ranked/leaderboard?scope=season|career` → the top 50 of
that board + `me` + `season`; `scope` defaults to `season`. The lobby card, the
`#N` / tier title and the post-match overlay all use the season standing when
there is one, else career.

---

## 11. Identity, social & public profiles

**Accounts are optional** (guest-by-default): `lined_users` + an opaque httpOnly
session cookie, progression keyed by the account id. Phase 4 adds four surfaces
on top of that, none of which requires an email address:

- **Recovery codes** (`lined_recovery_codes`). `POST /api/auth/recovery/code`
  mints a 16-symbol code (32-symbol alphabet without 0/O/1/I), returns it once
  and stores only its SHA-256 hash; minting again deletes the old row, so there
  is exactly one live code per account. `POST /api/auth/recovery/redeem` hashes
  the presented code, issues a normal session cookie for that account and logs
  `recovery.redeem`. Redemption is rate-limited per IP (6/min) — the code is a
  bearer secret, so treat it like a password.
- **Account email** (`server/mail.ts`, `server/mail-routes.ts`,
  `lined_email_tokens`). An address is optional. Setting or changing it stores it
  unconfirmed and sends a confirmation link (`POST /api/auth/email`,
  `/auth/email/resend`, `/auth/email/verify`). A forgotten password is reset by
  mail: `/auth/email/forgot` always answers `{ ok: true }` (no enumeration) and
  sends a 30-minute link; `/auth/email/reset` stores a new scrypt hash and
  revokes every session. Tokens are single-use and kept only as SHA-256 hashes.
  The link is `/?verify=` / `/?reset=` and the page posts the token back, so a
  mail scanner that opens the URL cannot spend it. Delivery is Resend's HTTPS
  API (`RESEND_API_KEY`), which needs no SMTP port and so works on hosts that
  block outbound mail ports, e.g. Railway Free/Hobby. The sender defaults to
  `Lined <no-reply@lineddots.win>`; `MAIL_FROM` overrides it. Without the key the
  message is logged and dropped.
- **Second factors** (`server/auth-factors.ts`, `lined_totp`, `lined_passkeys`,
  `lined_login_tickets`, `lined_webauthn_challenges`). Both are optional and both
  leave the recovery code working. **Authenticator app (TOTP, RFC 6238):**
  `POST /api/auth/totp/setup` stores a fresh base32 secret *disabled* and returns
  the `otpauth://` URL; `POST /api/auth/totp/enable` turns it on only after a
  correct 6-digit code (±1 step of drift). With it on, `POST /api/auth/login`
  answers `{ twoFactor: 'totp', ticket }` instead of a session — a 5-minute,
  single-use ticket stored by hash — and `POST /api/auth/login/totp` swaps the
  code for the cookie. A code is claimed once (`lined_totp.last_step`), so a
  replay is refused; a wrong code may be retried up to six times per ticket.
  Turning it off needs the password. **Passkeys (WebAuthn):**
  `POST /api/auth/passkeys/options` + `POST /api/auth/passkeys` register a
  credential for the signed-in account; `POST /api/auth/passkeys/login/options`
  (empty `allowCredentials` = discoverable, so no username is needed) +
  `POST /api/auth/passkeys/login` issue the same session cookie with no password.
  Verification is in-house, no dependency: CBOR → COSE key → JWK, then the
  signature over `authenticatorData || SHA-256(clientDataJSON)` (ES256, RS256 or
  Ed25519), with the challenge, origin and `rpIdHash` checked and the signature
  counter only allowed to move forward. Attestation statements are not
  evaluated. The relying party is the origin the request arrived on. `GET /api/auth/security` lists what is on; the sheet lives in
  the account menu (Security).
- **Public profiles** (`/u/:name`, `server/profile-pages.ts`). Server-rendered
  HTML reusing the SEO page shell: level/XP, career stats, ranked career +
  season standing, equipped cosmetics (tier-coloured chips) and the last six
  `match` audit rows for that account. Built from read-only queries — notably
  *not* `getProfile()`, which pays out Career Road catch-up — and cached for a
  minute. Unknown names are a real 404; guests have no page (no durable id).
- **Friends, parties and presence** (`server/friends.ts`, `lined_friends`,
  `lined_party_invites`). One canonical row per relationship (`a_id < b_id`,
  `requested_by`, `pending` → `accepted`), so requests can't be duplicated from
  both directions and only the recipient can accept. Live presence is not stored
  here: `attachLinedWs` exposes `accountPresence(accountId)` (the account's
  socket → current room, map and whether it's joinable) and `server/index.ts`
  injects it into the router. `GET /api/friends` merges the two, exposing a
  friend's room code **only** to an accepted friend. A "party" is the existing
  private room; `POST /api/friends/invite` writes a 10-minute invite row that the
  friend's menu polls, and accepting just joins through the normal WS `join`
  (capacity/duplicate rules still apply). Friends with a joinable lobby show
  **Join**; a live full match shows **Watch**.

**Spectate** was already built on the room model: `spectate` adds a connection to
`room.spectators` (never `members`), so spectators receive meta/state/kill/vote
broadcasts but appear in no snapshot, shot, team or vote. The lobby browser lists
public rooms with a **Watch** action and a spectator count, and ranked duels have
their own live list. Rooms release spectators (`spectate-ended`) when they empty.

**Scoreboard channel.** The end-of-match board needs per-player accuracy, best
streak and headshots, which change slowly and only that screen reads. Rather than
widening every 64 Hz state frame, the tick sends a `{type:'scoreboard', players:
[{id, bestStreak, headshots, accuracy}]}` broadcast once a second to members and
spectators; `NetClient` keeps the latest map and the `roster()` rows merge it in.
The server-side counters are the same ones used for progression, so the board is
as authoritative as the rewards.

---

## 12. Content cadence: seasons, community maps, modes

**Free seasonal track.** `src/game/season.ts` (THREE-free) defines the 12-tier
track on the ranked-season cadence; the catalogue items it pays are ordinary
item defs with `source: { type: 'season' }`, so they equip through the normal
inventory. `server/db.ts` stores `lined_season_progress (player_id, season_key,
xp, claimed)` keyed by the season key — a new key is the reset. On every online
match, after challenge payouts, the server adds the match's XP to the current
season and pays each newly reached tier inside the same SQLite transaction
(credits/keys on the ledger, cosmetics minted bound with origin `season`).
`GET /api/season` and the `season` field on the profile/match reply feed the
menu's Challenges widget + dialog.

**Community maps.** `src/game/community-map.ts` validates a versioned JSON map
(≤ 600 boxes, ≤ 32 spawns, ±320 m, spawns must stand on geometry and not clip)
into an `ArenaMap`. The client registers validated maps for the session
(`registerSessionMap`), and `mapById` resolves them so every normal match path
(render, collision, bots) works unchanged; the map's `theme` selects one of the
shipped world looks. Online upload/sharing stays deferred (population); the
format is the contract a future Workshop-style flow would store.

**Special modes.** `server/lined-game.ts` owns the rules. Room state carries
`ctf` flags/scores; per-player records carry `alive` (LMS) and `ggTier` (Gun
Game). Flag pickups/returns/captures are checked on the snapshot tick; a carrier
who dies or leaves drops the flag. LMS leaves the dead out (hidden via a parked
`respawnAt`) and opens the vote when one player remains; Gun Game advances a tier
per counting frag and ends at the top tier. All three push a compact
`mode-state` message (flags/scores, alive list, tiers) at 1 Hz and on change, so
the 64 Hz snapshot stays numeric; the client renders flags as simple team-
coloured poles and surfaces scores/tiers/elimination in the HUD.
