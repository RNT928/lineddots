// Lined — authoritative game server, in-process with the Next app.
//
// Served at `/ws/lined` on the main app port so it rides the existing
// Cloudflare tunnel (wss://<domain>/ws/lined) — no separate port/process.
//
// ROOMS: every match is a Room. A socket is either a "lister" (browsing the
// lobby) or "in" exactly one room. Quick-match drops you into an open public
// room (or makes one); Create-Match makes a public ("Custom Lobby") or private
// (invite-only) room. Reaching the frag limit starts an end-of-match MAP VOTE,
// then the room resets onto the winning map.
//
// Trust model: the SERVER decides hits. The shooter sends a shot RAY plus the
// server-clock render time it was displaying others at; the server rewinds
// every other player IN THE SAME ROOM to that time (lag compensation) using a
// position history buffer and raycasts their hitboxes. Shared arena geometry
// caps every shot at the nearest wall; the client may shorten that cap.
// Spawns / out-of-bounds use the THREE-free `arena-data` table.

import type { WebSocketServer, WebSocket, RawData } from 'ws';
import { recordDetection } from './anticheat';
import type { DetectionKind } from './anticheat';
import { enforceAccount } from './anticheat-enforce';
import { queueVerdictCase } from './verdict';
import { RoomReplay, type ReplayActorInput } from './room-replay';
import type { ReplayPose } from '../src/game/replay-codec';
import {
  MATCH_FRAG_LIMIT,
  MAX_HORIZONTAL_SPEED,
  TICK_HZ,
  EYE_HEIGHT,
  DUEL_FRAG_LIMIT,
  RANKED_DUEL_FRAG_LIMIT,
  KILLCAM_DURATION_SEC,
  TDM_FRAG_LIMIT,
  TEAM_COUNT,
  CTF_CAPTURES_TO_WIN,
  CTF_FLAG_RADIUS,
  GUN_GAME_TIERS,
  PLAYER_MAX_HP,
  WEAPONS,
  weaponById,
  FRAG_FUSE_S,
  FRAG_MAX_DAMAGE,
  FRAG_MIN_DAMAGE,
  FRAG_RADIUS,
  FRAG_RECHARGE_S,
  ROCKET_MAX_DAMAGE,
  ROCKET_MIN_DAMAGE,
  ROCKET_RADIUS,
  ROCKET_SPEED,
  isLobbedGun,
  lobbedSpec,
  gunGameWeapon,
  shotgunDirections,
  modeCapacity,
  rankedTierName,
  meleeById,
  utilityById,
  isMeleeWeapon,
  countsAccuracy,
  GUARD_CONE_DEG,
  KATANA_PARRY_GAP_MS,
  SHIELD_BREAK_HITS,
  MEDKIT_HEAL,
  MEDKIT_RECHARGE_S,
  FLASH_FUSE_S,
  SMOKE_FUSE_S,
  type GameMode,
  type MeleeId,
  type UtilityId,
} from '../src/game/constants';
import { uniqueHandle } from '../src/game/handles';
import { JOIN_WINDOW_MS, MATCH_LIMIT_MS } from '../src/game/tournaments';
import { readyMatches, recordWinner, sendReminders, setMatchRoom } from './tournaments';
import { grenadeBlast, grenadeVelocity } from '../src/game/grenade';
import { TRAP_ARM_MS, TRAP_MAX_LIVE, TRAP_PLACE_AHEAD, TRAP_RADIUS } from '../src/game/characters';
import {
  ARENA_NET,
  arenaNet,
  isOutOfBounds,
  mapPoolForMode,
  DEFAULT_ARENA_ID,
  MAP_VOTE_DURATION_SEC,
  MAP_VOTE_OPTIONS,
  POTG_GUARD_SEC,
  POST_MATCH_RESET_SEC,
  ROOM_CODE_LEN,
} from '../src/game/arena-data';
import { randomBytes } from 'node:crypto';
import type { CardPayload, Vec3 } from '../src/game/types';
import {
  DEFAULT_RAIL_COLOR,
  DEFAULT_RAILGUN_FINISH,
  isCard,
  isKillEffectStyle,
  DEFAULT_KILL_EFFECT,
  isUnusual,
  titleById,
} from '../src/game/cosmetics';
import type { Loadout, Look } from '../src/game/items/types';
import { addStrangeKills, looksFor, resolveEquipped, resolveTokens } from './economy';
import {
  encodeState,
  decodePos,
  quantizeStateCoord,
  toView,
  POS_FLAG_HOLD,
  type BinStatePlayer,
} from '../src/game/netcodec';
import {
  currentRankedStanding,
  findAccountByName,
  findUserById,
  listFriends,
  listOtherLiveRooms,
  getRankedProfile,
  getRankedRating,
  getRankedSeasonInfo,
  levelFor,
  logEvent,
  publishLiveRooms,
  recordMatch,
  recordRankedResult,
} from './db';
import { accountIdFromCookieHeader } from './auth';
import { containsProfanity } from './profanity';
import { clientIp, RateLimiter } from './security';
import type { IncomingMessage } from 'node:http';
import { mapById } from '../src/game/arena-map-data';
import { rayAabb as rayBox } from '../src/game/collision';
import { validPlayerMove } from './game-validation';
import {
  canPlaceRooms,
  liveGameNodes,
  pickGameNode,
  requestRoomOn,
  type RoomReply,
  type RoomRequest,
} from './nodes';

// Snapshot rate, paired with the client's 64Hz sim + 64Hz position upload so
// the whole pipeline runs on one cadence. The lean-snapshot split (static
// profile moved to the on-change `meta` channel — see broadcastMeta) shrank each
// row ~60%, so even at 64Hz a full 8-player room sends FEWER bytes/sec than the
// old 32Hz fat snapshot did, while giving the client twice the interpolation
// keyframes (smoother direction changes) and finer (15.6ms) lag-comp history.
const SNAPSHOT_HZ = 64;
// Opt-in production/load-test telemetry for diagnosing snapshot cadence and
// socket queueing without logging every tick. Enable with NETCODE_DIAG=1.
const NETCODE_DIAG = process.env.NETCODE_DIAG === '1';
// Identifies this server process in the shared live-room directory: the
// supervisor can run two at once (the active one plus a drained, older one).
const SLOT_ID = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
// Where this host sits in a multi-region deployment (docs/MULTI-SERVER.md).
// LINED_PUBLIC_URL is how a browser reaches this host; with it set, a room
// published here can be joined from any other node sharing the store. Leave both
// unset for the single-server default, where rooms are local-only.
const NODE_URL = (process.env.LINED_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
// Short name for the lobby card's "on another server" chip, taken from the
// hostname (server1.lineddots.win → server1). A game server needs no extra setting.
// Empty on a single server, where no other machine exists.
const NODE_LABEL = (() => {
  if (!NODE_URL) return '';
  try {
    return new URL(NODE_URL).hostname.split('.')[0] ?? '';
  } catch {
    return '';
  }
})();
const NETCODE_DIAG_INTERVAL_MS = 5_000;
// State snapshots are absolute, so sending another one into a backed-up TCP
// socket only makes that viewer see older truth later. Let the queue drain and
// resume from a fresh frame instead. This budget is roughly four full 8p frames.
const MAX_SNAPSHOT_BUFFERED_BYTES = 1024;
const STALE_CLIENT_TIMEOUT_MS = 10_000;
// A dropped in-match player's slot + score are held this long for a reconnect to
// reclaim (via the resume token) before the record is reaped.
const RESUME_GRACE_MS = 20_000;
const EMPTY_ROOM_GRACE_MS = 30_000; // post-match grace for a room that HAS been occupied
const FRESH_ROOM_GRACE_MS = 5 * 60_000; // never-occupied (invite) rooms live longer for slow joins
const KILL_MAX_RANGE = 220;
const SPAWN_INVULN_MS = 1_500; // spawn grace once you have control (matches offline LOCAL_RESPAWN_INVULN_SEC)
// A killed player can't act until their client's killcam finishes, so their
// post-frag invuln must SPAN the killcam and still leave SPAWN_INVULN_MS once
// they regain control — otherwise it elapses mid-killcam and they spawn exposed
// (and are spawn-killable while watching it). Mirrors the offline grace in
// game.ts handleLocalDeath (KILLCAM_DURATION_SEC + grace).
const KILL_RESPAWN_INVULN_MS = KILLCAM_DURATION_SEC * 1000 + SPAWN_INVULN_MS;
// Anti-spawn-kill: a freshly-killed player is HIDDEN from everyone's snapshot and
// untargetable for the length of their killcam, then "appears" at their (already
// away-from-killer) spawn with the remaining invuln. So nobody can see or camp
// the spawn while the victim is stuck watching their killcam — the big 1v1 issue.
const RESPAWN_HIDE_MS = KILLCAM_DURATION_SEC * 1000;
// Anti-camp spawn scoring: distance, aim direction and recently used positions
// are layered on top of "spawn far from threats":
//   1. don't drop a player into a live threat's AIM CONE (their crosshair line), and
//   2. don't reuse a spawn spot a camper might be sitting on.
// Both reshape pickSpawn's distance score (values are in "metres of safety").
const SPAWN_VIEW_RANGE = 50; // m: a threat's aim endangers a spawn within this (covers the maps)
const SPAWN_VIEW_DOT = 0.55; // cos(~57°): past this, the spawn is "in their crosshair"
// Safety cost (m-equiv) for a dead-centre aim. This is LINED — the rail is
// hitscan, so a crosshair-line spawn is just as lethal at 40m as at 5m. So the
// penalty barely falls off with range (mild 0.5 floor), and it's set ABOVE the
// max recent-spawn penalty so the anti-camp avoidance can't be out-voted by the
// variety term (i.e. we never rotate a player INTO a held sightline for variety).
const SPAWN_VIEW_PENALTY = 34;
const SPAWN_RECENT_MS = 5_000; // remember each chosen spawn spot for this long
const SPAWN_RECENT_RADIUS = 6; // m: a candidate within this of a recent spawn counts as reuse
const SPAWN_RECENT_PENALTY = 16; // safety cost (m-equiv) for reusing a just-used spot
// Hard separation: never spawn within this of ANY other player's committed
// position — including a killcam-hidden one (they're about to reappear at the
// spot already written to their record). Stops the "two players materialize on
// top of each other" case that the (live-only) threat set can't see. Enforced as
// a near-hard exclusion with graceful fallback, NOT a soft penalty, so it can't
// be out-voted by the distance/variety scoring.
const SPAWN_SEPARATION = 6;
// Warmup: a short "get ready" countdown at the start of a match. Reuses the
// existing `resumeAt` shot-freeze, so nobody can be fragged before it ends. Set
// on room creation and when a room fills from 1→2 players (a match begins).
const WARMUP_MS = 3_000;
const HISTORY_MS = 1_000; // how far back we keep position history for rewind
// Anti-alias resampling. A client sends its position at ~64Hz and the server
// snapshots at 64Hz on an INDEPENDENT timer, so the last-received position is
// 0–16ms stale by a VARYING amount — at 30–50 m/s (rocket-jump / air-strafe)
// that's ~0.3–0.8m of position wobble per snapshot, the dominant high-speed
// jitter. Instead of snapshotting the raw last-received pos, we resample each
// player to a single consistent instant `now − POS_LAG_MS` by interpolating
// their received-pos buffer (pure interpolation — no extrapolation/overshoot,
// since 64Hz sends keep a sample within 16ms). The SAME resampled pos feeds both
// the snapshot AND the lag-comp history, so what a viewer sees is exactly what
// the server rewinds to → smoother motion AND fewer "hit but no kill".
// The resample lag is PER PLAYER and adaptive: a clean ~40ms sender gets the
// floor; a player whose position arrives in bursts (TCP stalls on their upstream
// — what makes a high-ping player stutter for everyone) gets buffered more, so
// their motion stays smoothly INTERPOLATED instead of held-then-jumped. Sized to
// each sender's measured arrival-jitter. Low-ping players are unaffected.
const POS_LAG_MS = 20; // floor: minimal resample delay for a clean, steady sender
const POS_LAG_MAX_MS = 180; // ceiling: even a very bursty sender isn't delayed past this
const POS_LAG_JITTER_K = 2.5; // how many σ of a sender's arrival-jitter to buffer
const POS_SAMPLE_WINDOW_MS = 300; // received-pos buffer retention (legacy, receive-time stamped)
// ── Tick-stamped uploads (BIN_POS_TICK) ──────────────────────────────────
// A current client stamps every upload with its 64Hz simulation tick. Receive-
// time stamping (above) bakes the sender's FRAME timing into the motion: the
// client steps its sim inside requestAnimationFrame, so on a 60Hz display every
// ~16th frame runs two ticks and flushes two uploads together, on 144Hz the
// gaps alternate ~14/21ms, and any hitch flushes 2–5 at once. Stamped by
// arrival, each flush reads as "no time passed, then a jump" and every viewer
// sees that player micro-stutter, even at 20ms ping. Stamped by tick, samples
// are exactly 15.625ms apart on the sender's own timeline, whatever the frame
// pacing or the network did.
//
// The snapshot tick then plays each sender's timeline back at
//   simTime = now − playoutMs
// where playoutMs covers the 95th percentile of their recent arrival lateness
// (arrival − sim time, over a ~2.5s window) + one tick, so the sample after the
// playout point has almost always arrived (interpolation). The rare late ones —
// a GC pause or long frame on the sender, flushed as a burst — are bridged by a
// short capped extrapolation instead of raising everyone's view of that player
// by the hitch (a rolling MAX doubled the delay for a routine 45ms hitch).
// Clients send one unchanged sample before going quiet, so a stop is always
// visible as zero velocity and extrapolation never runs past it. playoutMs
// slews toward its target at a bounded rate — asymmetric: rises quickly for a
// sender that turns bursty, relaxes slowly — and snaps only on a large
// discontinuity, so playback speed never wobbles with arrival timing.
const TICK_MS = 1000 / TICK_HZ;
const POS_TICK_SAMPLE_WINDOW_MS = 600; // sample retention on the sim timeline
const POS_LATE_WINDOW = 160; // lateness samples kept (~2.5s at 64Hz)
const POS_LATE_PERCENTILE = 0.95;
const POS_LATE_RECOMPUTE_MS = 250;
const POS_EXTRAP_MAX_MS = 48; // bridge at most 3 ticks past the newest sample
const POS_PLAYOUT_MARGIN_MS = 2;
const POS_PLAYOUT_TICKS = 0.5; // headroom past the lateness target (the rest is bridged by extrapolation)
const POS_PLAYOUT_RISE_MS_PER_S = 80; // ≤8% slow-down while absorbing a burstier sender
const POS_PLAYOUT_FALL_MS_PER_S = 20; // ≤2% speed-up while relaxing
const POS_PLAYOUT_SNAP_MS = 400; // beyond any stall the cap allows: a real discontinuity, snap once
const POS_PLAYOUT_EXTRA_MAX_MS = 200; // max playout above the newest upload's lateness
// Anti-speedhack for tick-stamped uploads — two bounds, both on a MONOTONIC
// arrival clock (an NTP step can't trip them):
//  • per upload, the speed clamp's dt is the claimed sim dt but never more
//    than the real time since the last accepted upload + POS_DT_SLACK_MS, so
//    time banked by letting the sim clock fall behind can't be spent in one
//    blink (honest multi-tick flushes need only a tick of slack each);
//  • cumulatively, the sim clock may not run ahead of its lead baseline
//    (sim ms − arrival ms) by more than POS_LEAD_SLACK_MS; the baseline creeps
//    at POS_LEAD_CREEP_PER_S. A persistent overrun (POS_LEAD_RESEED_REJECTS in a
//    row, ~0.5s — e.g. a first upload that arrived very late behind a TCP
//    retransmit set the baseline low) re-seeds it rather than freezing an
//    honest player; that upload's clamp gets real time only.
const POS_DT_SLACK_MS = 50;
// Movement credit for the speed clamp, on every path: real time accrues per
// RECEIVED upload (so a player whose uploads were briefly rejected can still
// catch up), but a silent gap accrues at most POS_SILENT_CREDIT_MS — "go
// silent, then blink" used to allow 80 m/s × the whole silence. Honest clients
// never need more: idle ones heartbeat every 250ms without moving, and a
// stalled connection re-delivers every tick in order. Reset on each accept.
const POS_SILENT_CREDIT_MS = 100;
const POS_LEAD_SLACK_MS = 250;
const POS_LEAD_CREEP_PER_S = 20;
const POS_LEAD_RESEED_REJECTS = 32;
// Upload sanity: finite, in-arena magnitudes. A float32 yaw of ~1e30 used to
// spin the angle-wrap loop forever (the whole server hung).
const POS_MAX_COORD = 1e4;
const POS_MAX_ANGLE = 1e3;
const POS_RESAMPLE_TELEPORT = 5; // m between adjacent samples above which we DON'T lerp (respawn)
// Clamp how far a shot may rewind targets. The server-side rewind is uplink +
// the shooter's interp delay (≈ RTT + ~30ms with the ping-aware delay), so this
// keeps exact lag comp up to ~470ms RTT (the old fixed 110ms delay reached ~480).
const MAX_REWIND_MS = 500;
const DEFAULT_CAPACITY = 8;
// Anti-cheat / abuse guards. The server is authoritative for hits + score, so
// these are the trust boundary against modified clients.
const SHOT_ORIGIN_MAX_DIST = 3; // shot origin must be within this of the shooter's server eye
const FIRE_RATE_TOLERANCE_MS = 80; // jitter slack under RAIL_COOLDOWN before a shot is dropped
// The fire gate can only time shots by ARRIVAL, and arrival is not the fire
// time: a stalled tick or a buffered socket hands us several messages in one
// flush, so two shots the client fired a cooldown apart get handled in the same
// millisecond (the pos clamp below documents the same artifact — it was dropping
// legitimate movement). Stamping those as violations flagged honest players and
// ate their shot, so one compressed shot is forgiven per FIRE_GRACE_MS, and only
// a client that keeps arriving early (a real stream) is flagged.
const FIRE_GRACE_MS = 3_000; // one flushed shot forgiven per window at most
const FIRE_DROP_FLAG_AFTER = 3; // consecutive early shots (grace spent) before a detection
const MAX_MOVE_SPEED = MAX_HORIZONTAL_SPEED * 1.6; // reject pos deltas faster than this (m/s)
// Generous vertical cap: legit jumps/boosts/long falls peak ~45 m/s, so 80
// never flags real play but still catches noclip/fly teleports (100s of m/s).
const MAX_VERTICAL_SPEED = 80;
// Kick a player who hasn't moved or fired in this long (frees a slot in 2-cap
// duel rooms; generous so a brief alt-tab doesn't drop you).
const AFK_TIMEOUT_MS = 120_000;
const MSG_RATE_WINDOW_MS = 1_000;
const MSG_RATE_LIMIT = 150; // inbound messages/sec before a socket is closed (flood guard)
// Voice handshake relay: a burst of SDP + ICE per peer is normal, so this has
// its own generous per-second cap and a payload-size ceiling. Audio itself never
// reaches the server (the peers exchange it directly over WebRTC).
const VOICE_SIGNAL_RATE_LIMIT = 80;
const VOICE_SIGNAL_MAX_CHARS = 16_000;
// Global lobby chat guards. Stricter than the socket flood guard above: chat is
// the one place a client picks the content, so it's rate-limited per sender,
// length-capped, sanitized, and run through the username profanity filter.
const CHAT_MAX_LEN = 240; // hard cap after sanitize
const CHAT_RATE_WINDOW_MS = 10_000; // rolling per-sender window
const CHAT_RATE_LIMIT = 6; // messages per window before we drop + notify
const CHAT_HISTORY_MAX = 50; // recent messages replayed to a client on open
// Hitbox dims (must match the client's PLAYER_RADIUS / PLAYER_HEIGHT).
const PLAYER_RADIUS = 0.4;
const PLAYER_HEIGHT = 1.8;
const HEADSHOT_FRAC = 0.72;
// Server-authoritative progression (see settleClient). The flat "match played"
// base XP is pro rata by time present, full at this, so join/leave (or
// join/frag/forfeit) cycling earns ~0 base.
const PRESENCE_FULL_MS = 180_000;
// A match is only recorded at all (XP, total_games, the "games" challenge) for
// a player present at least this long, or with at least one frag/death.
const MIN_RECORD_PRESENCE_MS = 45_000;
// Repeat-victim decay (FFA/TDM): the first VICTIM_FULL_KILLS frags on the same
// player (account, or network identity for a guest) in one match are full
// value, then kill/headshot/streak XP halves
// every further VICTIM_DECAY_EVERY. Duels are exempt — one opponent is the
// format, and a duel is capped at its frag limit — unless both players share a
// network (a second account on the same machine).
const VICTIM_FULL_KILLS = 5;
const VICTIM_DECAY_EVERY = 5;
// A TDM team win only counts for a member who was in the match at least this
// long (no joining 10s before the end to collect the win + first-win bonus).
const TDM_WIN_MIN_PRESENCE_MS = 60_000;
// A forfeit (opponent left a duel/ranked) only counts as a WIN for XP if the
// survivor had reached this fraction of the frag limit — otherwise it's a no
// contest (stops two accounts trading instant forfeits for win XP). Elo is
// unaffected (endRankedMatch decides that).
const FORFEIT_WIN_MIN_FRAC = 1 / 3;

type Vec = Vec3;
type ClientId = string;
type RoomId = string;
type HistorySample = { t: number; x: number; y: number; z: number };
// Received-pos sample used to resample to snapshot time. `t` is the RECEIVE
// time for legacy uploads, or the sender's SIM time (tick × TICK_MS) for
// tick-stamped ones — see PosTimeline.
type PosSample = { t: number; x: number; y: number; z: number; yaw: number };
// Per-sender playback state for tick-stamped uploads (see TICK_MS above).
type PosTimeline = {
  lastTick: number; // last accepted sim tick (-1 = none yet → legacy path until one arrives)
  lastArrival: number; // server ms (Date.now) of the last accepted upload
  lastMono: number; // monotonic ms (performance.now) of the last accepted upload
  leadBase: number; // anti-speedhack baseline of (sim ms − monotonic arrival ms)
  leadRejects: number; // consecutive over-lead rejections (→ re-seed)
  late: Float64Array; // ring of recent (arrival ms − sim ms)
  lateCount: number;
  lateIdx: number;
  lateTarget: number; // POS_LATE_PERCENTILE of the ring, refreshed every POS_LATE_RECOMPUTE_MS
  lateRecomputeAt: number;
  lastLate: number; // lateness of the newest upload
  playoutMs: number; // APPLIED offset: render the sim time now − playoutMs (0 = unseeded)
};

type ClientRecord = {
  id: ClientId;
  socket: WebSocket;
  name: string;
  roomId: RoomId | null; // null while browsing the lobby OR spectating
  spectating: RoomId | null; // room this connection is watching (read-only); null when playing/browsing
  pos: Vec;
  yaw: number;
  pitch: number;
  frags: number;
  deaths: number;
  hp: number; // server-authoritative health; 0 → the shot kills (see handleShoot)
  invulnUntilMs: number;
  respawnAt: number; // >0 and in the future → hidden + untargetable (killcam window); 0 = live
  connectedAt: number;
  lastSeen: number;
  lastActiveMs: number; // last meaningful input (real movement or a shot) — for AFK
  rttMs: number; // client-reported round-trip ping, echoed to the scoreboard
  resumeToken: string; // opaque token a reconnecting client presents to reclaim this slot
  disconnectedAt: number; // ms timestamp the socket dropped (0 = connected); resume grace
  lastRecoverMs: number; // last void-recovery time (debounces stale OOB positions)
  lastShotMs: Map<string, number>; // fire-rate gate, PER WEAPON (each gun/blade cools down on its own clock)
  fireGraceMs: number; // when the gate last forgave a flushed (arrival-compressed) shot
  fireDrops: number; // consecutive early shots dropped since the last accepted one
  lastThrowMs: number; // frag throw gate (one frag per recharge)
  // Loadout slots 3 and 4 (the client names them on join and on change). The
  // server owns what they DO: a katana parry, a shield block that breaks, and
  // which utility a throw/use spends.
  melee: MeleeId; // slot-3 item; a swing resolves as this weapon
  utility: UtilityId; // slot-4 item; a throw uses it, a medkit heals
  guardOn: boolean; // slot 3 raised (RMB) — the katana parry / shield block
  guardSince: number; // ms timestamp the current guard went up (parry window)
  guardReadyAt: number; // a blocked parry's recovery ends at this ms
  shieldHits: number; // shots the shield can still eat; 0 = broken for this life
  healReadyAt: number; // ms timestamp the next medkit use is allowed
  mags: Map<string, number>; // rounds left per gun id — the server owns ammo
  reloadUntilMs: number; // firing is blocked until this passes (reload window)
  lastPosMs: number; // for the pos-update speed clamp
  lastPosRxMono: number; // monotonic ms of the last RECEIVED pos (accepted or not)
  posCreditMs: number; // movement time the speed clamp allows (see POS_SILENT_CREDIT_MS)
  msgWindowStart: number; // inbound message-rate window start
  msgCount: number; // messages seen in the current window
  roomWindowStart: number; // room-creation rate window start
  roomCount: number; // rooms created in the current window
  chatWindowStart: number; // global-chat rate window start
  chatCount: number; // chat messages sent in the current window
  history: HistorySample[]; // ascending by t (RESAMPLED positions — see snapshot tick)
  posSamples: PosSample[]; // received-pos buffer (receive- or sim-time stamped) for resampling
  posTl: PosTimeline; // tick-stamped playback timeline (unused by legacy uploads)
  renderPos: { x: number; y: number; z: number; yaw: number }; // resampled pos for snapshot + history
  posGapEma: number; // EMA of inter-arrival gap of this player's pos (while moving)
  posGapJitterEma: number; // EMA of that gap's deviation → sizes their adaptive resample lag
  // Rolling aim stats for the anti-aimbot heuristic (decayed each window).
  aimShots: number;
  aimHits: number;
  aimHeadshots: number;
  aimFlagged: boolean; // statistical outlier → frags throttled
  // Per-match counters for server-authoritative progression. Reset with
  // frags/deaths (join, map-vote reset), carried over on resume, consumed by
  // settleClient at match end / mid-match leave.
  mShots: number; // accepted shots (past the fire-rate/origin/warmup gates), minus shots spent on non-counting victims
  mHits: number; // shots that landed a counting frag
  mKills: number; // counting frags: victims that aren't you (see sameIdentity)
  mKillWeight: number; // Σ repeat-victim weights of those frags (≤ mKills)
  mVictims: Map<string, number>; // victim identity (identityKey) → counting frags on them this match
  mHeadshots: number; // frags that were headshots
  mStreak: number; // current kill streak (reset on death)
  mBestStreak: number;
  mStartedAt: number; // ms: when this player's current match began (join / reset)
  mSettled: boolean; // this match's progression is already recorded
  undeliveredProgression: object | null; // a `progression` push that found the socket closed (resent on resume)
  team: number | null; // team index (0/1) in TDM/CTF; null otherwise
  // CTF/LMS/Gun Game per-match state. `alive` is authoritative for LMS (a dead
  // player does not respawn until the next match). `ggTier` is the Gun Game
  // ladder step (0 = first gun, advances per counting frag).
  alive: boolean;
  ggTier: number;
  hat: string; // equipped hat cosmetic id (echoed to other players in snapshots)
  unusual: string; // equipped unusual-effect cosmetic id
  emote: string; // equipped podium-emote cosmetic id
  nameColor: string; // equipped nameplate-color cosmetic id (echoed in snapshots)
  spawnEffect: string; // equipped spawn-in-effect cosmetic id (echoed in snapshots)
  killEffect: string; // equipped finisher (kill-effect style) — stamped on this player's kills
  title: string; // equipped title cosmetic id (flair under the name; echoed in snapshots)
  railColor: string; // equipped rail-beam color cosmetic id (echoed so others/spectators see your beam)
  railgunFinish: string; // equipped railgun-finish (gun skin) cosmetic id (echoed for the 3rd-person gun)
  weapon: string; // held item id (gun / melee / utility) — echoed in `meta` for the 3rd-person model
  looks: Loadout; // v3: resolved Looks of the equipped items (broadcast in `meta`)
  strangeUids: string[]; // equipped Strange instances that earn this match's counted frags
  lastTauntMs: number; // taunt rate-limit
  lastCloakMs: number; // cloak rate-limit (Phantom)
  lastTrapMs: number; // Trip Mine plant rate-limit (Trapper)
  voiceOn: boolean; // in the room's voice mesh (mic is client-side only)
  voiceSignalStart: number; // handshake relay rate window start
  voiceSignalCount: number; // handshake messages in the current window
  lastLoadoutMs: number; // loadout re-resolve throttle (see queueLoadout)
  pendingLoadout: (() => { looks: Loadout; strangeUids: string[] }) | null;
  loadoutTimer: ReturnType<typeof setTimeout> | null;
  crosshair: string; // equipped crosshair as a share-code string ('' = default); echoed for spectators
  card: CardPayload | null; // playercard shown on the victim's killcam
  playerId: string; // account id from the igsession cookie on the WS upgrade, '' if guest
  netId: string; // client network identity (IP) from the WS upgrade — see netIdFrom
  admin: boolean; // account is_admin — drives the staff badge (echoed in snapshots)
  verified: boolean; // account is_verified — drives the blue check (echoed in snapshots)
};

type Room = {
  id: RoomId;
  name: string;
  mode: GameMode;
  mapId: string;
  isPublic: boolean;
  // Ranked Duel: a single first-to-N 1v1 (no rounds, no map vote). Reuses the
  // duel room machinery (capacity 2, 1v1 maps + spawns) but ends via Elo update +
  // room dissolve instead of rounds/vote. Kept out of the public lobby list.
  isRanked: boolean;
  tourney?: { tid: string; round: number; slot: number; a: string; b: string; createdAt: number; startedAt: number };
  capacity: number;
  hostId: ClientId | null;
  members: Set<ClientId>;
  spectators: Set<ClientId>; // read-only observers; not players (never in snapshots/shots/teams/votes)
  state: 'active' | 'voting';
  vote: {
    options: string[];
    votes: Map<ClientId, string>;
    endsAt: number;
    winnerId: ClientId | null;
    winnerTeam: number | null;
  } | null;
  resumeAt: number; // ms timestamp; shots ignored until then (post-vote breather)
  matchStartAt: number; // when the current match went live (its warmup end) — for match length
  firstBloodAwarded: boolean; // first kill of the current match has landed
  emptySince: number; // ms timestamp it became empty, 0 if occupied
  wasEverOccupied: boolean; // distinguishes a never-joined invite room from a post-match empty
  createdAt: number;
  // Recently-used spawn spots (anti-camp): pickSpawn penalizes candidates near
  // these so a camper can't farm the same spawn. Pruned by age (SPAWN_RECENT_MS).
  recentSpawns: { x: number; z: number; t: number }[];
  // Players who already left this match with a recorded partial — they still
  // count as opponents for the "someone else played" win rule. Reset per match.
  matchLeft: { id: ClientId; playerId: string; netId: string }[];
  // Trip Mines live on the room, not on a player: they outlive their planter
  // and are swept when that player leaves or the map changes.
  traps: TrapState[];
  // CTF flag state (null outside CTF). Two flags, one per team; a carried flag
  // tracks the carrier's live position, a dropped one stays where it fell.
  ctf: CtfState | null;
  // Server-side capture of the last few minutes, so an anti-cheat case can show
  // the reviewer what actually happened (see room-replay.ts). Created lazily on
  // the snapshot tick; dropped with the room and reset on a map change.
  replay?: RoomReplay;
};

type CtfFlag = {
  team: number; // the team that OWNS this flag
  state: 'base' | 'carried' | 'dropped';
  carrierId: ClientId | null;
  x: number;
  y: number;
  z: number;
};
type CtfState = { flags: CtfFlag[]; scores: [number, number] };
// A Trip Mine the server planted. Mines are server-owned so every client renders
// the same one and only the server's blast can take a player's HP.
type TrapState = { id: string; owner: ClientId; x: number; y: number; z: number; armedAt: number };

type ClientMessage =
  | { type: 'hello'; name?: string }
  | { type: 'list' }
  | { type: 'create'; name?: string; mapId?: string; isPublic?: boolean; capacity?: number; mode?: string }
  | { type: 'quickmatch'; name?: string; mode?: string }
  | { type: 'ranked-queue' }
  | { type: 'ranked-cancel' }
  | { type: 'ranked-rooms' }
  | { type: 'party-create' }
  | { type: 'party-invite'; name?: string }
  | { type: 'party-respond'; id?: string; accept?: boolean }
  | { type: 'party-leave' }
  | { type: 'party-kick'; name?: string }
  | { type: 'party-start'; mode?: string }
  | { type: 'join'; roomId?: string; name?: string }
  | { type: 'spectate'; roomId?: string; name?: string }
  | { type: 'resume'; token?: string; roomId?: string; name?: string }
  | { type: 'leave' }
  | { type: 'vote'; mapId?: string }
  | { type: 'hat'; id?: string }
  | { type: 'unusual'; id?: string }
  | { type: 'emote'; id?: string }
  | { type: 'nameColor'; id?: string }
  | { type: 'spawnEffect'; id?: string }
  | { type: 'killEffect'; id?: string }
  | { type: 'title'; id?: string }
  | { type: 'railColor'; id?: string }
  | { type: 'railgunFinish'; id?: string }
  | { type: 'weapon'; id?: string }
  | { type: 'loadout'; uids?: unknown }
  | { type: 'taunt' }
  | { type: 'cloak'; ms?: number }
  | { type: 'trap' }
  | { type: 'crosshair'; code?: string }
  | { type: 'card'; card?: unknown }
  | { type: 'chat'; text?: string }
  | { type: 'voice'; on?: boolean }
  | { type: 'voice-signal'; to?: string; data?: unknown }
  | { type: 'pos'; x: number; y: number; z: number; yaw: number; pitch?: number; tick?: number; flags?: number }
  | { type: 'ping'; ts: number; rtt?: number }
  | {
      type: 'shoot';
      ox: number;
      oy: number;
      oz: number;
      dx: number;
      dy: number;
      dz: number;
      maxDist?: number;
      renderTime?: number;
      weapon?: string;
    }
  | {
      type: 'throw';
      ox: number;
      oy: number;
      oz: number;
      dx: number;
      dy: number;
      dz: number;
    }
  | { type: 'reload'; weapon?: string }
  | { type: 'kit'; melee?: string; utility?: string }
  | { type: 'guard'; on?: boolean }
  | { type: 'heal' };

// Server→client lobby social payloads (presence list + global chat). Identity
// fields are SERVER-set from the account, never the client, so chat can't be
// used to impersonate or to inject an unmoderated name.
type PresencePlayer = { name: string; admin: boolean; verified: boolean; inMatch: boolean };
type PresenceBroadcast = {
  type: 'presence';
  online: number; // distinct accounts + guest sockets currently connected
  guests: number; // connected sockets without an account
  players: PresencePlayer[]; // registered, deduped by account, name-sorted
};
type ChatBroadcast = {
  type: 'chat';
  id: number;
  name: string; // account username, or a random guest handle for anonymous senders
  text: string; // sanitized + length-capped
  ts: number;
  admin: boolean;
  verified: boolean;
  guest: boolean;
  spectator?: boolean; // true when the sender is watching, not playing
};

// Economy v3: what a player wears is a set of Looks resolved SERVER-SIDE from
// their equipped item instances (server/economy.ts) — the client only names the
// uids it wants shown ({type:'loadout'}), and each is ownership-checked. The
// legacy per-slot fields on ClientRecord (hat, railColor…) are derived from the
// Looks so pre-v3 code paths keep working.
const TAUNT_COOLDOWN_MS = 3_000;
// Phantom's cloak relay: the longest window the server will pass on, and the
// minimum gap between a player's cloaks (the client's own cooldown is 18 s).
const CLOAK_MAX_MS = 6_000;
const CLOAK_RATE_MS = 15_000;
// Trapper's Trip Mine: the plant cooldown the client shows (characters.ts).
const TRAP_PLANT_COOLDOWN_MS = 5_000;
// The held-item ids the client may report for the 3rd-person model (see
// Game.heldWeaponId). Anything else is ignored.
const HELD_ITEM_IDS = new Set([
  'rail', 'rifle', 'shotgun', 'sniper', 'rpg', 'gl', 'handgun', 'revolver', 'uzi', 'flare',
  'blade', 'katana', 'shield', 'frag', 'medkit', 'flash', 'smoke',
]);

// Unusual-effect id ('fx.embers') → the legacy per-slot unusual id, if one exists.
function legacyUnusual(look: Look | undefined): string {
  const id = look?.e ? `unusual.${look.e.replace(/^fx\./, '')}` : '';
  return id && isUnusual(id) ? id : 'unusual.none';
}

// Copy resolved Looks onto a record (+ the derived legacy fields).
function applyLooks(c: ClientRecord, looks: Loadout, strangeUids: string[]): void {
  c.looks = looks;
  c.strangeUids = strangeUids;
  c.hat = looks.hat?.d ?? 'hat.none';
  c.unusual = legacyUnusual(looks.hat);
  c.emote = looks.emote?.d ?? 'emote.cheer';
  c.nameColor = looks.nameColor?.d ?? 'name.default';
  c.spawnEffect = looks.spawn?.d ?? 'spawn.beam';
  const fin = looks.finisher?.d;
  c.killEffect = fin && isKillEffectStyle(fin) ? fin : DEFAULT_KILL_EFFECT;
  c.title = looks.title?.d ?? 'title.none';
  c.railColor = looks.beam?.d ?? DEFAULT_RAIL_COLOR;
  c.railgunFinish = looks.finish?.d ?? DEFAULT_RAILGUN_FINISH;
  // Keep the killcard in step with the equipped card + title.
  if (c.card) {
    const cardId = looks.card?.d;
    c.card.style = cardId && isCard(cardId) ? cardId : 'card.slate';
    c.card.title = titleById(c.title).text;
  }
}

// Per-connection room-creation budget: a client may mint at most ROOM_BUDGET
// rooms per ROOM_WINDOW_MS. Stops `create`/`quickmatch` spam from flooding the
// room map with phantom lobbies (each otherwise lives out a reap grace window).
const ROOM_WINDOW_MS = 15_000;
const ROOM_BUDGET = 8;
function chargeRoomCreate(record: ClientRecord, ts: number): boolean {
  if (ts - record.roomWindowStart > ROOM_WINDOW_MS) {
    record.roomWindowStart = ts;
    record.roomCount = 0;
  }
  if (record.roomCount >= ROOM_BUDGET) return false;
  record.roomCount += 1;
  return true;
}

// Sanitize a client-sent playercard into a bounded, trusted shape before we
// relay it to other players (cosmetic-only). The NAME is forced to the
// server-known name (clients can't impersonate on the killcam), the LEVEL to
// the account's real level (guests 1), the STYLE is
// ownership-checked, the TITLE is forced from the player's server-validated
// equipped title (never the client payload), and stat strings are length-clamped.
function sanitizeCard(
  raw: unknown,
  serverName: string,
  equippedStyle: string,
  flags: { admin: boolean; verified: boolean; title: string; level: number },
): CardPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = serverName.slice(0, 24);
  // The account's real (XP-derived) level — never the client's claim.
  const level = flags.level;
  // The card style is the server-validated equipped card, never the client's claim.
  const style = isCard(equippedStyle) ? equippedStyle : 'card.slate';
  const stats: { label: string; value: string }[] = [];
  if (Array.isArray(o.stats)) {
    for (const s of o.stats.slice(0, 3)) {
      if (s && typeof s === 'object') {
        const ss = s as Record<string, unknown>;
        stats.push({
          label: typeof ss.label === 'string' ? ss.label.slice(0, 16) : '',
          value: typeof ss.value === 'string' ? ss.value.slice(0, 12) : '',
        });
      }
    }
  }
  // verified/admin/title are SERVER-set (from the account + validated equipped
  // title), never the client payload, so a modified client can't fake a blue
  // check, staff badge, or a title it hasn't earned on its killcard.
  return { name, level, style, stats, title: flags.title, verified: flags.verified, admin: flags.admin };
}

// The flair text shown under a player's name / on their killcard for their
// equipped title. Static titles use their manifest text; the live 'ranked' title
// resolves to the player's CURRENT standing — top-10 → "#N", otherwise their tier
// name, and '' if they've never played ranked. The standing is the live season's
// ladder once they've played this season (that's the ladder you're on), else
// career. Resolved server-side so the badge is authoritative (a client can't fake
// "#1") and stays live as ratings move.
function resolveTitleText(playerId: string, titleId: string): string {
  const t = titleById(titleId);
  if (t.dynamic === 'ranked') {
    if (!playerId) return '';
    const p = getRankedProfile(playerId);
    if (!p || p.games === 0) return '';
    const s = currentRankedStanding(p);
    return s.rank >= 1 && s.rank <= 10 ? `#${s.rank}` : rankedTierName(s.rating);
  }
  return t.text;
}

// The WS upgrade request, as far as this module reads it.
type UpgradeReq = IncomingMessage;

function netIdFrom(req?: UpgradeReq): string {
  return req ? clientIp(req) : 'unknown';
}

// Are these the same player for progression purposes? Same account, or a guest
// on your own network (your own guest tab). Two DIFFERENT accounts on one
// network — friends at a LAN, a school lab, a household — are different
// players: their frags count, but always under the repeat-victim decay (see
// the kill handler), so a second account on the same machine can't be farmed
// for full XP. An undeterminable IP never matches.
function sameIdentity(
  a: { playerId: string; netId: string },
  b: { playerId: string; netId: string },
): boolean {
  if (a.playerId && a.playerId === b.playerId) return true;
  if (a.playerId && b.playerId) return false;
  return sameNetwork(a, b);
}

function sameNetwork(a: { netId: string }, b: { netId: string }): boolean {
  return a.netId !== 'unknown' && a.netId === b.netId;
}

// Stable per-player key for repeat-victim decay: the account, else the network.
function identityKey(c: { playerId: string; netId: string }): string {
  return c.playerId ? `a:${c.playerId}` : `ip:${c.netId}`;
}

function genId(len = 8): ClientId {
  return Math.random().toString(36).slice(2, 2 + len);
}

// Cryptographically-strong token for slot reclaim — it's the only secret
// guarding the resume path, so it must not come from predictable Math.random().
// Wrap an angle to [-π, π] in closed form (a subtract-2π loop never ends for
// huge inputs).
function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function newPosTimeline(): PosTimeline {
  return {
    lastTick: -1,
    lastArrival: 0,
    lastMono: 0,
    leadBase: 0,
    leadRejects: 0,
    late: new Float64Array(POS_LATE_WINDOW),
    lateCount: 0,
    lateIdx: 0,
    lateTarget: 0,
    lateRecomputeAt: 0,
    lastLate: 0,
    playoutMs: 0,
  };
}

function genToken(): string {
  return randomBytes(24).toString('base64url');
}

function dist(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function clampInt(v: unknown, lo: number, hi: number, fb: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function parseMode(v: unknown): GameMode {
  return v === 'duel' || v === 'tdm' || v === 'ctf' || v === 'lms' || v === 'gungame' ? v : 'ffa';
}

// Ray vs axis-aligned box; returns entry distance t (along a unit dir) or null.
function rayAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  min: Vec, max: Vec,
): number | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  const o = [ox, oy, oz];
  const d = [dx, dy, dz];
  const lo = [min.x, min.y, min.z];
  const hi = [max.x, max.y, max.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < lo[i] || o[i] > hi[i]) return null;
    } else {
      const inv = 1 / d[i];
      let t1 = (lo[i] - o[i]) * inv;
      let t2 = (hi[i] - o[i]) * inv;
      if (t1 > t2) [t1, t2] = [t2, t1];
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }
  if (tmax < 0) return null;
  return tmin < 0 ? 0 : tmin;
}

// The admin API asks the live game server to drop a banned account's sockets
// immediately. Registered by attachLinedWs; a no-op before the socket attaches
// (and in unit tests that only import the database).
let kickAccountSockets: ((playerId: string, reason: string) => void) | null = null;
export function kickAccount(playerId: string, reason = 'banned'): void {
  kickAccountSockets?.(playerId, reason);
}

// A public match placed by the main server (docs/MULTI-SERVER.md): the main
// server asks this machine to create the room, then tells the browser to open
// its match socket here. Registered by attachLinedWs; null before the socket
// attaches (and in unit tests that only import the database/room helpers).
let createRequestedRoom: ((request: RoomRequest) => RoomReply | null) | null = null;
export function createRoomForNode(request: RoomRequest): RoomReply | null {
  return createRequestedRoom?.(request) ?? null;
}

// ── Staff controls over live matches (admin console → Live) ─────────────────
// The console lists the occupied rooms on this process and can drop one player
// or end a match. Both paths go through the normal leaveRoom, so a teardown
// records a partial loss and can never hand out a win. Registered by
// attachLinedWs; a no-op before the socket attaches.
export type AdminLiveMatchPlayer = {
  clientId: string;
  name: string;
  playerId: string;
  kills: number;
  deaths: number;
  team: number | null;
  connected: boolean;
};
export type AdminLiveMatch = {
  id: string;
  name: string;
  mode: GameMode;
  mapId: string;
  isPublic: boolean;
  isRanked: boolean;
  state: Room['state'];
  capacity: number;
  spectators: number;
  createdAt: number;
  matchStartAt: number;
  players: AdminLiveMatchPlayer[];
};
// A staff edit to a live room. A new map restarts the match on it with fresh
// scores (the same reset a map vote does); capacity/visibility apply at once.
export type AdminMatchUpdate = { mapId?: string; capacity?: number; isPublic?: boolean };
export type AdminMatchUpdateResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'bad_map' | 'bad_capacity' };
type MatchControl = {
  list(): AdminLiveMatch[];
  kick(roomId: string, clientId: string): 'ok' | 'not_found';
  end(roomId: string): 'ok' | 'not_found';
  update(roomId: string, patch: AdminMatchUpdate): AdminMatchUpdateResult;
};
let matchControl: MatchControl | null = null;
export function liveAdminMatches(): AdminLiveMatch[] {
  return matchControl?.list() ?? [];
}
export function adminKickFromMatch(roomId: string, clientId: string): 'ok' | 'not_found' {
  return matchControl?.kick(roomId, clientId) ?? 'not_found';
}
export function adminEndMatch(roomId: string): 'ok' | 'not_found' {
  return matchControl?.end(roomId) ?? 'not_found';
}
export function adminUpdateMatch(roomId: string, patch: AdminMatchUpdate): AdminMatchUpdateResult {
  return matchControl?.update(roomId, patch) ?? { ok: false, error: 'not_found' };
}

export function attachLinedWs(wss: WebSocketServer) {
  const controlHits = new RateLimiter(30, 10_000);
  const clients = new Map<ClientId, ClientRecord>();
  const sendPayload = (socket: WebSocket, data: string | Uint8Array) => {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > 256 * 1024) { socket.terminate(); return; }
    socket.send(data);
  };
  const rooms = new Map<RoomId, Room>();

  // A guard-detected kick has to drop the slot, not just the socket: the 20s
  // resume grace would otherwise hand a cheating client its match straight back.
  // Assigned below, once leaveRoom exists (flagCheat is defined first).
  let dropForCheat: ((record: ClientRecord, reason: string) => void) | null = null;

  // Report a tripped guard to the anti-cheat feed (admin console → Anti-cheat).
  // Every guard site still drops the offending input exactly as before; this
  // records who tripped which signal, and in which room/map, for review, then
  // asks the enforcement policy whether the account has earned a kick or a ban.
  const flagCheat = (record: ClientRecord, kind: DetectionKind, detail: string): void => {
    const room = record.roomId ? rooms.get(record.roomId) : undefined;
    recordDetection({
      kind,
      accountId: record.playerId || null,
      name: record.name,
      roomId: record.roomId,
      roomName: room?.name ?? null,
      mapId: room?.mapId ?? null,
      mode: room?.mode ?? null,
      detail,
    });
    const verdict = enforceAccount(record.playerId, record.name);
    if (verdict.action !== 'none' && record.playerId) {
      // A confirmed action opens a review case: the offender's dossier (truth
      // 'cheat') plus a control from a peer in the same match who tripped
      // nothing (truth 'clean'), so reviewers' accuracy is gradeable.
      const peers: { accountId: string; name: string }[] = [];
      for (const memberId of room?.members ?? []) {
        const peer = clients.get(memberId);
        if (peer && peer.playerId && peer.playerId !== record.playerId) {
          peers.push({ accountId: peer.playerId, name: peer.name });
        }
      }
      // Footage for the case: the room's own recording, exported once per case
      // riding that account's eyes. Built before the kick/ban drops them.
      const replayFor = (accountIdIn: string): Uint8Array | null => {
        if (!room) return null;
        for (const memberId of room.members) {
          const member = clients.get(memberId);
          if (member && member.playerId === accountIdIn) {
            return room.replay?.exportFor(member.id, room.mapId) ?? null;
          }
        }
        return null;
      };
      queueVerdictCase({
        accountId: record.playerId,
        name: record.name,
        roomName: room?.name ?? '',
        mapId: room?.mapId ?? '',
        mode: room?.mode ?? '',
        peers,
        replayFor,
      });
    }
    if (verdict.action === 'ban') {
      // setBanned already revoked the account's sessions; drop every live socket
      // it still holds (the client shows its banned overlay and stops).
      kickAccount(record.playerId, verdict.clientReason);
      return;
    }
    if (verdict.action === 'kick') dropForCheat?.(record, verdict.clientReason);
  };
  const listers = new Set<ClientId>();
  kickAccountSockets = (playerId, reason) => {
    for (const c of clients.values()) {
      if (c.playerId !== playerId) continue;
      try {
        sendRaw(c.socket, { type: 'banned', reason });
      } catch {
        // The socket may already be closing; close() below is still idempotent.
      }
      try {
        c.socket.close(4003, 'banned');
      } catch {
        // ignore
      }
    }
  };
  // Ranked Duel matchmaking queue: account-only sockets waiting for a 1v1. The
  // pairing tick (below) matches the two closest-rated waiters, widening the
  // acceptable rating gap the longer someone waits. Keyed by connection id.
  const rankedQueue = new Map<ClientId, { rating: number; joinedAt: number }>();
  // Anti match-fixing (office-friendly): matches are NEVER blocked by IP or
  // rematch limits — colleagues on one office IP must be able to duel freely.
  // Instead, beating the SAME opponent repeatedly within a rolling window earns
  // DIMINISHING Elo, so self-farming / win-trading is pointless while a normal
  // game (even a rematch or two) still moves full rating. We track each account
  // PAIR's recent match times (sorted, sorted-id key) and derive a rating weight.
  const recentRankedPairs = new Map<string, number[]>();
  const RANKED_REPEAT_WINDOW_MS = 60 * 60_000; // 1h rolling window for "repeat opponent"
  const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  // Rating weight from how many times this pair already played in the window:
  // 0→1.0 (full), 1→0.5, 2→0.25, … (2^-n). Farming decays to ~nothing fast.
  const repeatWeight = (priorMatches: number): number => 2 ** -Math.max(0, priorMatches);
  // Is this account already in a live ranked match (on any of its connections)?
  // Stops queueing a second tab while playing ranked.
  const accountInRankedMatch = (playerId: string): boolean => {
    for (const c of clients.values()) {
      if (c.playerId !== playerId || !c.roomId) continue;
      const r = rooms.get(c.roomId);
      if (r?.isRanked && r.state === 'active' && r.members.has(c.id)) return true;
    }
    return false;
  };

  // ── Global lobby presence + chat ──────────────────────────────────────
  // One global room. Recent chat is kept in memory only (cleared on restart)
  // and replayed to a client when it opens the menu. `listers` (clients that
  // sent `list`, i.e. are sitting in the menu) is both the chat audience and
  // the set allowed to send — in-match sockets aren't listers.
  const chatHistory: ChatBroadcast[] = [];
  let chatSeq = 0;
  let presenceTimer: ReturnType<typeof setTimeout> | null = null;

  // Strip control chars, zero-width, and BiDi-override characters, collapse
  // whitespace, and length-cap. Returns null for empty/non-string. React escapes
  // on render, so this is defense-in-depth (anti spoofing / layout abuse), not
  // the sole XSS guard.
  const sanitizeChat = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const cleaned = raw
      // eslint-disable-next-line no-control-regex -- intentionally stripping control chars
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned ? cleaned.slice(0, CHAT_MAX_LEN) : null;
  };

  // Online presence for the menu: registered players are deduped by account
  // (multi-tab → one entry) and listed by name; guests are only counted, never
  // named (anonymous → indistinguishable, and a name list would be a slur vector).
  const buildPresence = (): PresenceBroadcast => {
    const byAccount = new Map<string, PresencePlayer>();
    let guests = 0;
    for (const c of clients.values()) {
      if (c.disconnectedAt > 0) continue; // dropped, awaiting resume — not live
      if (c.playerId) {
        const seen = byAccount.get(c.playerId);
        if (seen) seen.inMatch = seen.inMatch || c.roomId != null;
        else
          byAccount.set(c.playerId, {
            name: c.name,
            admin: c.admin,
            verified: c.verified,
            inMatch: c.roomId != null,
          });
      } else {
        guests += 1;
      }
    }
    const players = [...byAccount.values()].sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
    return { type: 'presence', online: players.length + guests, guests, players };
  };

  const broadcastPresence = () => {
    if (listers.size === 0) return;
    const payload = JSON.stringify(buildPresence());
    for (const id of listers) {
      const c = clients.get(id);
      if (c && c.socket.readyState === c.socket.OPEN) sendPayload(c.socket, payload);
    }
  };

  // Coalesce bursts (e.g. a room emptying mid-sweep) into one presence push.
  const schedulePresence = () => {
    if (presenceTimer) return;
    presenceTimer = setTimeout(() => {
      presenceTimer = null;
      broadcastPresence();
      refreshParties();
    }, 200);
    presenceTimer.unref?.();
  };

  const sendRaw = (socket: WebSocket, msg: unknown) => {
    sendPayload(socket, JSON.stringify(msg));
  };
  const broadcastRoom = (room: Room, msg: unknown, exceptId?: ClientId) => {
    const data = JSON.stringify(msg);
    for (const id of room.members) {
      if (id === exceptId) continue;
      const c = clients.get(id);
      if (c && c.socket.readyState === c.socket.OPEN) sendPayload(c.socket, data);
    }
    // Spectators receive the same room broadcasts (meta/beam/kill/vote/chat/peer)
    // so the watched match looks identical to what players see. They never appear
    // in members, so they're excluded from snapshots, shots, teams, and votes.
    for (const id of room.spectators) {
      if (id === exceptId) continue;
      const c = clients.get(id);
      if (c && c.socket.readyState === c.socket.OPEN) sendPayload(c.socket, data);
    }
  };

  // ── Transport seam (UDP plan Phase 1 — docs/NETCODE-UDP-PLAN.md §4) ────
  // The two hot, loss-tolerant message types — `pos` up, `state` down — cross
  // this seam instead of touching the WebSocket directly. Both are idempotent
  // absolute state, so a lost frame needs no recovery: the next one fully
  // replaces it. Today the seam is backed by the same WS (TCP) and behavior is
  // unchanged; Phase 2 points these two functions at an unreliable datagram
  // channel (WebTransport) per client, while everything that must not be lost
  // or reordered (join/meta/kill/vote/chat…) stays on the WS.

  // Decode one unreliable client→server frame, whatever pipe it arrived on
  // (today: the 64Hz binary pos riding the WS as a binary frame).
  const decodeUnreliable = (raw: RawData): ClientMessage | null => {
    const data = Array.isArray(raw) ? Buffer.concat(raw as Buffer[]) : (raw as Buffer);
    const p = decodePos(toView(data));
    if (!p) return null; // unknown/garbage binary → ignore
    return { type: 'pos', x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, tick: p.tick, flags: p.flags };
  };

  // Fan one server→client state frame out to a single client. Backpressure: a
  // socket already holding a backlog gets this frame SKIPPED rather than queued
  // behind it (absolute state — the next frame fully replaces this one).
  // Diag counters live here so player and spectator sends are tallied alike;
  // they're initialized before the snapshot timer ever fires.
  const sendUnreliable = (c: ClientRecord, buf: Uint8Array): void => {
    if (c.socket.readyState !== c.socket.OPEN) return;
    if (NETCODE_DIAG) snapshotDiagBufferedMax = Math.max(snapshotDiagBufferedMax, c.socket.bufferedAmount);
    if (c.socket.bufferedAmount > MAX_SNAPSHOT_BUFFERED_BYTES) {
      if (NETCODE_DIAG) snapshotDiagSkipped += 1;
      return;
    }
    sendPayload(c.socket, buf);
  };

  // ── Room lifecycle ────────────────────────────────────────────────────
  const genRoomCode = (): RoomId => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no easily-confused chars
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LEN; i++) {
        code += alphabet[Math.floor(Math.random() * alphabet.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return genId(ROOM_CODE_LEN).toUpperCase();
  };

  const isKnownArena = (id: string | undefined): id is string =>
    typeof id === 'string' && Object.prototype.hasOwnProperty.call(ARENA_NET, id);

  const createRoom = (opts: {
    name: string;
    mode: GameMode;
    mapId: string;
    isPublic: boolean;
    capacity: number;
    hostId: ClientId | null;
    isRanked?: boolean;
  }): Room => {
    // Duel is locked to 2; ffa/tdm clamp the requested capacity to the mode max.
    const maxCap = modeCapacity(opts.mode);
    const capacity =
      opts.mode === 'duel' ? 2 : clampInt(opts.capacity, 2, maxCap, maxCap);
    const room: Room = {
      id: genRoomCode(),
      name: opts.name,
      mode: opts.mode,
      isRanked: opts.isRanked === true,
      // Enforce the mode's map pool server-side: a duel can't be created on a
      // huge FFA map and FFA can't be created on a tight 1v1 arena, regardless
      // of what the client requested.
      mapId:
        isKnownArena(opts.mapId) && mapPoolForMode(opts.mode).includes(opts.mapId)
          ? opts.mapId
          : mapPoolForMode(opts.mode)[0] ?? DEFAULT_ARENA_ID,
      isPublic: opts.isPublic,
      capacity,
      hostId: opts.hostId,
      members: new Set(),
      spectators: new Set(),
      state: 'active',
      vote: null,
      resumeAt: Date.now() + WARMUP_MS, // initial get-ready before the first frag
      matchStartAt: Date.now() + WARMUP_MS,
      firstBloodAwarded: false,
      emptySince: Date.now(),
      wasEverOccupied: false,
      createdAt: Date.now(),
      recentSpawns: [],
      matchLeft: [],
      traps: [],
      ctf: null,
    };
    rooms.set(room.id, room);
    if (room.mode === 'ctf') room.ctf = newCtfState(room);
    return room;
  };

  // ── Parties ───────────────────────────────────────────────────────────
  // A small persistent group of accounts. Members stay together across matches;
  // only the leader can invite, kick or start a private match for the group.
  // State is in memory (presence already lives here), not in the database.
  const PARTY_MAX = 8;
  const PARTY_INVITE_TTL_MS = 2 * 60_000;
  const PARTY_IDLE_MS = 10 * 60_000;
  type PartyMember = { accountId: string; name: string; joinedAt: number };
  type Party = {
    id: string;
    leaderId: string;
    members: Map<string, PartyMember>;
    createdAt: number;
    emptySince: number;
  };
  type PartyInvite = {
    id: string;
    partyId: string;
    fromId: string;
    fromName: string;
    toId: string;
    expiresAt: number;
  };
  const parties = new Map<string, Party>();
  const partyOf = new Map<string, string>();
  const partyInvites = new Map<string, PartyInvite>();

  const liveRecordsForAccount = (accountId: string): ClientRecord[] => {
    const out: ClientRecord[] = [];
    for (const c of clients.values()) {
      if (c.playerId === accountId && c.disconnectedAt === 0) out.push(c);
    }
    return out;
  };
  const sendToAccount = (accountId: string, msg: unknown, menuOnly = false): void => {
    for (const c of clients.values()) {
      if (c.playerId !== accountId || c.disconnectedAt > 0) continue;
      if (menuOnly && (c.roomId !== null || c.spectating !== null || !listers.has(c.id))) continue;
      if (c.socket.readyState === c.socket.OPEN) sendRaw(c.socket, msg);
    }
  };
  const partyStateFor = (party: Party) => ({
    id: party.id,
    leader: party.members.get(party.leaderId)?.name ?? '',
    members: [...party.members.values()].map((m) => {
      const recs = liveRecordsForAccount(m.accountId);
      return {
        name: m.name,
        leader: m.accountId === party.leaderId,
        online: recs.length > 0,
        inMatch: recs.some((c) => c.roomId !== null || c.spectating !== null),
        looks: looksFor(m.accountId),
      };
    }),
  });
  const sendPartyState = (party: Party): void => {
    const msg = { type: 'party-state', party: partyStateFor(party) };
    for (const accountId of party.members.keys()) sendToAccount(accountId, msg);
  };
  const sendPartyGone = (accountId: string): void => {
    sendToAccount(accountId, { type: 'party-state', party: null });
  };
  const invitesFor = (accountId: string): PartyInvite[] => {
    const now = Date.now();
    const out: PartyInvite[] = [];
    for (const [id, inv] of partyInvites) {
      if (inv.expiresAt <= now) {
        partyInvites.delete(id);
        continue;
      }
      if (inv.toId === accountId) out.push(inv);
    }
    return out;
  };
  const sendPartyInvites = (accountId: string): void => {
    const invites = invitesFor(accountId).map((inv) => ({
      id: inv.id,
      from: inv.fromName,
      size: parties.get(inv.partyId)?.members.size ?? 0,
    }));
    sendToAccount(accountId, { type: 'party-invites', invites });
  };
  const dropParty = (party: Party): void => {
    parties.delete(party.id);
    for (const accountId of party.members.keys()) {
      partyOf.delete(accountId);
      sendPartyGone(accountId);
    }
    for (const [id, inv] of partyInvites) {
      if (inv.partyId === party.id) partyInvites.delete(id);
    }
  };
  const removeFromParty = (party: Party, accountId: string): void => {
    if (!party.members.delete(accountId)) return;
    partyOf.delete(accountId);
    for (const [id, inv] of partyInvites) {
      if (inv.toId === accountId && inv.partyId === party.id) partyInvites.delete(id);
    }
    sendPartyInvites(accountId);
    sendPartyGone(accountId);
    if (party.members.size === 0) {
      dropParty(party);
      return;
    }
    if (party.leaderId === accountId) {
      const next = party.members.values().next().value as PartyMember | undefined;
      if (next) party.leaderId = next.accountId;
    }
    sendPartyState(party);
  };
  const createParty = (accountId: string, name: string): Party => {
    let id = genId(6).toUpperCase();
    while (parties.has(id)) id = genId(6).toUpperCase();
    const party: Party = {
      id,
      leaderId: accountId,
      members: new Map([[accountId, { accountId, name, joinedAt: Date.now() }]]),
      createdAt: Date.now(),
      emptySince: 0,
    };
    parties.set(id, party);
    partyOf.set(accountId, id);
    return party;
  };
  const refreshParties = (): void => {
    const now = Date.now();
    for (const party of [...parties.values()]) {
      let online = false;
      for (const accountId of party.members.keys()) {
        if (liveRecordsForAccount(accountId).length > 0) {
          online = true;
          break;
        }
      }
      if (!online) {
        if (party.emptySince === 0) party.emptySince = now;
        if (now - party.emptySince > PARTY_IDLE_MS) {
          dropParty(party);
          continue;
        }
      } else if (party.emptySince !== 0) {
        party.emptySince = 0;
      }
      sendPartyState(party);
    }
    const expiredTo = new Set<string>();
    for (const [id, inv] of partyInvites) {
      if (inv.expiresAt <= now) {
        partyInvites.delete(id);
        expiredTo.add(inv.toId);
      }
    }
    for (const accountId of expiredTo) sendPartyInvites(accountId);
  };

  // The main server asks this machine to run a placed match. The room is
  // created before any player arrives, so the lobby list shows it at once and
  // the browser's join is a plain `join` on this node's socket.
  createRequestedRoom = (request) => {
    if (rooms.size >= 256) return null;
    const mode = parseMode(request.mode);
    const requested =
      typeof request.name === 'string' && request.name.trim()
        ? request.name.trim().slice(0, 48)
        : 'Match';
    const room = createRoom({
      name: requested,
      mode,
      mapId: typeof request.mapId === 'string' ? request.mapId : DEFAULT_ARENA_ID,
      isPublic: request.isPublic !== false,
      capacity: clampInt(request.capacity, 2, DEFAULT_CAPACITY, DEFAULT_CAPACITY),
      hostId: null,
    });
    return { roomId: room.id, mapId: room.mapId, mode: room.mode };
  };

  // Pick a game server and ask it to create a match here. `done(null)` when no
  // game server is live or none answers in time (the caller then creates the
  // room locally, exactly as a single-server node does).
  const placeRoom = (
    request: RoomRequest,
    done: (
      placed: { roomId: string; mapId: string; mode: GameMode; nodeUrl: string } | null,
    ) => void,
  ): void => {
    const node = pickGameNode(liveGameNodes());
    if (!node) {
      done(null);
      return;
    }
    void requestRoomOn(node, request)
      .then((reply) => {
        done(reply ? { ...reply, mode: parseMode(reply.mode), nodeUrl: node.url } : null);
      })
      .catch(() => done(null));
  };

  // Give a guest a random per-room display handle (e.g. SKSK199239). Held and
  // disconnected members still count, so a reconnect can't collide; account
  // names are included too, so a guest never shadows a logged-in player.
  const assignGuestHandle = (room: Room, record: ClientRecord) => {
    const used = new Set<string>();
    for (const memberId of room.members) {
      if (memberId === record.id) continue;
      const c = clients.get(memberId);
      if (c) used.add(c.name);
    }
    record.name = uniqueHandle(used);
  };

  // ── Teams (TDM / CTF) ─────────────────────────────────────────────────
  // Assign the joining player to the smaller team (ties → team 0) so sides
  // stay balanced. Returns null outside the team modes.
  const assignTeam = (room: Room): number | null => {
    if (room.mode !== 'tdm' && room.mode !== 'ctf') return null;
    const counts = new Array<number>(TEAM_COUNT).fill(0);
    for (const id of room.members) {
      const c = clients.get(id);
      if (c && c.team != null) counts[c.team] += 1;
    }
    let team = 0;
    for (let i = 1; i < TEAM_COUNT; i++) if (counts[i] < counts[team]) team = i;
    return team;
  };

  const teamFrags = (room: Room, team: number): number => {
    let total = 0;
    for (const id of room.members) {
      const c = clients.get(id);
      if (c && c.team === team) total += c.frags;
    }
    return total;
  };

  // Anti-aimbot heuristic: feed each resolved shot (hit/miss + headshot) into a
  // rolling, decayed window and flag a shooter whose accuracy is statistically
  // impossible for a human in one-shot lined. Thresholds are deliberately
  // extreme (no real player sustains >95% hit-rate or >90% headshots) so legit
  // aces are never flagged; a flagged shooter has frags throttled (see below).
  const recordAim = (s: ClientRecord, hit: boolean, headshot: boolean) => {
    s.aimShots += 1;
    if (hit) s.aimHits += 1;
    if (hit && headshot) s.aimHeadshots += 1;
    if (s.aimShots >= 40) {
      const hr = s.aimHits / s.aimShots;
      const hsr = s.aimHits >= 12 ? s.aimHeadshots / s.aimHits : 0;
      const outlier = hr > 0.95 || hsr > 0.9;
      if (outlier && !s.aimFlagged) {
        console.warn(
          `[lined] aim outlier ${s.id} (${s.name}): hitRate=${hr.toFixed(2)} hsRate=${hsr.toFixed(2)} — throttling frags`,
        );
      }
      s.aimFlagged = outlier;
      // Halve the window so it stays recent-weighted (and a reformed player un-flags).
      s.aimShots = Math.floor(s.aimShots / 2);
      s.aimHits = Math.floor(s.aimHits / 2);
      s.aimHeadshots = Math.floor(s.aimHeadshots / 2);
    }
  };

  // The frag target the HUD shows: ranked / casual duel are both first-to-N 1v1
  // races; tdm is the team total; ffa is the per-match limit.
  const fragLimitFor = (room: Room): number =>
    room.isRanked
      ? RANKED_DUEL_FRAG_LIMIT
      : room.mode === 'duel'
        ? DUEL_FRAG_LIMIT
        : room.mode === 'tdm'
          ? TDM_FRAG_LIMIT
          : MATCH_FRAG_LIMIT;


  // ── CTF / LMS / Gun Game ───────────────────────────────────────────────
  // The server owns the rules; the client only renders what it is told. Flags
  // are simple points (one per team) and pickups/captures/returns are checked
  // on the snapshot tick from authoritative positions.
  const ctfBase = (mapId: string, team: number): Vec => {
    const spawns = arenaNet(mapId).spawns;
    let best = spawns[0];
    for (const sp of spawns) {
      if (team === 0 ? sp.x < best.x : sp.x > best.x) best = sp;
    }
    return { x: best.x, y: best.y, z: best.z };
  };

  const newCtfState = (room: Room): CtfState => ({
    flags: [0, 1].map((team) => {
      const b = ctfBase(room.mapId, team);
      return { team, state: 'base' as const, carrierId: null, x: b.x, y: b.y, z: b.z };
    }),
    scores: [0, 0],
  });

  const resetCtfFlag = (room: Room, team: number) => {
    if (!room.ctf) return;
    const f = room.ctf.flags[team];
    const b = ctfBase(room.mapId, team);
    f.state = 'base';
    f.carrierId = null;
    f.x = b.x;
    f.y = b.y;
    f.z = b.z;
  };

  // A compact authoritative mode snapshot: CTF flags + captures, LMS alive
  // count, or the Gun Game ladder. Rides its own message (1 Hz + on change) so
  // the 64 Hz state frame stays numeric.
  const modeStateMsg = (room: Room) => {
    const base = { type: 'mode-state' as const, mode: room.mode };
    if (room.mode === 'ctf' && room.ctf) {
      return {
        ...base,
        ctf: {
          scores: room.ctf.scores,
          toWin: CTF_CAPTURES_TO_WIN,
          flags: room.ctf.flags.map((f) => {
            const carrier = f.carrierId ? clients.get(f.carrierId) : undefined;
            const carried = f.state === 'carried' && carrier;
            return {
              team: f.team,
              state: f.state,
              carrierId: f.carrierId,
              x: carried ? carrier.pos.x : f.x,
              y: carried ? carrier.pos.y : f.y,
              z: carried ? carrier.pos.z : f.z,
            };
          }),
        },
      };
    }
    if (room.mode === 'lms') {
      const alive = [...room.members]
        .map((id) => clients.get(id))
        .filter((c): c is ClientRecord => !!c && c.disconnectedAt === 0 && c.alive)
        .map((c) => c.id);
      return { ...base, lms: { alive: alive.length, aliveIds: alive } };
    }
    if (room.mode === 'gungame') {
      const tiers: Record<string, number> = {};
      for (const id of room.members) {
        const c = clients.get(id);
        if (c && c.disconnectedAt === 0) tiers[c.id] = c.ggTier;
      }
      return { ...base, gungame: { tiers, toWin: GUN_GAME_TIERS } };
    }
    return base;
  };
  const broadcastModeState = (room: Room) => broadcastRoom(room, modeStateMsg(room));

  // True when this player should win the LMS round: the last one still alive.
  const endLmsIfOver = (room: Room, fallbackId: ClientId | null) => {
    if (room.mode !== 'lms' || room.state !== 'active') return;
    const alive = [...room.members]
      .map((id) => clients.get(id))
      .filter((c): c is ClientRecord => !!c && c.disconnectedAt === 0 && c.alive);
    if (alive.length <= 1) startVote(room, alive[0]?.id ?? fallbackId);
  };

  // Flag logic, run once per snapshot tick on live CTF matches. Returns true if
  // the match ended (a capture reached the target).
  const updateCtf = (room: Room, now: number): boolean => {
    const ctf = room.ctf;
    if (!ctf || room.state !== 'active' || now < room.resumeAt) return false;
    let changed = false;
    for (const flag of ctf.flags) {
      const enemy = flag.team === 0 ? 1 : 0;
      // Return your own dropped flag by touching it.
      if (flag.state === 'dropped') {
        for (const id of room.members) {
          const c = clients.get(id);
          if (!c || c.disconnectedAt > 0 || c.respawnAt > now || c.team !== flag.team) continue;
          if (Math.hypot(c.pos.x - flag.x, c.pos.z - flag.z) > CTF_FLAG_RADIUS) continue;
          if (Math.abs(c.pos.y - flag.y) > 3) continue;
          resetCtfFlag(room, flag.team);
          changed = true;
          break;
        }
      }
      // Pick up an enemy flag that is at base or on the ground.
      if (flag.state !== 'carried') {
        for (const id of room.members) {
          const c = clients.get(id);
          if (!c || c.disconnectedAt > 0 || c.respawnAt > now || c.team !== enemy) continue;
          if (Math.hypot(c.pos.x - flag.x, c.pos.z - flag.z) > CTF_FLAG_RADIUS) continue;
          if (Math.abs(c.pos.y - flag.y) > 3) continue;
          flag.state = 'carried';
          flag.carrierId = c.id;
          flag.x = c.pos.x;
          flag.y = c.pos.y;
          flag.z = c.pos.z;
          changed = true;
          break;
        }
      }
      if (flag.state !== 'carried' || !flag.carrierId) continue;
      const carrier = clients.get(flag.carrierId);
      if (!carrier || carrier.disconnectedAt > 0 || carrier.respawnAt > now) {
        // Carrier gone: leave the flag where it last was.
        flag.state = 'dropped';
        flag.carrierId = null;
        changed = true;
        continue;
      }
      flag.x = carrier.pos.x;
      flag.y = carrier.pos.y;
      flag.z = carrier.pos.z;
      if (carrier.team == null) continue;
      // Capture: the enemy carrier reaches their OWN base while their own flag
      // is home (classic CTF rule — no capture with your flag away).
      const home = ctfBase(room.mapId, carrier.team);
      const own = ctf.flags[carrier.team];
      if (own.state === 'carried') continue;
      if (Math.hypot(carrier.pos.x - home.x, carrier.pos.z - home.z) > CTF_FLAG_RADIUS) continue;
      if (Math.abs(carrier.pos.y - home.y) > 3.5) continue;
      ctf.scores[carrier.team] += 1;
      resetCtfFlag(room, flag.team);
      changed = true;
      broadcastRoom(room, {
        type: 'ctf-capture',
        team: carrier.team,
        by: carrier.id,
        byName: carrier.name,
        scores: ctf.scores,
        toWin: CTF_CAPTURES_TO_WIN,
      });
      if (ctf.scores[carrier.team] >= CTF_CAPTURES_TO_WIN) {
        broadcastModeState(room);
        startVote(room, null, carrier.team);
        return true;
      }
    }
    if (changed) broadcastModeState(room);
    return false;
  };

  // ── Server-authoritative progression ─────────────────────────────────────
  // Every online match is recorded HERE from server-known counters (frags,
  // deaths, accepted shots, frag hits, headshots, streaks) — the client reports
  // nothing. Accounts are persisted; guests get the same computation as a
  // preview (saved: false). Each player is sent `{ type: 'progression', … }`.
  // A life starts with a whole shield, a lowered guard and a medkit in hand.
  // Called on every respawn (kill, void recovery, new match).
  const resetGuard = (c: ClientRecord) => {
    c.guardOn = false;
    c.guardSince = 0;
    c.guardReadyAt = 0;
    c.shieldHits = SHIELD_BREAK_HITS;
    c.healReadyAt = 0;
  };

  const resetMatchStats = (c: ClientRecord, now: number) => {
    // A new match starts with loaded magazines.
    c.mags.clear();
    c.lastShotMs.clear(); // per-weapon cooldown clocks start fresh on respawn
    c.reloadUntilMs = 0;
    resetGuard(c);
    c.mShots = 0;
    c.mHits = 0;
    c.mKills = 0;
    c.mKillWeight = 0;
    c.mVictims.clear();
    c.mHeadshots = 0;
    c.mStreak = 0;
    c.mBestStreak = 0;
    c.mStartedAt = now;
    c.mSettled = false;
    // A push held for a resume belongs to the match that just ended — never
    // deliver it into the next one.
    c.undeliveredProgression = null;
  };

  // Did this player take part enough for a match to count (total_games, the
  // "games" challenge, any XP)? ≥ MIN_RECORD_PRESENCE_MS present, or at least
  // one frag/death. Applies to every settle path (end, forfeit, leave).
  const recordable = (c: ClientRecord, now: number): boolean =>
    now - c.mStartedAt >= MIN_RECORD_PRESENCE_MS || c.frags > 0 || c.deaths > 0;

  // Record one player's match (full at match end, or `partial` when they leave
  // an active match) and push the reward payload. Idempotent per match.
  // Returns true if a match was recorded.
  const settleClient = (c: ClientRecord, room: Room, won: boolean, partial: boolean, now: number): boolean => {
    if (c.mSettled) return false;
    c.mSettled = true;
    if (!recordable(c, now)) return false; // a bounce, not a match
    const mode = room.isRanked ? 'ranked' : room.mode;
    const accuracy = c.mShots > 0 ? (c.mHits / c.mShots) * 100 : 0;
    let reply: ReturnType<typeof recordMatch>;
    try {
      reply = recordMatch({
        playerId: c.playerId,
        userName: c.name,
        // Progression counts only frags on OTHER accounts (not guests, not a
        // second tab of your own) — see handleShoot.
        kills: c.mKills,
        deaths: c.deaths,
        wins: won ? 1 : 0,
        bestStreak: c.mBestStreak,
        headshots: c.mHeadshots,
        shotsFired: c.mShots,
        shotsHit: c.mHits,
        accuracy,
        offline: false,
        now,
        // Base XP is always pro rata by time present (full at PRESENCE_FULL_MS).
        presence: Math.max(0, Math.min(1, (now - c.mStartedAt) / PRESENCE_FULL_MS)),
        killWeight: c.mKills > 0 ? c.mKillWeight / c.mKills : 1,
      });
    } catch (err) {
      console.error('[lined] recordMatch failed', err);
      return false;
    }
    logEvent({
      event: 'match',
      actorId: c.playerId,
      actorName: c.name,
      detail: {
        kills: c.mKills,
        deaths: c.deaths,
        won,
        headshots: c.mHeadshots,
        accuracy: Math.round(accuracy),
        offline: false,
        xp: reply.xpGained,
        credits: c.playerId ? reply.creditsGained : 0, // match + challenges + road, as paid (guests: a preview only)
        durationMs: Math.max(0, now - c.mStartedAt), // this player's time in the match
        ...(partial ? {} : { matchMs: Math.max(0, now - room.matchStartAt) }), // the match itself, start → end
        mode,
        // Which match this row belongs to. Every player settled from the same
        // room + live start shares it, so the console can open one match and
        // show its whole scoreboard instead of lone per-player rows.
        matchId: `${room.id}@${room.matchStartAt}`,
        team: c.team,
        src: 'ws',
        partial,
      },
      now,
    });
    // Strange items: each counted frag ticks the equipped Strange finish / beam /
    // finisher instances (batched here, not per kill — keeps the WS loop cheap).
    // Counted with the same repeat-victim decay as XP, so two accounts can't farm
    // Strange ranks off each other.
    const strangeKills = Math.round(c.mKillWeight);
    if (strangeKills > 0 && c.strangeUids.length > 0 && c.playerId) {
      try {
        addStrangeKills(c.playerId, c.strangeUids, strangeKills);
      } catch (err) {
        console.error('[lined] addStrangeKills failed', err);
      }
    }
    // Keep the killcam card's level in step with the account's real level.
    if (reply.saved && c.card) c.card.level = reply.progression.level;
    const msg = { type: 'progression' as const, mode, partial, ...reply };
    if (c.socket.readyState === c.socket.OPEN) {
      sendPayload(c.socket, JSON.stringify(msg));
      c.undeliveredProgression = null;
    } else {
      c.undeliveredProgression = msg; // dropped mid-grace: deliver on resume
    }
    return true;
  };

  // Match over: record every member. `winnerId` (FFA/duel/ranked) or
  // `winnerTeam` (TDM) decides `won`; `forfeit` = the opponent left.
  const settleRoom = (
    room: Room,
    winnerId: ClientId | null,
    winnerTeam: number | null,
    forfeit: boolean,
  ) => {
    const now = Date.now();
    const minForfeitFrags = Math.ceil(fragLimitFor(room) * FORFEIT_WIN_MIN_FRAC);
    // Everyone who took part: recordable members + those who left with a
    // recorded partial. A win (and with it the first-win bonus) only counts if
    // at least one of them is a genuine opponent — a different identity (not
    // your account, not your network) — so you can't win against yourself.
    const participants: { id: ClientId; playerId: string; netId: string }[] = [...room.matchLeft];
    for (const id of room.members) {
      const c = clients.get(id);
      if (c && recordable(c, now)) participants.push({ id: c.id, playerId: c.playerId, netId: c.netId });
    }
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c) continue;
      const contested = participants.some((p) => p.id !== c.id && !sameIdentity(p, c));
      let won =
        contested &&
        (winnerTeam != null
          ? c.team === winnerTeam && now - c.mStartedAt >= TDM_WIN_MIN_PRESENCE_MS
          : c.id === winnerId);
      if (won && forfeit && c.frags < minForfeitFrags) won = false; // no contest
      settleClient(c, room, won, false, now);
    }
  };

  // An account already holding a slot in `room` on another connection.
  const sameAccountMember = (room: Room, record: ClientRecord): ClientRecord | null => {
    if (!record.playerId) return null;
    for (const id of room.members) {
      const c = clients.get(id);
      if (c && c !== record && c.playerId === record.playerId) return c;
    }
    return null;
  };

  // Pick a spawn for `forClient`. Two independent concerns:
  //  • SAFETY (soft, tunable): distance to nearest live threat, docked for sitting
  //    in a threat's aim cone or reusing a just-used (campable) spot. Drives
  //    "spawn away from danger" and keeps variety (random among the near-safest).
  //  • SEPARATION (hard): never land within SPAWN_SEPARATION of ANY other player's
  //    committed position — even a killcam-hidden one (excluded from threats since
  //    it can't shoot, but it's about to reappear at that exact spot). This is what
  //    stops players materializing on top of each other; kept as a near-hard
  //    exclusion so the safety/variety scoring can't override it.
  // `avoid` is an extra point to stay away from (the killer's pos on a frag).
  const pickSpawn = (room: Room, forClient: ClientRecord | null, avoid: Vec | null): Vec => {
    const spawns = arenaNet(room.mapId).spawns;
    if (spawns.length === 0) return { x: 0, y: 0.05, z: 0 };
    const now = Date.now();
    type Threat = { x: number; z: number; fx: number; fz: number; aimed: boolean };
    const threats: Threat[] = []; // live enemies (danger/aim-cone) — excludes hidden + teammates
    const occupants: { x: number; z: number }[] = []; // ANY present player (overlap avoidance)
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c) continue;
      if (forClient && c.id === forClient.id) continue;
      if (c.disconnectedAt > 0) continue; // gone (awaiting resume) → not present, gets its own pick
      // Present body → never spawn on top of it, regardless of whether it's a threat.
      occupants.push({ x: c.pos.x, z: c.pos.z });
      if (c.respawnAt > now) continue; // dead/hidden → occupies space but isn't a threat
      if (room.mode === 'tdm' && forClient && c.team != null && c.team === forClient.team) continue;
      // Forward dir from yaw matches the client: forward = (-sin yaw, -cos yaw).
      threats.push({ x: c.pos.x, z: c.pos.z, fx: -Math.sin(c.yaw), fz: -Math.cos(c.yaw), aimed: true });
    }
    if (avoid) threats.push({ x: avoid.x, z: avoid.z, fx: 0, fz: 0, aimed: false });
    // Forget stale spawn history so it only steers us off CURRENTLY-hot spots.
    room.recentSpawns = room.recentSpawns.filter((r) => now - r.t < SPAWN_RECENT_MS);
    const scored = spawns.map((s) => {
      let nearest = Infinity;
      let viewPenalty = 0;
      for (const t of threats) {
        const dx = s.x - t.x;
        const dz = s.z - t.z;
        const dist = Math.hypot(dx, dz);
        if (dist < nearest) nearest = dist;
        // In a threat's crosshair line? (only meaningful for aimed threats, in range)
        if (t.aimed && dist > 0.01 && dist < SPAWN_VIEW_RANGE) {
          const dot = (t.fx * dx + t.fz * dz) / dist; // 1 = dead ahead of them
          if (dot > SPAWN_VIEW_DOT) {
            const centre = (dot - SPAWN_VIEW_DOT) / (1 - SPAWN_VIEW_DOT); // 0..1 centredness
            const close = 1 - 0.5 * (dist / SPAWN_VIEW_RANGE); // 1.0 → 0.5 (hitscan: range barely matters)
            viewPenalty = Math.max(viewPenalty, SPAWN_VIEW_PENALTY * centre * close);
          }
        }
      }
      let recentPenalty = 0;
      for (const r of room.recentSpawns) {
        if (Math.hypot(s.x - r.x, s.z - r.z) < SPAWN_RECENT_RADIUS) {
          recentPenalty = Math.max(recentPenalty, SPAWN_RECENT_PENALTY * (1 - (now - r.t) / SPAWN_RECENT_MS));
        }
      }
      // Hard overlap guard: is another present body too close to this spot?
      let occupied = false;
      for (const o of occupants) {
        if (Math.hypot(s.x - o.x, s.z - o.z) < SPAWN_SEPARATION) { occupied = true; break; }
      }
      const base = Number.isFinite(nearest) ? nearest : SPAWN_VIEW_RANGE * 2; // no threats → all equal
      return { s, safety: base - viewPenalty - recentPenalty, occupied };
    });
    // Prefer spawns that aren't already occupied; only fall back to occupied ones
    // if EVERY spawn is crowded (tiny map / more players than spread allows).
    const free = scored.filter((c) => !c.occupied);
    const pool = free.length > 0 ? free : scored;
    pool.sort((a, b) => b.safety - a.safety);
    // Keep variety among the near-safest so spawns aren't a predictable pattern
    // (a fixed rotation is itself campable) — random within a band of the best.
    const best = pool[0].safety;
    const band = Math.max(4, Math.abs(best) * 0.15);
    const eligible = pool.filter((c) => c.safety >= best - band);
    const chosen = eligible[Math.floor(Math.random() * eligible.length)].s;
    room.recentSpawns.push({ x: chosen.x, z: chosen.z, t: now });
    // Small jitter so simultaneous respawns don't perfectly overlap.
    return { x: chosen.x + (Math.random() - 0.5), y: chosen.y, z: chosen.z + (Math.random() - 0.5) };
  };

  const joinRoom = (record: ClientRecord, room: Room) => {
    leaveRoom(record); // ensure single-room invariant
    listers.delete(record.id);
    record.roomId = room.id;
    record.team = assignTeam(room); // null outside TDM
    room.members.add(record.id);
    // Guests get a random per-room handle; logged-in players keep their account
    // username (set on connect). Assigned before the joined/peer-joined
    // broadcasts below so everyone sees the final name immediately.
    if (!record.playerId) assignGuestHandle(room, record);
    room.emptySince = 0;
    room.wasEverOccupied = true;
    if (room.tourney && room.members.size === 2 && !room.tourney.startedAt) room.tourney.startedAt = Date.now();
    if (!room.hostId) room.hostId = record.id;
    // A match begins the moment a room fills from 1→2: give BOTH players a
    // get-ready warmup (the existing resumeAt shot-freeze) so neither can be
    // fragged on the join frame. Guard on a FRESH match (nobody has scored yet)
    // so a leave→rejoin (2→1→2) can't re-freeze a live game; later joiners drop
    // into the live match (covered by spawn invuln) without freezing it.
    const anyScore = [...room.members].some((id) => {
      const c = clients.get(id);
      return c != null && (c.frags > 0 || c.deaths > 0);
    });
    if (room.state === 'active' && room.members.size === 2 && !anyScore) {
      room.resumeAt = Date.now() + WARMUP_MS;
      room.matchStartAt = room.resumeAt;
    }
    // Spawn into the room's current map.
    const spawn = pickSpawn(room, record, null);
    record.pos = { ...spawn };
    record.yaw = 0;
    record.pitch = 0;
    record.frags = 0;
    record.deaths = 0;
    record.hp = PLAYER_MAX_HP;
    record.alive = true;
    record.ggTier = 0;
    resetMatchStats(record, Date.now());
    record.invulnUntilMs = Date.now() + SPAWN_INVULN_MS;
    record.history.length = 0;
    resetPosTimeline(record);
    sendRaw(record.socket, {
      type: 'joined',
      roomId: room.id,
      mode: room.mode,
      ranked: room.isRanked,
      team: record.team,
      mapId: room.mapId,
      spawn,
      state: room.state,
      fragLimit: fragLimitFor(room),
      resumeAt: room.resumeAt, // warmup/breather end (server clock)
    });
    // Late joiner during an end-of-match vote: replay the ballot so they get
    // the overlay + pointer release instead of running around firing dead shots.
    if (room.state === 'voting' && room.vote) {
      sendRaw(record.socket, {
        type: 'vote-start',
        options: room.vote.options,
        endsAt: room.vote.endsAt,
        durationMs: MAP_VOTE_DURATION_SEC * 1000,
      });
    }
    broadcastRoom(room, { type: 'peer-joined', clientId: record.id, name: record.name }, record.id);
    broadcastRoomList();
    // Ship the full room profile so the joiner sees everyone's name/cosmetics/
    // team immediately and peers get the joiner's. The joiner's own cosmetics
    // arrive moments later (after the welcome handshake) and re-broadcast via
    // bumpMeta — see the cosmetic setters.
    broadcastMeta(room);
    sendRaw(record.socket, modeStateMsg(room));
  };

  // Reclaim a dropped player's slot: migrate the OLD record's match state onto
  // the new connection `record`, swap the room bookkeeping over, and resume the
  // client right where it was (score intact). Returns false if not resumable.
  const resumeMatch = (record: ClientRecord, old: ClientRecord): boolean => {
    const room = old.roomId ? rooms.get(old.roomId) : null;
    if (!room || !room.members.has(old.id) || record.playerId !== old.playerId) return false;
    leaveRoom(record); // the fresh conn isn't in a room, but keep the invariant
    listers.delete(record.id);
    record.roomId = room.id;
    record.team = old.team;
    record.alive = old.alive;
    record.ggTier = old.ggTier;
    record.name = old.name; // keep the held slot's name (account username / guest handle)
    record.pos = { ...old.pos };
    record.yaw = old.yaw;
    record.pitch = old.pitch;
    record.frags = old.frags;
    record.deaths = old.deaths;
    record.mShots = old.mShots;
    record.mHits = old.mHits;
    record.mKills = old.mKills;
    record.mKillWeight = old.mKillWeight;
    record.mVictims = old.mVictims;
    record.mHeadshots = old.mHeadshots;
    record.mStreak = old.mStreak;
    record.mBestStreak = old.mBestStreak;
    record.mStartedAt = old.mStartedAt;
    record.mSettled = old.mSettled;
    record.hat = old.hat;
    record.unusual = old.unusual;
    record.emote = old.emote;
    record.nameColor = old.nameColor;
    record.spawnEffect = old.spawnEffect;
    record.killEffect = old.killEffect;
    record.title = old.title;
    record.railColor = old.railColor;
    record.railgunFinish = old.railgunFinish;
    record.weapon = old.weapon;
    record.crosshair = old.crosshair;
    record.looks = old.looks;
    record.strangeUids = old.strangeUids;
    record.lastTauntMs = old.lastTauntMs;
    record.card = old.card;
    record.invulnUntilMs = Date.now() + SPAWN_INVULN_MS; // brief grace on return
    record.history.length = 0;
    resetPosTimeline(record);
    // Hand the old slot's room bookkeeping to the new id.
    room.members.delete(old.id);
    room.members.add(record.id);
    if (room.hostId === old.id) room.hostId = record.id;
    if (room.vote?.votes.has(old.id)) {
      room.vote.votes.set(record.id, room.vote.votes.get(old.id)!);
      room.vote.votes.delete(old.id);
    }
    clients.delete(old.id);
    sendRaw(record.socket, {
      type: 'joined',
      roomId: room.id,
      mode: room.mode,
      ranked: room.isRanked,
      team: record.team,
      mapId: room.mapId,
      spawn: record.pos,
      state: room.state,
      fragLimit: fragLimitFor(room),
      resumeAt: room.resumeAt,
    });
    if (room.state === 'voting' && room.vote) {
      sendRaw(record.socket, {
        type: 'vote-start',
        options: room.vote.options,
        endsAt: room.vote.endsAt,
        durationMs: MAP_VOTE_DURATION_SEC * 1000,
      });
    }
    // The reclaimed slot has a new client id; drop the old voice peer explicitly
    // (a game socket resume keeps the pcs, but their signalling id is gone).
    broadcastRoom(room, { type: 'voice-peer', clientId: old.id, name: old.name, on: false });
    broadcastRoom(room, { type: 'peer-joined', clientId: record.id, name: record.name }, record.id);
    broadcastRoomList();
    broadcastMeta(room); // reclaimed slot: refresh the room profile for everyone
    // The match ended while they were dropped: deliver the rewards they missed.
    if (old.undeliveredProgression) sendRaw(record.socket, old.undeliveredProgression);
    return true;
  };

  // One account, one slot per room. If this account already holds a slot in
  // `room`: a dropped one (a reconnect that lost its resume token — same
  // account, so the same player) is reclaimed via resumeMatch; a live one (a
  // second tab) is refused with join-failed 'duplicate'. Returns true when it
  // handled the join (the caller stops).
  const handleSameAccount = (record: ClientRecord, room: Room): boolean => {
    const dup = sameAccountMember(room, record);
    if (!dup) return false;
    if (dup.disconnectedAt > 0 && resumeMatch(record, dup)) return true;
    sendRaw(record.socket, { type: 'join-failed', reason: 'duplicate' });
    return true;
  };

  const leaveRoom = (record: ClientRecord) => {
    if (!record.roomId) return;
    const room = rooms.get(record.roomId);
    // Leaving a live match (leave button, AFK/stale kick, resume grace expiry,
    // joining elsewhere) records what they played so far as a loss.
    if (room && room.state === 'active' && room.members.has(record.id)) {
      if (settleClient(record, room, false, true, Date.now())) {
        room.matchLeft.push({ id: record.id, playerId: record.playerId, netId: record.netId });
      }
    }
    record.roomId = null;
    record.team = null;
    // Voice membership is per-room; re-announcing on the next join is required
    // for the new room's peers to learn about us.
    record.voiceOn = false;
    if (!room) return;
    room.members.delete(record.id);
    clearRoomTraps(room, record.id); // a leaver's mines would kill with nobody to credit
    broadcastRoom(room, { type: 'peer-left', clientId: record.id });
    broadcastMeta(room); // refresh the roster profile sans the departed player
    // Drop their ballot so a departed player can't skew the tally or trip the
    // "everyone voted" early-resolve. Re-check resolution after pruning.
    if (room.vote) {
      room.vote.votes.delete(record.id);
      if (room.state === 'voting' && room.members.size > 0) {
        if (room.vote.votes.size >= room.members.size) resolveVote(room);
        else broadcastRoom(room, { type: 'vote-update', counts: tallyVotes(room) });
      }
    }
    if (room.members.size === 0) {
      room.emptySince = Date.now();
      room.hostId = null;
      // No players left to watch → release any spectators back to the menu (the
      // room is now empty and will be reaped shortly).
      endSpectators(room);
    } else if (room.hostId === record.id) {
      room.hostId = room.members.values().next().value ?? null;
    }
    // CTF: a carrier who leaves drops the flag where they stood.
    if (room.ctf) {
      const f = room.ctf.flags.find((x) => x.carrierId === record.id);
      if (f) {
        f.state = 'dropped';
        f.carrierId = null;
        broadcastModeState(room);
      }
    }
    // LMS: losing a player can leave a single survivor — that player wins.
    if (room.mode === 'lms' && room.state === 'active' && room.members.size > 0) {
      endLmsIfOver(room, record.id);
    }
    // Duel: a player bailing mid-match forfeits — the lone survivor wins and the
    // map vote opens (size === 1 means the room had 2 and one just left).
    if (room.tourney && room.state === 'active' && room.members.size === 1 && room.tourney.startedAt) {
      const remaining = room.members.values().next().value;
      if (remaining) finishTourneyMatch(room, remaining, true);
    } else if (room.mode === 'duel' && !room.isRanked && !room.tourney && room.state === 'active' && room.members.size === 1) {
      const remaining = room.members.values().next().value;
      if (remaining) startVote(room, remaining, null, true);
    }
    // Ranked: bailing mid-match is a forfeit — the survivor wins (the leaver takes
    // the loss + Elo hit). `record` is the departing loser (already removed above).
    if (room.isRanked && room.state === 'active' && room.members.size === 1) {
      const remainingId = room.members.values().next().value;
      const remaining = remainingId ? clients.get(remainingId) : undefined;
      if (remaining) endRankedMatch(room, remaining, record);
    }
    broadcastRoomList();
    schedulePresence(); // this player's inMatch flag just cleared
  };

  // Stop watching: remove this connection from its room's spectator set. Safe to
  // call when not spectating (no-op).
  const leaveSpectate = (record: ClientRecord) => {
    if (!record.spectating) return;
    const room = rooms.get(record.spectating);
    record.spectating = null;
    room?.spectators.delete(record.id);
    schedulePresence();
  };

  // Release every spectator of a room back to the menu (the match ended / the
  // room is being reaped). Tells each client so its SpectatorView returns to the
  // lobby instead of freezing on a stale final frame.
  const endSpectators = (room: Room) => {
    for (const id of room.spectators) {
      const c = clients.get(id);
      if (c) c.spectating = null;
      if (c && c.socket.readyState === c.socket.OPEN) {
        sendPayload(c.socket, JSON.stringify({ type: 'spectate-ended' }));
      }
    }
    room.spectators.clear();
  };

  // Socket dropped: if mid-match, HOLD the slot + score for a reconnect (the
  // client presents its resume token within RESUME_GRACE_MS). Otherwise — lobby,
  // post-match vote, or already-disconnected — reap immediately.
  const handleDisconnect = (rec: ClientRecord) => {
    if (rec.disconnectedAt > 0) return; // already handled (error then close)
    rankedQueue.delete(rec.id); // a queued socket dropping leaves the queue
    const room = rec.roomId ? rooms.get(rec.roomId) : null;
    if (room && room.state === 'active' && room.members.has(rec.id)) {
      rec.disconnectedAt = Date.now();
      schedulePresence(); // held for resume, but hidden from the live list meanwhile
      return;
    }
    leaveRoom(rec);
    leaveSpectate(rec);
    listers.delete(rec.id);
    clients.delete(rec.id);
    schedulePresence();
  };

  // Carry out an anti-cheat kick: tell the client why, take the slot away (a
  // mid-match slot would otherwise wait in the resume grace for the same client
  // to come straight back into it), then close the socket. The client's reconnect
  // lands in the lobby, never back in the match that was kicked.
  dropForCheat = (record: ClientRecord, reason: string) => {
    try {
      sendRaw(record.socket, { type: 'error', code: 'anticheat', message: reason });
    } catch {
      // The socket may already be closing; leaveRoom + close() are idempotent.
    }
    record.resumeToken = '';
    leaveRoom(record);
    try {
      record.socket.close(4004, 'anticheat');
    } catch {
      // ignore
    }
  };

  // ── Lobby listing ─────────────────────────────────────────────────────
  const publicRoomList = () =>
    [...rooms.values()]
      .filter((r) => r.isPublic && r.members.size > 0)
      .sort((a, b) => b.members.size - a.members.size || a.createdAt - b.createdAt)
      .map((r) => ({
        id: r.id,
        name: r.name,
        mode: r.mode,
        mapId: r.mapId,
        players: r.members.size,
        capacity: r.capacity,
        spectators: r.spectators.size,
        state: r.state,
        joinable: r.members.size < r.capacity,
      }));

  // Rooms published by another server process or another node. Two cases:
  //
  //  • the same host — the supervisor keeps the previous app version alive until
  //    its last match ends. Show it so a running match does not vanish, but it
  //    cannot be joined: a join would land on the wrong process.
  //  • a different host — multi-region (docs/MULTI-SERVER.md). The row names
  //    the node's public origin, so the browser opens its match socket there.
  //    That room is joinable from here.
  type LobbyEntry = {
    id: string;
    name: string;
    mode: string;
    mapId: string;
    players: number;
    capacity: number;
    spectators: number;
    state: string;
    joinable: boolean;
    oldServer: boolean;
    node?: string;
    nodeUrl?: string;
  };
  const remoteRoomList = (): LobbyEntry[] => {
    try {
      return listOtherLiveRooms(SLOT_ID).map((r) => {
        const remote = !!r.nodeUrl && r.nodeUrl !== NODE_URL;
        const listed = {
          id: r.id,
          name: r.name,
          mode: r.mode,
          mapId: r.mapId,
          players: r.players,
          capacity: r.capacity,
          spectators: r.spectators,
          state: r.state,
          joinable: remote && r.players < r.capacity,
          oldServer: !remote,
        };
        return remote ? { ...listed, node: r.node || 'remote', nodeUrl: r.nodeUrl } : listed;
      });
    } catch {
      return []; // a DB hiccup must not take the lobby list down
    }
  };

  const lobbyRoomList = () => [...publicRoomList(), ...remoteRoomList()];

  // Publish this process's public rooms for the other processes' lists. Runs on
  // a timer as well as on change: a process with no listers still hosts matches.
  const publishRooms = () => {
    try {
      publishLiveRooms(
        SLOT_ID,
        publicRoomList().map((r) => ({
          id: r.id,
          name: r.name,
          mode: r.mode,
          mapId: r.mapId,
          players: r.players,
          capacity: r.capacity,
          spectators: r.spectators,
          state: r.state,
          // Empty on a single-server host: its rooms stay visible to itself via
          // publicRoomList and are never offered to another node as joinable.
          node: NODE_LABEL,
          nodeUrl: NODE_URL,
        })),
      );
    } catch {
      // A busy/locked DB must never affect live play; the next tick retries.
    }
  };

  const broadcastRoomList = () => {
    publishRooms();
    if (listers.size === 0) return;
    const payload = JSON.stringify({ type: 'rooms', rooms: lobbyRoomList() });
    for (const id of listers) {
      const c = clients.get(id);
      if (c && c.socket.readyState === c.socket.OPEN) sendPayload(c.socket, payload);
    }
  };

  // ── Snapshots ─────────────────────────────────────────────────────────
  // The high-rate snapshot: ONLY the fields that change per tick. Everything
  // static (name, team, cosmetics, badges) rides the `meta` channel below, sent
  // on change, so it isn't re-serialized + re-parsed 40×/sec for no reason.
  // `now` defaults to the wall clock; the snapshot tick passes ITS `now` so the
  // frame's timestamp is exactly the one the lag-comp history was stamped with.
  const roomSnapshot = (room: Room, now = Date.now()) => {
    const players: object[] = [];
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c) continue;
      if (c.disconnectedAt > 0) continue; // dropped (awaiting resume) → hidden, untargetable
      if (c.respawnAt > now) continue; // dead, watching killcam → hidden (anti-spawn-camp)
      players.push({
        id: c.id,
        // Resampled, anti-aliased pose (set on the snapshot tick before this runs);
        // matches what the lag-comp history recorded so render == rewind.
        x: c.renderPos.x,
        y: c.renderPos.y,
        z: c.renderPos.z,
        yaw: c.renderPos.yaw,
        pitch: c.pitch,
        frags: c.frags,
        deaths: c.deaths,
        invulnMs: Math.max(0, c.invulnUntilMs - now),
        ping: Math.round(c.rttMs),
      });
    }
    return { type: 'state' as const, t: now, players, resumeAt: room.resumeAt };
  };

  // The slow-changing per-player profile, factored out of the snapshot. Sent as
  // a full room roster whenever something here changes (join, leave, resume, a
  // cosmetic equip) — not per tick. Safe because the WebSocket is TCP (reliable
  // + ordered): a send-on-change update can never be lost on a live connection,
  // and the runtime's single-threaded loop guarantees this is flushed before any
  // snapshot that could reference a newly-joined player (members.add and
  // broadcastMeta run without an await between them). The client merges these
  // onto the dynamic snapshot, defaulting gracefully if a profile hasn't arrived.
  const playerMeta = (c: ClientRecord) => ({
    id: c.id,
    name: c.name,
    team: c.team,
    hat: c.hat,
    unusual: c.unusual,
    emote: c.emote,
    nameColor: c.nameColor,
    spawnEffect: c.spawnEffect,
    title: c.title,
    // Live-resolved flair text (dynamic ranked title → "#N"/tier). The client
    // prefers this over the static manifest text for the id.
    titleText: resolveTitleText(c.playerId, c.title),
    railColor: c.railColor,
    railgunFinish: c.railgunFinish,
    weapon: c.weapon,
    looks: c.looks,
    crosshair: c.crosshair,
    admin: c.admin,
    verified: c.verified,
    guest: !c.playerId,
  });

  const roomMeta = (room: Room) => {
    const players: object[] = [];
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c || c.disconnectedAt > 0) continue;
      players.push(playerMeta(c));
    }
    return { type: 'meta' as const, players };
  };

  const broadcastMeta = (room: Room) => broadcastRoom(room, roomMeta(room));

  // Re-broadcast a player's room profile after a meta field changed (cosmetic
  // equip). No-op while they're browsing the lobby (not in a room yet).
  const bumpMeta = (c: ClientRecord) => {
    if (!c.roomId) return;
    const room = rooms.get(c.roomId);
    if (room) broadcastMeta(room);
  };

  // Loadout changes re-resolve ownership and re-broadcast the room meta, so they
  // are coalesced: at most one apply per LOADOUT_MIN_MS per player, and the
  // LATEST request in a burst always wins (a trailing apply is scheduled).
  const LOADOUT_MIN_MS = 400;
  const queueLoadout = (c: ClientRecord, resolve: () => { looks: Loadout; strangeUids: string[] }): void => {
    c.pendingLoadout = resolve;
    if (c.loadoutTimer) return;
    const run = (): void => {
      c.loadoutTimer = null;
      const fn = c.pendingLoadout;
      c.pendingLoadout = null;
      if (!fn || clients.get(c.id) !== c) return; // gone (or replaced on resume)
      c.lastLoadoutMs = Date.now();
      const res = fn();
      const before = JSON.stringify(c.looks);
      applyLooks(c, res.looks, res.strangeUids);
      if (JSON.stringify(c.looks) !== before) bumpMeta(c);
    };
    const wait = c.lastLoadoutMs + LOADOUT_MIN_MS - Date.now();
    if (wait <= 0) run();
    else c.loadoutTimer = setTimeout(run, wait);
  };

  // Record a tick-stamped sender's arrival lateness; a few times a second,
  // refresh their percentile target (one shared scratch buffer — no allocation).
  const lateScratch = new Float64Array(POS_LATE_WINDOW);
  const noteLateness = (tl: PosTimeline, arrival: number, late: number): void => {
    tl.late[tl.lateIdx] = late;
    tl.lateIdx = (tl.lateIdx + 1) % POS_LATE_WINDOW;
    if (tl.lateCount < POS_LATE_WINDOW) tl.lateCount += 1;
    tl.lastLate = late;
    if (tl.lateCount === 1) tl.lateTarget = late;
    if (arrival < tl.lateRecomputeAt) return;
    tl.lateRecomputeAt = arrival + POS_LATE_RECOMPUTE_MS;
    const n = tl.lateCount;
    const view = lateScratch.subarray(0, n);
    view.set(tl.late.subarray(0, n));
    view.sort();
    tl.lateTarget = view[Math.min(n - 1, Math.floor(n * POS_LATE_PERCENTILE))];
  };
  // Advance a sender's applied playout offset toward its target by one snapshot
  // tick (`dtMs`), at the bounded rates above; returns the sim time to render.
  const playoutSimTime = (tl: PosTimeline, now: number, dtMs: number): number => {
    // A lone long stall shouldn't delay this sender for everyone: cap how far
    // the playout may sit behind their current lateness (it then holds briefly).
    const late = Math.min(tl.lateTarget, tl.lastLate + POS_PLAYOUT_EXTRA_MAX_MS);
    const target = late + TICK_MS * POS_PLAYOUT_TICKS + POS_PLAYOUT_MARGIN_MS;
    if (tl.playoutMs === 0 || Math.abs(target - tl.playoutMs) > POS_PLAYOUT_SNAP_MS) {
      tl.playoutMs = target;
    } else if (target > tl.playoutMs) {
      tl.playoutMs = Math.min(target, tl.playoutMs + (POS_PLAYOUT_RISE_MS_PER_S * dtMs) / 1000);
    } else {
      tl.playoutMs = Math.max(target, tl.playoutMs - (POS_PLAYOUT_FALL_MS_PER_S * dtMs) / 1000);
    }
    return now - tl.playoutMs;
  };
  // Forget a sender's upload timeline (new room / resumed slot): their next
  // upload re-seeds it.
  const resetPosTimeline = (c: ClientRecord): void => {
    c.posSamples.length = 0;
    c.posTl = newPosTimeline();
  };

  // Resample a received-pos buffer at server-clock time `t` — pure interpolation
  // between the two straddling samples (clamped to the ends). Across a
  // teleport-sized gap (respawn) it returns the newer sample instead of sliding.
  const sampleAt = (samples: PosSample[], t: number): PosSample | null => {
    const n = samples.length;
    if (n === 0) return null;
    if (t <= samples[0].t) return samples[0];
    if (t >= samples[n - 1].t) return samples[n - 1];
    for (let i = n - 1; i > 0; i--) {
      const a = samples[i - 1];
      const b = samples[i];
      if (t >= a.t && t <= b.t) {
        if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > POS_RESAMPLE_TELEPORT) return b;
        const span = b.t - a.t || 1;
        const f = (t - a.t) / span;
        const dyaw = wrapAngle(b.yaw - a.yaw);
        return {
          t,
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          z: a.z + (b.z - a.z) * f,
          yaw: a.yaw + dyaw * f,
        };
      }
    }
    return samples[n - 1];
  };

  // sampleAt for a tick-stamped timeline: past the newest sample (a late burst
  // from a sender hitch) it extrapolates from the last two samples for at most
  // POS_EXTRAP_MAX_MS instead of freezing, then holds. A stop is always two
  // equal samples (clients send one unchanged tick before going quiet), so this
  // never coasts past where the player actually stopped.
  const sampleAtTick = (samples: PosSample[], t: number, out: PosSample): PosSample | null => {
    const n = samples.length;
    if (n === 0) return null;
    const b = samples[n - 1];
    if (t <= b.t || n < 2) return sampleAt(samples, t);
    const a = samples[n - 2];
    const span = b.t - a.t;
    if (span <= 0 || span > TICK_MS * 4 || Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > POS_RESAMPLE_TELEPORT) {
      return b;
    }
    const k = Math.min(t - b.t, POS_EXTRAP_MAX_MS) / span;
    out.t = t;
    out.x = b.x + (b.x - a.x) * k;
    out.y = b.y + (b.y - a.y) * k;
    out.z = b.z + (b.z - a.z) * k;
    out.yaw = b.yaw; // angle overshoot reads worse than a still head
    return out;
  };
  const extrapScratch: PosSample = { t: 0, x: 0, y: 0, z: 0, yaw: 0 };

  // Interpolate a player's position at a past server-clock time `t`. History now
  // holds RESAMPLED positions (what viewers actually render), so the clamps must
  // return the newest/oldest HISTORY entry — NOT the raw c.pos, which a viewer
  // never sees. Returning raw c.pos for `t >= newest` was a latent ghost-miss:
  // the client renders the resampled (delayed) pos but the server would rewind to
  // the raw (ahead) pos. Raw c.pos is only the fallback when there's no history.
  const rewind = (c: ClientRecord, t: number): Vec => {
    const h = c.history;
    if (h.length === 0) return { ...c.pos };
    const last = h[h.length - 1];
    if (t >= last.t) return { x: last.x, y: last.y, z: last.z };
    if (t <= h[0].t) return { x: h[0].x, y: h[0].y, z: h[0].z };
    for (let i = h.length - 1; i > 0; i--) {
      const b = h[i];
      const a = h[i - 1];
      if (t >= a.t && t <= b.t) {
        const span = b.t - a.t || 1;
        const f = (t - a.t) / span;
        return {
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          z: a.z + (b.z - a.z) * f,
        };
      }
    }
    return { x: last.x, y: last.y, z: last.z };
  };

  // ── Map voting ────────────────────────────────────────────────────────
  // `winnerId` is the client who reached the frag limit — the match winner. It
  // rides the vote-start so each client can latch its own win/loss for stats
  // (the match "ends" the moment the vote opens).
  const startVote = (
    room: Room,
    winnerId: ClientId | null = null,
    winnerTeam: number | null = null,
    forfeit = false,
  ) => {
    room.state = 'voting';
    // Ballot from THIS mode's pool (duel = small arenas, FFA/TDM = large), with
    // the current map dropped for variety. If that leaves fewer than two choices
    // (the 2-map duel pool), fall back to the full pool so there's still a real
    // vote (re-running the current map is then a valid option).
    const pool = mapPoolForMode(room.mode);
    let candidates = pool.filter((m) => m !== room.mapId);
    if (candidates.length < 2 && pool.length >= 2) candidates = [...pool];
    const shuffled = candidates.sort(() => Math.random() - 0.5);
    const options: string[] = shuffled.slice(0, Math.min(MAP_VOTE_OPTIONS, shuffled.length));
    if (options.length === 0) options.push(room.mapId);
    // Hold the vote open past the Play-of-the-Match cinematic (which is now
    // non-skippable) so its timer never lapses mid-replay; players get the full
    // MAP_VOTE_DURATION after PotG. The client hides the vote UI behind the
    // replay and clamps the displayed countdown to MAP_VOTE_DURATION.
    const endsAt = Date.now() + (POTG_GUARD_SEC + MAP_VOTE_DURATION_SEC) * 1000;
    room.vote = {
      options,
      votes: new Map(),
      endsAt,
      winnerId,
      winnerTeam,
    };
    broadcastRoom(room, {
      type: 'vote-start',
      options,
      endsAt,
      durationMs: MAP_VOTE_DURATION_SEC * 1000,
      winnerId,
      winnerTeam,
    });
    // The match is over the moment the vote opens: record everyone's match and
    // push their rewards (after vote-start, so "match over" lands first).
    settleRoom(room, winnerId, winnerTeam, forfeit);
    broadcastRoomList();
  };

  const resolveVote = (room: Room) => {
    if (!room.vote) return;
    const counts = new Map<string, number>();
    for (const opt of room.vote.options) counts.set(opt, 0);
    for (const choice of room.vote.votes.values()) {
      counts.set(choice, (counts.get(choice) ?? 0) + 1);
    }
    let winner = room.vote.options[0];
    let bestN = -1;
    const tied: string[] = [];
    for (const [opt, n] of counts) {
      if (n > bestN) {
        bestN = n;
        tied.length = 0;
        tied.push(opt);
      } else if (n === bestN) {
        tied.push(opt);
      }
    }
    winner = tied[Math.floor(Math.random() * tied.length)] ?? winner;

    room.mapId = winner;
    room.replay?.reset(); // old geometry + old match: not what the next case is about
    clearRoomTraps(room); // mines belong to the old geometry
    room.state = 'active';
    room.vote = null;
    room.resumeAt = Date.now() + POST_MATCH_RESET_SEC * 1000;
    room.matchStartAt = room.resumeAt;
    room.firstBloodAwarded = false;
    room.matchLeft.length = 0;

    // Reset scoreboard + reposition everyone onto the new map.
    const now = Date.now();
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c) continue;
      c.frags = 0;
      c.deaths = 0;
      c.hp = PLAYER_MAX_HP;
      resetMatchStats(c, now);
      c.history.length = 0;
      c.pos = { ...pickSpawn(room, c, null) };
      c.invulnUntilMs = now + SPAWN_INVULN_MS + POST_MATCH_RESET_SEC * 1000;
      c.respawnAt = 0; // fresh match — everyone visible
      c.alive = true;
      c.ggTier = 0;
    }
    room.ctf = room.mode === 'ctf' ? newCtfState(room) : null;
    // Per-client so each gets their OWN server-assigned spawn — otherwise every
    // client would self-pick the same default spot and stack on one spawn.
    for (const id of room.members) {
      const c = clients.get(id);
      if (!c) continue;
      sendRaw(c.socket, {
        type: 'vote-result',
        mapId: winner,
        resumeAt: room.resumeAt,
        spawn: { ...c.pos },
      });
    }
    // Spectators follow the rotation too (no spawn — they don't play). Without
    // this they'd keep rendering the old arena while players move on the new one.
    for (const id of room.spectators) {
      const c = clients.get(id);
      if (c) sendRaw(c.socket, { type: 'vote-result', mapId: winner, resumeAt: room.resumeAt });
    }
    broadcastRoomList();
  };

  // Ranked match over (frag limit reached, or a forfeit). Applies the
  // server-authoritative Elo update, broadcasts the result (rating deltas) to
  // both players + spectators, and freezes the room so no more shots land — the
  // clients show the result then return to the lobby and the room reaps empty.
  // `loserOverride` is the departed player on a forfeit (already out of members).
  const endRankedMatch = (room: Room, winner: ClientRecord, loserOverride?: ClientRecord) => {
    if (room.state !== 'active') return; // guard against double-resolve
    const loserId = loserOverride ? null : [...room.members].find((id) => id !== winner.id);
    const loser = loserOverride ?? (loserId ? clients.get(loserId) : undefined);
    // Only move Elo between two DISTINCT accounts (a self-match moves nothing).
    const legit = !!loser && !!winner.playerId && !!loser.playerId && winner.playerId !== loser.playerId;
    // Diminishing returns vs the SAME opponent: count this pair's matches inside
    // the rolling window, weight the rating change by 2^-priorMatches, then record
    // this match. Repeat-farming a single opponent earns ~nothing; a normal game
    // (incl. an occasional rematch) still moves full Elo. Office-friendly: never
    // blocks the match, only scales what a repeated win is worth.
    const now = Date.now();
    let weight = 1;
    if (legit && loser) {
      const key = pairKey(winner.playerId, loser.playerId);
      const times = (recentRankedPairs.get(key) ?? []).filter((t) => now - t < RANKED_REPEAT_WINDOW_MS);
      weight = repeatWeight(times.length);
      times.push(now);
      recentRankedPairs.set(key, times);
    }
    const rating =
      legit && loser
        ? recordRankedResult(winner.playerId, winner.name, loser.playerId, loser.name, now, weight)
        : null;
    room.state = 'voting'; // reuse the shot-freeze guard; no actual map vote for ranked
    room.vote = null;
    const payload = {
      type: 'ranked-result' as const,
      winnerId: winner.id,
      winnerName: winner.name,
      loserId: loser?.id ?? null,
      loserName: loser?.name ?? null,
      forfeit: !!loserOverride,
      winnerFrags: winner.frags,
      loserFrags: loser?.frags ?? 0,
      fragLimit: RANKED_DUEL_FRAG_LIMIT,
      reduced: weight < 1, // rating change was damped (repeat opponent) — UI hint
      // The season the result counted toward, so the overlay can say which
      // ladder moved. Sent even when rating is null (a guest slipping in).
      season: getRankedSeasonInfo(now),
      // Career + season Elo for both sides, or null (guests / missing identity).
      rating,
    };
    broadcastRoom(room, payload);
    // Record the match for everyone still in it (a forfeiting loser was already
    // recorded as a partial loss by leaveRoom).
    settleRoom(room, winner.id, null, !!loserOverride);
    broadcastRoomList(); // room left the joinable/active set
  };

  const finishTourneyMatch = (room: Room, winnerClientId: ClientId | null, forfeit: boolean) => {
    const t = room.tourney;
    if (!t || room.state !== 'active') return;
    room.state = 'voting';
    room.vote = null;
    const winnerPid = (winnerClientId ? clients.get(winnerClientId)?.playerId : '') || t.a;
    try {
      recordWinner(t.tid, t.round, t.slot, winnerPid);
    } catch (err) {
      console.error('[tournament] result failed', err);
    }
    settleRoom(room, winnerClientId, null, forfeit);
    broadcastRoomList();
    setTimeout(() => {
      for (const id of [...room.members]) {
        const c = clients.get(id);
        if (!c) continue;
        sendRaw(c.socket, { type: 'join-failed', reason: 'tournament' });
        leaveRoom(c);
      }
    }, 4000);
  };

  const tourneyPlayers = (room: Room): Map<string, ClientId> => {
    const out = new Map<string, ClientId>();
    for (const id of room.members) {
      const pid = clients.get(id)?.playerId;
      if (pid) out.set(pid, id);
    }
    return out;
  };

  const tourneyTimer = setInterval(() => {
    const now = Date.now();
    let ready: ReturnType<typeof readyMatches> = [];
    try {
      sendReminders(now);
      ready = readyMatches(now);
    } catch (err) {
      console.error('[tournament] tick failed', err);
      return;
    }
    for (const m of ready) {
      const existing = m.room_id ? rooms.get(m.room_id) : undefined;
      if (!existing) {
        const pool = mapPoolForMode('duel');
        const mapId = pool[Math.floor(Math.random() * pool.length)] ?? DEFAULT_ARENA_ID;
        const room = createRoom({ name: 'Tournament Match', mode: 'duel', mapId, isPublic: false, capacity: 2, hostId: null });
        room.tourney = { tid: m.tid, round: m.round, slot: m.slot, a: m.a, b: m.b, createdAt: now, startedAt: 0 };
        setMatchRoom(m, room.id, room.mapId);
        continue;
      }
      const t = existing.tourney;
      if (!t || existing.state !== 'active') continue;
      const here = tourneyPlayers(existing);
      if (!t.startedAt && here.has(t.a) && here.has(t.b)) t.startedAt = now;
      if (!t.startedAt && now - t.createdAt > JOIN_WINDOW_MS) {
        const lone = here.has(t.a) ? here.get(t.a) : here.get(t.b);
        finishTourneyMatch(existing, lone ?? null, true);
      } else if (t.startedAt && now - t.startedAt > MATCH_LIMIT_MS) {
        const fa = clients.get(here.get(t.a) ?? '')?.frags ?? 0;
        const fb = clients.get(here.get(t.b) ?? '')?.frags ?? 0;
        finishTourneyMatch(existing, here.get(fb > fa ? t.b : t.a) ?? null, false);
      }
    }
  }, 2000);

  // ── Kill scoring ──────────────────────────────────────────────────────
  // Shared by shots, blade swings and frag blasts: a victim at 0 HP is a frag,
  // with progression counters, the kill broadcast, respawn/CTF/LMS handling and
  // the mode resolution that can end the match. `countsAccuracy` is false for
  // melee and frags, which never touch the accuracy counters.
  const scoreKills = (
    shooter: ClientRecord,
    room: Room,
    killed: { victim: ClientRecord; headshot: boolean }[],
    now: number,
    countsAccuracy: boolean,
  ) => {
    let shotCounted = false;
    for (const { victim, headshot } of killed) {
      shooter.frags += 1;
      victim.deaths += 1;
      room.replay?.kill(now, shooter.id, shooter.name, victim.id, victim.name, headshot);
      // Progression counters (a throttled aimbot shot above never gets here).
      // A frag counts unless the victim is YOU — the same account, or a guest on
      // your network (your own guest tab). A different account on your network
      // counts, but its duel exemption from the repeat-victim decay is dropped.
      // A shot spent on a non-counting victim leaves accuracy untouched (out of
      // hits and shots).
      if (!sameIdentity(victim, shooter)) {
        shooter.mKills += 1;
        if (countsAccuracy && !shotCounted) {
          shooter.mHits += 1;
          shotCounted = true;
        }
        const vKey = identityKey(victim); // decay per victim identity (account, else network)
        const n = (shooter.mVictims.get(vKey) ?? 0) + 1;
        shooter.mVictims.set(vKey, n);
        shooter.mKillWeight +=
          (room.mode === 'duel' && !sameNetwork(victim, shooter)) || n <= VICTIM_FULL_KILLS
            ? 1
            : 2 ** -Math.ceil((n - VICTIM_FULL_KILLS) / VICTIM_DECAY_EVERY);
        if (headshot) shooter.mHeadshots += 1;
        shooter.mStreak += 1;
        if (shooter.mStreak > shooter.mBestStreak) shooter.mBestStreak = shooter.mStreak;
        // Gun Game: every COUNTING frag climbs one tier; the final tier wins.
        if (room.mode === 'gungame' && shooter.ggTier < GUN_GAME_TIERS) {
          shooter.ggTier += 1;
        }
      } else if (countsAccuracy) {
        shooter.mShots = Math.max(0, shooter.mShots - 1);
      }
      victim.mStreak = 0;
      const respawnPos = pickSpawn(room, victim, shooter.pos);
      const firstBlood = !room.firstBloodAwarded;
      room.firstBloodAwarded = true;
      broadcastRoom(room, {
        type: 'kill',
        killerId: shooter.id,
        killerName: shooter.name,
        victimId: victim.id,
        victimName: victim.name,
        headshot,
        firstBlood,
        victimPos: { ...victim.pos },
        respawnPos,
        finisher: shooter.killEffect, // the killer's finisher → how the victim dies, for everyone
        // The killer's playercard → victim's killcam. Re-resolve the title here so a
        // live ranked title (#N) on the card reflects the killer's CURRENT standing,
        // not whatever it was when they last equipped the card.
        killerCard: shooter.card
          ? { ...shooter.card, title: resolveTitleText(shooter.playerId, shooter.title) }
          : shooter.card,
        t: now,
      });
      // CTF: a dead carrier drops the flag where they fell.
      if (room.ctf) {
        const f = room.ctf.flags.find((x) => x.carrierId === victim.id);
        if (f) {
          f.state = 'dropped';
          f.carrierId = null;
          f.x = victim.pos.x;
          f.y = victim.pos.y;
          f.z = victim.pos.z;
        }
      }
      victim.pos = { ...respawnPos };
      victim.history.length = 0;
      victim.posSamples.length = 0; // reappear cleanly at the spawn (no resample slide)
      // Hide the victim (snapshot + targeting) for their killcam, so nobody can see
      // or spawn-camp them while they're stuck watching it. They reappear at the
      // (already away-from-killer) spawn when it ends — see RESPAWN_HIDE_MS.
      victim.respawnAt = now + RESPAWN_HIDE_MS;
      // Invuln spans the killcam + a full spawn grace after they reappear (see
      // KILL_RESPAWN_INVULN_MS) so they're protected the whole time they can't act.
      victim.invulnUntilMs = now + KILL_RESPAWN_INVULN_MS;
      victim.hp = PLAYER_MAX_HP; // back to full at the respawn (hidden meanwhile)
      victim.mags.clear(); // respawn with loaded magazines
      victim.lastShotMs.clear(); // every weapon cools down from a clean slate
      victim.reloadUntilMs = 0;
      resetGuard(victim); // a whole shield + medkit again

      // LMS: the dead stay dead until the next match (the round ends when one
      // player is left). Hide them for good by parking respawnAt far in the future.
      if (room.mode === 'lms') {
        victim.alive = false;
        victim.respawnAt = now + 365 * 24 * 3_600_000;
        victim.invulnUntilMs = 0;
      }
    }

    // Mode-aware resolution once per shot, after every victim is recorded.
    if (room.isRanked) {
      // Ranked Duel: a flat first-to-N race. No rounds, no vote — reaching the
      // limit ends the match (Elo update + result + dissolve).
      if (shooter.frags >= RANKED_DUEL_FRAG_LIMIT) endRankedMatch(room, shooter);
    } else if (room.mode === 'tdm') {
      if (shooter.team != null) {
        const mine = teamFrags(room, shooter.team);
        // First team to the frag limit wins; matches always play to the limit.
        if (mine >= TDM_FRAG_LIMIT) startVote(room, null, shooter.team);
      }
    } else if (room.tourney) {
      if (shooter.frags >= DUEL_FRAG_LIMIT) finishTourneyMatch(room, shooter.id, false);
    } else if (room.mode === 'duel') {
      // Casual Duel: a single first-to-N 1v1 race (same format as ranked, but it
      // ends in the normal map vote instead of an Elo update + dissolve).
      if (shooter.frags >= DUEL_FRAG_LIMIT) startVote(room, shooter.id);
    } else if (room.mode === 'lms') {
      broadcastModeState(room);
      endLmsIfOver(room, shooter.id);
    } else if (room.mode === 'gungame') {
      // A hit on the top tier already ended the match in the mode branch above.
      if (shooter.ggTier >= GUN_GAME_TIERS) startVote(room, shooter.id);
      broadcastModeState(room);
    } else if (room.mode === 'ctf') {
      broadcastModeState(room); // the flag drop is already in the message
    } else {
      // FFA: first to the frag limit ends the match (no early mercy stop).
      if (shooter.frags >= MATCH_FRAG_LIMIT) startVote(room, shooter.id);
    }
  };

  // ── Guard (slot 3: katana parry / riot-shield block) ───────────────────
  // Does `victim`'s raised guard stop a shot from `shooter`? A guard covers
  // only the front cone, only while raised, and only a hitscan hit — a frag or
  // rocket blast still hurts. The katana is a timed parry (skill), the shield a
  // held block with a durability that breaks.
  const guardBlocks = (victim: ClientRecord, shooter: ClientRecord, now: number): boolean => {
    if (!victim.guardOn || victim.melee === 'blade') return false;
    // The server owns yaw; forward is (-sin, -cos) in the arena's metric space.
    const fx = -Math.sin(victim.yaw);
    const fz = -Math.cos(victim.yaw);
    const dx = shooter.pos.x - victim.pos.x;
    const dz = shooter.pos.z - victim.pos.z;
    const dl = Math.hypot(dx, dz);
    if (dl > 1e-6) {
      const dot = (fx * dx + fz * dz) / dl;
      if (dot < Math.cos((GUARD_CONE_DEG * Math.PI) / 180)) return false; // hit from the side/back
    }
    if (victim.melee === 'katana') {
      // The parry is live while the key is held; a deflect only costs the
      // recovery, so holding the guard keeps deflecting.
      if (now < victim.guardReadyAt) return false;
      victim.guardReadyAt = now + KATANA_PARRY_GAP_MS;
      // The block deals no damage, so the guard's owner needs the cue: the
      // client flashes the guard and plays the block sound (a shield also gets
      // its `shield` counter below).
      sendRaw(victim.socket, { type: 'blocked' });
      return true;
    }
    // Riot shield: block until the durability is spent, then it is broken for
    // the rest of the life (the HUD reads the count down from `shield`).
    if (victim.shieldHits <= 0) return false;
    victim.shieldHits -= 1;
    sendRaw(victim.socket, { type: 'blocked' });
    sendRaw(victim.socket, { type: 'shield', hits: victim.shieldHits });
    return true;
  };

  // ── Shooting ──────────────────────────────────────────────────────────
  const handleShoot = (
    shooter: ClientRecord,
    msg: Extract<ClientMessage, { type: 'shoot' }>,
  ) => {
    if (!shooter.roomId || shooter.respawnAt > Date.now()) return;
    const room = rooms.get(shooter.roomId);
    if (!room || room.state !== 'active') return;
    const now = Date.now();
    if (now < room.resumeAt) return; // post-vote breather

    // Resolve the weapon server-side. Gun Game overrides the client's choice:
    // the tier owns the gun. Cooldown + damage come from the shared weapon table.
    const requested = weaponById(msg.weapon);
    // Gun Game assigns its own ladder gun, but a melee weapon stays melee.
    const weapon = room.mode === 'gungame' && !isMeleeWeapon(requested) ? gunGameWeapon(shooter.ggTier) : requested;
    const stats = WEAPONS[weapon];
    // Fire-rate gate (#2): the cooldown is only client-enforced, so a modified
    // client could stream shots. Drop anything faster than the weapon's cooldown
    // (minus a small jitter tolerance) and stamp the accepted shot time.
    //
    // Arrival time is not the fire time (see FIRE_GRACE_MS): a flushed socket
    // delivers two honestly-paced shots together, so a single early shot is the
    // flush, not the cheat — take it and restart the grace window. Only a shot
    // that is early again while the grace is spent joins a streak, and only a
    // streak (FIRE_DROP_FLAG_AFTER) is reported.
    // Each weapon has its own cooldown clock: a primary shot never blocks the
    // secondary or the blade, so the gate is keyed per weapon (matching the
    // client's per-slot cooldowns).
    const cooldownMs = stats.cooldown * 1000;
    const sinceShotMs = now - (shooter.lastShotMs.get(weapon) ?? 0);
    // The jitter slack must never eat a fast weapon's whole cooldown, or the gate
    // stops policing it (an Uzi at 75 ms would let a modified client stream).
    // Every gun with a cooldown of 100 ms or more keeps the full 80 ms slack, so
    // no existing weapon's feel changes; only a very fast one (the 75 ms Uzi)
    // loses some, and still keeps a few ms for network jitter.
    const toleranceMs = Math.min(FIRE_RATE_TOLERANCE_MS, Math.max(0, cooldownMs - 20));
    if (sinceShotMs < cooldownMs - toleranceMs) {
      if (now - shooter.fireGraceMs >= FIRE_GRACE_MS) {
        shooter.fireGraceMs = now;
      } else {
        shooter.fireDrops += 1;
        if (shooter.fireDrops >= FIRE_DROP_FLAG_AFTER) {
          flagCheat(
            shooter,
            'fire-rate',
            `${weapon} ${Math.max(0, Math.round(sinceShotMs))}ms after the last shot (cooldown ${Math.round(cooldownMs)}ms)`,
          );
        }
        return;
      }
    }
    shooter.fireDrops = 0;

    let { dx, dy, dz } = msg;
    const dl = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dl) || dl < 1e-6) return;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    if (![msg.ox, msg.oy, msg.oz].every(Number.isFinite)) return;

    // Bound the uploaded eye position to the shooter, then check both the
    // eye displacement and the shot against the shared collision geometry.
    // Lag compensation rewinds targets, while walls remain static.
    const ex = shooter.pos.x;
    const ey = shooter.pos.y + EYE_HEIGHT;
    const ez = shooter.pos.z;
    const eyeOff = Math.hypot(msg.ox - ex, msg.oy - ey, msg.oz - ez);
    if (eyeOff > SHOT_ORIGIN_MAX_DIST) {
      flagCheat(shooter, 'shot-origin', `shot ${weapon} from ${eyeOff.toFixed(1)}m off the server eye (cap ${SHOT_ORIGIN_MAX_DIST}m)`);
      return;
    }
    shooter.lastShotMs.set(weapon, now);
    if (countsAccuracy(weapon)) shooter.mShots += 1; // accepted shot (progression accuracy; swings don't count)
    // You cannot guard and fire a gun at the same time: a gun shot drops the guard.
    if (!isMeleeWeapon(weapon)) shooter.guardOn = false;
    shooter.lastActiveMs = now; // firing counts as activity (AFK timer)
    // Firing ends your own spawn invuln — you can't shoot from behind protection.
    if (shooter.invulnUntilMs > now) shooter.invulnUntilMs = 0;

    const origin = { x: msg.ox, y: msg.oy, z: msg.oz };
    const direction = { x: dx, y: dy, z: dz };
    const originDelta = { x: msg.ox - ex, y: msg.oy - ey, z: msg.oz - ez };
    const boxes = mapById(room.mapId).boxes;
    for (const box of boxes) {
      // The client eye may lead a received position, but cannot cross a wall.
      const between = rayBox({ x: ex, y: ey, z: ez }, originDelta, box);
      if (between !== null && between <= 1) return;
    }

    // Ammo: the magazine is server-owned. A shot during the reload window or
    // out of rounds is dropped — otherwise a modified client could skip the
    // reload entirely (the fire-rate gate alone allows endless up-time).
    if (!isMeleeWeapon(weapon)) {
      if (now < shooter.reloadUntilMs) return;
      const size = WEAPONS[weapon].mag;
      const left = shooter.mags.get(weapon) ?? size;
      if (left <= 0) return;
      shooter.mags.set(weapon, left - 1);
    }

    // The RPG fires a slow, visible rocket instead of a hitscan ray. The server
    // owns the walls: it resolves the impact point along the aim ray, broadcasts
    // the flight, and applies the radial blast when the rocket lands. As with a
    // frag, the client never names a blast position.
    if (weapon === 'rpg') {
      // Where the rocket lands: the nearest wall, or a player in its path. A body
      // stops it just short of the hitbox (the same 0.3 m the client uses), so the
      // blast lands on the target instead of sailing past to the wall behind —
      // that fly-through is why a direct RPG hit dealt no damage.
      const rocketRt = Number.isFinite(msg.renderTime)
        ? Math.max(now - MAX_REWIND_MS, Math.min(now, msg.renderTime as number))
        : now - MAX_REWIND_MS;
      let impactT = Math.min(stats.range, KILL_MAX_RANGE);
      for (const box of boxes) {
        const hit = rayBox(origin, direction, box);
        if (hit !== null && hit < impactT) impactT = hit;
      }
      for (const id of room.members) {
        if (id === shooter.id) continue;
        const target = clients.get(id);
        if (!target) continue;
        if ((room.mode === 'tdm' || room.mode === 'ctf') && target.team != null && target.team === shooter.team) continue;
        if (target.invulnUntilMs > now || target.respawnAt > now) continue;
        if (target.disconnectedAt > 0) continue;
        const pp = rewind(target, rocketRt);
        const hit = rayAabb(
          origin.x, origin.y, origin.z,
          direction.x, direction.y, direction.z,
          { x: pp.x - PLAYER_RADIUS, y: pp.y, z: pp.z - PLAYER_RADIUS },
          { x: pp.x + PLAYER_RADIUS, y: pp.y + PLAYER_HEIGHT, z: pp.z + PLAYER_RADIUS },
        );
        if (hit !== null && hit > 0 && hit < impactT) impactT = Math.max(0.3, hit - 0.3);
      }
      const end: Vec = {
        x: origin.x + direction.x * impactT,
        y: origin.y + direction.y * impactT,
        z: origin.z + direction.z * impactT,
      };
      const flightMs = Math.max(40, Math.round((impactT / ROCKET_SPEED) * 1000));
      broadcastRoom(
        room,
        {
          type: 'rocket',
          id: shooter.id,
          ox: origin.x,
          oy: origin.y,
          oz: origin.z,
          ex: end.x,
          ey: end.y,
          ez: end.z,
          ms: flightMs,
        },
        shooter.id,
      );
      setTimeout(() => {
        const liveRoom = rooms.get(room.id);
        if (!liveRoom || liveRoom.state !== 'active') return;
        const blastAt = Date.now();
        const killed: { victim: ClientRecord; headshot: boolean }[] = [];
        for (const id of liveRoom.members) {
          if (id === shooter.id) continue; // no self-damage from your own rocket
          const victim = clients.get(id);
          if (!victim) continue;
          if ((liveRoom.mode === 'tdm' || liveRoom.mode === 'ctf') && victim.team != null && victim.team === shooter.team) continue;
          if (victim.invulnUntilMs > blastAt || victim.respawnAt > blastAt) continue;
          if (victim.disconnectedAt > 0) continue;

          const minX = victim.pos.x - PLAYER_RADIUS;
          const maxX = victim.pos.x + PLAYER_RADIUS;
          const minZ = victim.pos.z - PLAYER_RADIUS;
          const maxZ = victim.pos.z + PLAYER_RADIUS;
          const cx = Math.max(minX, Math.min(maxX, end.x));
          const cy = Math.max(victim.pos.y, Math.min(victim.pos.y + PLAYER_HEIGHT, end.y));
          const cz = Math.max(minZ, Math.min(maxZ, end.z));
          const ox = cx - end.x;
          const oy = cy - end.y;
          const oz = cz - end.z;
          const d = Math.hypot(ox, oy, oz);
          if (d > ROCKET_RADIUS) continue;

          // Cover eats the blast: a wall between the rocket and the body blocks it.
          let blocked = false;
          if (d > 0.05) {
            const ray = { x: ox / d, y: oy / d, z: oz / d };
            for (const box of boxes) {
              const t = rayBox(end, ray, box);
              if (t !== null && t > 0.05 && t < d - 0.05) {
                blocked = true;
                break;
              }
            }
          }
          if (blocked) continue;

          const falloff = 1 - d / ROCKET_RADIUS;
          const damage = Math.round(ROCKET_MIN_DAMAGE + (ROCKET_MAX_DAMAGE - ROCKET_MIN_DAMAGE) * falloff);
          victim.hp = Math.max(0, victim.hp - damage);
          sendRaw(victim.socket, {
            type: 'damage',
            hp: victim.hp,
            amount: damage,
            by: shooter.id,
            headshot: false,
          });
          sendRaw(shooter.socket, {
            type: 'hit',
            damage,
            headshot: false,
            killed: victim.hp <= 0,
            target: victim.id,
            x: victim.pos.x,
            y: victim.pos.y + PLAYER_HEIGHT * 0.75,
            z: victim.pos.z,
          });
          if (victim.hp <= 0) killed.push({ victim, headshot: false });
        }
        if (killed.length > 0) scoreKills(shooter, liveRoom, killed, blastAt, false);
      }, flightMs);
      return;
    }

    // The lobbed guns (grenade launcher, flare gun) fire their round on the
    // shared frag arc. The server runs the same simulation from the validated
    // origin + aim, so the burst point is the server's; the room is told the arc
    // to draw. Like the frag, the round has no self-damage, and cover still eats
    // the blast below.
    if (isLobbedGun(weapon)) {
      const lob = lobbedSpec(weapon);
      if (!lob) return;
      const velocity = grenadeVelocity(direction, lob.speed);
      const burst = grenadeBlast(origin, velocity, lob.fuseS, boxes);
      const fuseMs = Math.max(40, Math.round(lob.fuseS * 1000));
      broadcastRoom(
        room,
        {
          type: 'grenade',
          id: shooter.id,
          ox: origin.x,
          oy: origin.y,
          oz: origin.z,
          vx: velocity.x,
          vy: velocity.y,
          vz: velocity.z,
          fuseMs,
          kind: weapon, // the client draws a 40 mm round or a burning flare
        },
        shooter.id,
      );
      setTimeout(() => {
        const liveRoom = rooms.get(room.id);
        if (!liveRoom || liveRoom.state !== 'active') return;
        const blastAt = Date.now();
        const killed: { victim: ClientRecord; headshot: boolean }[] = [];
        for (const id of liveRoom.members) {
          if (id === shooter.id) continue; // no self-damage from your own round
          const victim = clients.get(id);
          if (!victim) continue;
          if ((liveRoom.mode === 'tdm' || liveRoom.mode === 'ctf') && victim.team != null && victim.team === shooter.team) continue;
          if (victim.invulnUntilMs > blastAt || victim.respawnAt > blastAt) continue;
          if (victim.disconnectedAt > 0) continue;

          const minX = victim.pos.x - PLAYER_RADIUS;
          const maxX = victim.pos.x + PLAYER_RADIUS;
          const minZ = victim.pos.z - PLAYER_RADIUS;
          const maxZ = victim.pos.z + PLAYER_RADIUS;
          const cx = Math.max(minX, Math.min(maxX, burst.x));
          const cy = Math.max(victim.pos.y, Math.min(victim.pos.y + PLAYER_HEIGHT, burst.y));
          const cz = Math.max(minZ, Math.min(maxZ, burst.z));
          const ox = cx - burst.x;
          const oy = cy - burst.y;
          const oz = cz - burst.z;
          const d = Math.hypot(ox, oy, oz);
          if (d > lob.radius) continue;

          // Cover eats the blast: a wall between the burst and the body blocks it.
          let blocked = false;
          if (d > 0.05) {
            const ray = { x: ox / d, y: oy / d, z: oz / d };
            for (const box of boxes) {
              const t = rayBox(burst, ray, box);
              if (t !== null && t > 0.05 && t < d - 0.05) {
                blocked = true;
                break;
              }
            }
          }
          if (blocked) continue;

          const falloff = 1 - d / lob.radius;
          const damage = Math.round(lob.minDamage + (lob.maxDamage - lob.minDamage) * falloff);
          victim.hp = Math.max(0, victim.hp - damage);
          sendRaw(victim.socket, {
            type: 'damage',
            hp: victim.hp,
            amount: damage,
            by: shooter.id,
            headshot: false,
          });
          sendRaw(shooter.socket, {
            type: 'hit',
            damage,
            headshot: false,
            killed: victim.hp <= 0,
            target: victim.id,
            x: victim.pos.x,
            y: victim.pos.y + PLAYER_HEIGHT * 0.75,
            z: victim.pos.z,
          });
          if (victim.hp <= 0) killed.push({ victim, headshot: false });
        }
        if (killed.length > 0) scoreKills(shooter, liveRoom, killed, blastAt, false);
      }, fuseMs);
      return;
    }

    const rt = Number.isFinite(msg.renderTime)
      ? Math.max(now - MAX_REWIND_MS, Math.min(now, msg.renderTime as number))
      : now - MAX_REWIND_MS;
    const aimCap = Number.isFinite(msg.maxDist)
      ? Math.min(KILL_MAX_RANGE, Math.max(0, msg.maxDist as number))
      : KILL_MAX_RANGE;
    const pellets = weapon === 'shotgun' ? shotgunDirections(direction) : [direction];

    // Shotgun pellets can land on different players. Sum each victim's pellets
    // into one authoritative damage packet; every pellet still broadcasts its
    // own beam so the spread is visible to the room.
    const hitsByVictim = new Map<
      ClientId,
      { victim: ClientRecord; damage: number; headshot: boolean }
    >();
    let anyHeadshot = false;

    for (const pellet of pellets) {
      // The server owns the walls. For a spread, don't trust the client's
      // centre-ray cap for every pellet.
      let wallCap =
        weapon === 'shotgun'
          ? Math.min(KILL_MAX_RANGE, stats.range)
          : Math.min(aimCap, stats.range);
      for (const box of boxes) {
        const hit = rayBox(origin, pellet, box);
        if (hit !== null) wallCap = Math.min(wallCap, hit);
      }

      let bestId: ClientId | null = null;
      let bestT = Infinity;
      let bestHeadshot = false;
      let bestPos: Vec | null = null;

      for (const id of room.members) {
        if (id === shooter.id) continue;
        const victim = clients.get(id);
        if (!victim) continue;
        // Team modes: no friendly fire — teammates can't be hit.
        if ((room.mode === 'tdm' || room.mode === 'ctf') && victim.team != null && victim.team === shooter.team) continue;
        if (victim.invulnUntilMs > now) continue;
        if (victim.respawnAt > now) continue; // hidden during their killcam → untargetable
        if (victim.disconnectedAt > 0) continue; // dropped player can't be fragged mid-grace
        const pp = rewind(victim, rt);
        const min: Vec = { x: pp.x - PLAYER_RADIUS, y: pp.y, z: pp.z - PLAYER_RADIUS };
        const max: Vec = { x: pp.x + PLAYER_RADIUS, y: pp.y + PLAYER_HEIGHT, z: pp.z + PLAYER_RADIUS };
        const t = rayAabb(msg.ox, msg.oy, msg.oz, pellet.x, pellet.y, pellet.z, min, max);
        if (t === null || t <= 0 || t >= wallCap || t >= bestT) continue;
        bestT = t;
        bestId = id;
        bestPos = pp;
        const hitY = msg.oy + pellet.y * t;
        bestHeadshot = hitY >= pp.y + PLAYER_HEIGHT * HEADSHOT_FRAC;
      }

      // Broadcast the rail beam to the rest of the room (the shooter already drew
      // their own) so other players SEE + HEAR the shot, hit or miss. The beam ends
      // at the victim if hit, else at the wall (wallCap). Sent before the miss /
      // aim-throttle returns below so a missed or throttled shot still shows.
      if (!isMeleeWeapon(weapon)) {
        const beamLen = bestId ? bestT : wallCap;
        // The room's capture keeps one beam per shot (the centre pellet on a
        // spread) so an origin case shows the trace the server accepted.
        if (pellet === pellets[0]) {
          room.replay?.shot(now, shooter.id, origin, {
            x: msg.ox + pellet.x * beamLen,
            y: msg.oy + pellet.y * beamLen,
            z: msg.oz + pellet.z * beamLen,
          });
        }
        broadcastRoom(
          room,
          {
            type: 'beam',
            id: shooter.id,
            ox: msg.ox,
            oy: msg.oy,
            oz: msg.oz,
            ex: msg.ox + pellet.x * beamLen,
            ey: msg.oy + pellet.y * beamLen,
            ez: msg.oz + pellet.z * beamLen,
          },
          shooter.id,
        );
      }

      if (!bestId || !bestPos) continue;
      const victim = clients.get(bestId);
      if (!victim) continue;
      // Final range backstop against the REWOUND hit point (bestPos), not the
      // victim's live pos — otherwise a fast-moving victim could dodge/eat a hit
      // that was legitimately in range at the rewound render time.
      if (dist(shooter.pos, bestPos) > KILL_MAX_RANGE + 5) continue;
      const damage = bestHeadshot ? stats.headshotDamage : stats.damage;
      const prior = hitsByVictim.get(bestId);
      if (prior) {
        prior.damage += damage;
        prior.headshot = prior.headshot || bestHeadshot;
      } else {
        hitsByVictim.set(bestId, { victim, damage, headshot: bestHeadshot });
      }
      anyHeadshot = anyHeadshot || bestHeadshot;
    }

    if (hitsByVictim.size === 0) {
      recordAim(shooter, false, false); // a miss
      return;
    }
    recordAim(shooter, true, anyHeadshot);
    // Throttle a flagged aimbot: the shot landed but we drop the frag (the stat
    // window keeps decaying, so a legit player who dips back under the threshold
    // un-flags within a window or two).
    if (shooter.aimFlagged) return;

    // Damage first: only a shot that takes the last HP is a frag. The victim
    // gets an authoritative `damage`, the shooter an instant `hit` marker.
    const killed: { victim: ClientRecord; headshot: boolean }[] = [];
    for (const hit of hitsByVictim.values()) {
      const victim = hit.victim;
      // A raised guard eats the shot before any HP is taken. The shooter still
      // gets a hit marker (a blocked one), so the block reads on both screens.
      if (guardBlocks(victim, shooter, now)) {
        sendRaw(shooter.socket, { type: 'hit', damage: 0, headshot: false, killed: false, blocked: true });
        continue;
      }
      victim.hp = Math.max(0, victim.hp - hit.damage);
      sendRaw(victim.socket, {
        type: 'damage',
        hp: victim.hp,
        amount: hit.damage,
        by: shooter.id,
        headshot: hit.headshot,
      });
      sendRaw(shooter.socket, {
        type: 'hit',
        damage: hit.damage,
        headshot: hit.headshot,
        killed: victim.hp <= 0,
        target: victim.id,
        x: victim.pos.x,
        y: victim.pos.y + PLAYER_HEIGHT * 0.75,
        z: victim.pos.z,
      });
      if (victim.hp <= 0) killed.push({ victim, headshot: hit.headshot });
    }
    if (killed.length === 0) return; // chip damage: the fight continues

    scoreKills(shooter, room, killed, now, countsAccuracy(weapon));
  };

  // ── Reload ────────────────────────────────────────────────────────────
  // The magazine is server-owned: a reload refills it at once, but firing stays
  // blocked for the reload window, so the only thing a modified client can do is
  // request a reload it still has to sit through. The window is a hair shorter
  // than the client's so honest shots at the end of a reload are never dropped
  // by network timing.
  const handleReload = (
    shooter: ClientRecord,
    msg: Extract<ClientMessage, { type: 'reload' }>,
  ) => {
    if (!shooter.roomId || shooter.respawnAt > Date.now()) return;
    const room = rooms.get(shooter.roomId);
    if (!room || room.state !== 'active') return;
    const now = Date.now();
    const weapon = weaponById(msg.weapon);
    if (isMeleeWeapon(weapon)) return; // melee has no magazine
    const size = WEAPONS[weapon].mag;
    if (now < shooter.reloadUntilMs) return; // already reloading
    if ((shooter.mags.get(weapon) ?? size) >= size) return; // already full
    shooter.mags.set(weapon, size);
    shooter.reloadUntilMs = now + Math.max(0, WEAPONS[weapon].reload * 1000 - 100);
    shooter.lastActiveMs = now;
  };

  // ── Frags ──────────────────────────────────────────────────────────────
  // A throw is validated like a shot (eye position, aim, no walls in between),
  // then the server runs the SAME deterministic arc the client shows. Damage is
  // applied when the fuse ends; the client never names a blast position.
  const handleThrow = (
    shooter: ClientRecord,
    msg: Extract<ClientMessage, { type: 'throw' }>,
  ) => {
    if (!shooter.roomId || shooter.respawnAt > Date.now()) return;
    const room = rooms.get(shooter.roomId);
    if (!room || room.state !== 'active') return;
    const now = Date.now();
    if (now < room.resumeAt) return;
    // A medkit is used in place, never thrown (see handleHeal).
    const kind = shooter.utility;
    if (kind === 'medkit') return;
    const rechargeMs = FRAG_RECHARGE_S * 1000;
    const sinceThrowMs = now - shooter.lastThrowMs;
    if (sinceThrowMs < rechargeMs - FIRE_RATE_TOLERANCE_MS) {
      flagCheat(shooter, 'frag-rate', `frag ${Math.max(0, Math.round(sinceThrowMs))}ms after the last throw (recharge ${Math.round(rechargeMs)}ms)`);
      return;
    }

    let { dx, dy, dz } = msg;
    const dl = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dl) || dl < 1e-6) return;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    if (![msg.ox, msg.oy, msg.oz].every(Number.isFinite)) return;

    const ex = shooter.pos.x;
    const ey = shooter.pos.y + EYE_HEIGHT;
    const ez = shooter.pos.z;
    const throwEyeOff = Math.hypot(msg.ox - ex, msg.oy - ey, msg.oz - ez);
    if (throwEyeOff > SHOT_ORIGIN_MAX_DIST) {
      flagCheat(shooter, 'shot-origin', `frag thrown from ${throwEyeOff.toFixed(1)}m off the server eye (cap ${SHOT_ORIGIN_MAX_DIST}m)`);
      return;
    }
    const origin = { x: msg.ox, y: msg.oy, z: msg.oz };
    const originDelta = { x: msg.ox - ex, y: msg.oy - ey, z: msg.oz - ez };
    const boxes = mapById(room.mapId).boxes;
    for (const box of boxes) {
      const between = rayBox({ x: ex, y: ey, z: ez }, originDelta, box);
      if (between !== null && between <= 1) return;
    }

    shooter.lastThrowMs = now;
    shooter.lastActiveMs = now;
    // Throwing ends your own spawn protection, same as firing.
    if (shooter.invulnUntilMs > now) shooter.invulnUntilMs = 0;

    // The utility that is actually thrown is the SERVER's copy of slot 4, not
    // the client's claim. Flash and smoke fly the same arc as a frag; only the
    // frag applies damage. Every client runs the same arc and draws the effect.
    const fuseS = kind === 'flash' ? FLASH_FUSE_S : kind === 'smoke' ? SMOKE_FUSE_S : FRAG_FUSE_S;
    const velocity = grenadeVelocity({ x: dx, y: dy, z: dz });
    broadcastRoom(
      room,
      {
        type: 'grenade',
        id: shooter.id,
        ox: origin.x,
        oy: origin.y,
        oz: origin.z,
        vx: velocity.x,
        vy: velocity.y,
        vz: velocity.z,
        fuseMs: fuseS * 1000,
        kind,
      },
      shooter.id,
    );
    if (kind !== 'frag') return; // the blind / cloud itself is client-side

    const blast = grenadeBlast(origin, velocity, FRAG_FUSE_S, boxes);
    setTimeout(() => {
      const liveRoom = rooms.get(room.id);
      if (!liveRoom || liveRoom.state !== 'active') return;
      const blastAt = Date.now();
      const killed: { victim: ClientRecord; headshot: boolean }[] = [];
      for (const id of liveRoom.members) {
        if (id === shooter.id) continue; // no self-damage from your own frag
        const victim = clients.get(id);
        if (!victim) continue;
        if ((liveRoom.mode === 'tdm' || liveRoom.mode === 'ctf') && victim.team != null && victim.team === shooter.team) continue;
        if (victim.invulnUntilMs > blastAt || victim.respawnAt > blastAt) continue;
        if (victim.disconnectedAt > 0) continue;

        const minX = victim.pos.x - PLAYER_RADIUS;
        const maxX = victim.pos.x + PLAYER_RADIUS;
        const minZ = victim.pos.z - PLAYER_RADIUS;
        const maxZ = victim.pos.z + PLAYER_RADIUS;
        const cx = Math.max(minX, Math.min(maxX, blast.x));
        const cy = Math.max(victim.pos.y, Math.min(victim.pos.y + PLAYER_HEIGHT, blast.y));
        const cz = Math.max(minZ, Math.min(maxZ, blast.z));
        const ox = cx - blast.x;
        const oy = cy - blast.y;
        const oz = cz - blast.z;
        const d = Math.hypot(ox, oy, oz);
        if (d > FRAG_RADIUS) continue;

        // Cover eats the blast: a wall between the frag and the body blocks it.
        let blocked = false;
        if (d > 0.05) {
          const ray = { x: ox / d, y: oy / d, z: oz / d };
          for (const box of boxes) {
            const t = rayBox(blast, ray, box);
            if (t !== null && t > 0.05 && t < d - 0.05) {
              blocked = true;
              break;
            }
          }
        }
        if (blocked) continue;

        const falloff = 1 - d / FRAG_RADIUS;
        const damage = Math.round(FRAG_MIN_DAMAGE + (FRAG_MAX_DAMAGE - FRAG_MIN_DAMAGE) * falloff);
        victim.hp = Math.max(0, victim.hp - damage);
        sendRaw(victim.socket, {
          type: 'damage',
          hp: victim.hp,
          amount: damage,
          by: shooter.id,
          headshot: false,
        });
        sendRaw(shooter.socket, {
          type: 'hit',
          damage,
          headshot: false,
          killed: victim.hp <= 0,
          target: victim.id,
          x: victim.pos.x,
          y: victim.pos.y + PLAYER_HEIGHT * 0.75,
          z: victim.pos.z,
        });
        if (victim.hp <= 0) killed.push({ victim, headshot: false });
      }
      if (killed.length > 0) scoreKills(shooter, liveRoom, killed, blastAt, false);
    }, FRAG_FUSE_S * 1000);
  };

  // ── Medkit (slot 4: healing) ─────────────────────────────────────────────
  // Self-heal only, with a recharge, and the server keeps the HP number so a
  // heal can never resurrect a corpse or overshoot PLAYER_MAX_HP.
  const handleHeal = (shooter: ClientRecord) => {
    if (!shooter.roomId || shooter.respawnAt > Date.now()) return;
    const room = rooms.get(shooter.roomId);
    if (!room || room.state !== 'active') return;
    const now = Date.now();
    if (now < room.resumeAt) return;
    if (shooter.utility !== 'medkit') return;
    if (now < shooter.healReadyAt) return;
    if (shooter.disconnectedAt > 0) return;
    if (shooter.hp >= PLAYER_MAX_HP) return; // already full: don't burn the charge
    shooter.hp = Math.min(PLAYER_MAX_HP, shooter.hp + MEDKIT_HEAL);
    shooter.healReadyAt = now + MEDKIT_RECHARGE_S * 1000;
    shooter.lastActiveMs = now;
    sendRaw(shooter.socket, { type: 'heal', hp: shooter.hp });
  };

  // ── Kit (slot 3 / slot 4 choices) + guard state ──────────────────────────
  // The client names its picks; the server validates them against the fixed
  // pools and owns the consequences (a new melee starts with a whole shield and
  // a lowered guard).
  const handleKit = (c: ClientRecord, msg: Extract<ClientMessage, { type: 'kit' }>) => {
    const nextMelee = meleeById(msg.melee);
    if (nextMelee !== c.melee) {
      c.melee = nextMelee;
      c.shieldHits = SHIELD_BREAK_HITS;
      c.guardOn = false;
      c.guardSince = 0;
      c.guardReadyAt = 0;
    }
    c.utility = utilityById(msg.utility);
  };

  const handleGuard = (c: ClientRecord, msg: Extract<ClientMessage, { type: 'guard' }>) => {
    if (!msg.on) {
      c.guardOn = false;
      return;
    }
    if (c.guardOn) return; // already raised: the parry window starts on the raise
    if (c.melee === 'blade') return; // the blade has no guard
    if (c.melee === 'shield' && c.shieldHits <= 0) return; // a broken shield cannot block
    c.guardOn = true;
    c.guardSince = Date.now();
  };

  // ── Trip Mines ────────────────────────────────────────────────────────────
  // A mine is planted where the planter is looking, from the SERVER's own pose
  // (the client sends no coordinates), lands on the highest floor under that
  // spot like the renderer's, and blows when an enemy crosses it. The blast is
  // lethal and credited through scoreKills — the frag path — so killcams, medals,
  // modes and match resolution all come along.
  let trapSeq = 0;
  const handleTrap = (planter: ClientRecord) => {
    if (!planter.roomId || planter.respawnAt > Date.now()) return;
    const room = rooms.get(planter.roomId);
    if (!room || room.state !== 'active') return;
    const now = Date.now();
    if (now < room.resumeAt) return; // warmup / post-match breather
    if (now - planter.lastTrapMs < TRAP_PLANT_COOLDOWN_MS - FIRE_RATE_TOLERANCE_MS) return;

    const boxes = mapById(room.mapId).boxes;
    const x = planter.pos.x - Math.sin(planter.yaw) * TRAP_PLACE_AHEAD;
    const z = planter.pos.z - Math.cos(planter.yaw) * TRAP_PLACE_AHEAD;
    let y = planter.pos.y;
    let floor = -Infinity;
    for (const b of boxes) {
      if (x < b.min.x - 0.1 || x > b.max.x + 0.1 || z < b.min.z - 0.1 || z > b.max.z + 0.1) continue;
      if (b.max.y <= planter.pos.y + 0.4 && b.max.y > floor) floor = b.max.y;
    }
    if (Number.isFinite(floor)) y = floor;

    planter.lastTrapMs = now;
    planter.lastActiveMs = now;
    // Three live at most: the oldest goes to make room, and every client drops
    // its mesh on trap-gone.
    const owned = room.traps.filter((t) => t.owner === planter.id);
    while (owned.length >= TRAP_MAX_LIVE) {
      const oldest = owned.shift();
      if (!oldest) break;
      const i = room.traps.indexOf(oldest);
      if (i >= 0) room.traps.splice(i, 1);
      broadcastRoom(room, { type: 'trap-gone', id: oldest.id });
    }
    trapSeq += 1;
    const trap: TrapState = { id: `t${trapSeq}`, owner: planter.id, x, y, z, armedAt: now + TRAP_ARM_MS };
    room.traps.push(trap);
    broadcastRoom(room, { type: 'trap', id: trap.id, owner: trap.owner, x, y, z });
  };

  // Per-tick trip check. A mine outlives its planter but not their stay in the
  // room, and a wall between the mine and the body blocks the blast.
  const updateTraps = (room: Room, now: number) => {
    if (room.traps.length === 0 || room.state !== 'active' || now < room.resumeAt) return;
    const boxes = mapById(room.mapId).boxes;
    for (let i = room.traps.length - 1; i >= 0; i--) {
      const trap = room.traps[i];
      const owner = clients.get(trap.owner);
      if (!owner || owner.disconnectedAt > 0 || !room.members.has(trap.owner)) {
        room.traps.splice(i, 1);
        broadcastRoom(room, { type: 'trap-gone', id: trap.id });
        continue;
      }
      if (now < trap.armedAt) continue;
      const caught: ClientRecord[] = [];
      for (const id of room.members) {
        if (id === trap.owner) continue; // your own mine never catches you
        const victim = clients.get(id);
        if (!victim || victim.disconnectedAt > 0) continue;
        if (victim.respawnAt > now || victim.invulnUntilMs > now) continue; // killcam / spawn grace
        if ((room.mode === 'tdm' || room.mode === 'ctf') && victim.team != null && victim.team === owner.team) continue;
        // The body's feet cross the mine (the same radius + step height the
        // offline mine uses).
        if (Math.hypot(victim.pos.x - trap.x, victim.pos.z - trap.z) > TRAP_RADIUS) continue;
        if (Math.abs(victim.pos.y - trap.y) > 2.2) continue;
        // Cover eats the blast: a wall between the mine and the chest blocks it.
        const from = { x: trap.x, y: trap.y + 0.15, z: trap.z };
        const dx = victim.pos.x - from.x;
        const dy = victim.pos.y + PLAYER_HEIGHT * 0.5 - from.y;
        const dz = victim.pos.z - from.z;
        const d = Math.hypot(dx, dy, dz);
        let blocked = false;
        if (d > 0.05) {
          const ray = { x: dx / d, y: dy / d, z: dz / d };
          for (const box of boxes) {
            const t = rayBox(from, ray, box);
            if (t !== null && t > 0.05 && t < d - 0.05) {
              blocked = true;
              break;
            }
          }
        }
        if (!blocked) caught.push(victim);
      }
      if (caught.length === 0) continue;
      room.traps.splice(i, 1);
      // Stepping on a mine is a kill, not chip damage — the same lethal blast the
      // offline mine uses, applied by the server for everyone.
      broadcastRoom(room, { type: 'trap-boom', id: trap.id, x: trap.x, y: trap.y, z: trap.z });
      const killed: { victim: ClientRecord; headshot: boolean }[] = [];
      for (const victim of caught) {
        victim.hp = Math.max(0, victim.hp - PLAYER_MAX_HP);
        sendRaw(victim.socket, { type: 'damage', hp: victim.hp, amount: PLAYER_MAX_HP, by: trap.owner, headshot: false });
        sendRaw(owner.socket, {
          type: 'hit',
          damage: PLAYER_MAX_HP,
          headshot: false,
          killed: true,
          target: victim.id,
          x: victim.pos.x,
          y: victim.pos.y + PLAYER_HEIGHT * 0.75,
          z: victim.pos.z,
        });
        killed.push({ victim, headshot: false });
      }
      scoreKills(owner, room, killed, now, false);
      if (room.state !== 'active') return; // the blast ended the match
    }
  };

  // Remove every mine in a room (or just one planter's) and drop the meshes.
  const clearRoomTraps = (room: Room, ownerId?: string) => {
    if (room.traps.length === 0) return;
    const keep: TrapState[] = [];
    for (const trap of room.traps) {
      if (ownerId && trap.owner !== ownerId) {
        keep.push(trap);
        continue;
      }
      broadcastRoom(room, { type: 'trap-gone', id: trap.id });
    }
    room.traps = keep;
  };

  // Out-of-bounds recovery: if a live player has fallen out of the world, snap
  // them to a spawn (counts as a death) and tell only them to reposition.
  const recoverIfOob = (c: ClientRecord, room: Room, now: number) => {
    if (room.state !== 'active') return;
    if (!isOutOfBounds(c.pos, arenaNet(room.mapId))) return;
    // Debounce: stale OOB positions can keep arriving for a few frames after we
    // teleport the client, before its respawn applies — only recover once.
    if (now - c.lastRecoverMs < 1500) return;
    c.lastRecoverMs = now;
    const spawn = pickSpawn(room, c, null);
    c.pos = { ...spawn };
    c.deaths += 1;
    c.mStreak = 0;
    c.hp = PLAYER_MAX_HP;
    c.mags.clear();
    c.lastShotMs.clear(); // per-weapon cooldown clocks start fresh on respawn
    c.reloadUntilMs = 0;
    resetGuard(c);
    c.history.length = 0;
    c.invulnUntilMs = now + SPAWN_INVULN_MS;
    sendRaw(c.socket, { type: 'respawn', x: spawn.x, y: spawn.y, z: spawn.z, reason: 'void' });
  };

  // ── Connection ────────────────────────────────────────────────────────
  wss.on('connection', (socket: WebSocket, req?: UpgradeReq) => {
    const id = genId();
    const now = Date.now();
    // The progression identity (the logged-in account behind the httpOnly
    // `igsession` cookie) rides the WS upgrade on the same origin — we use it to
    // ownership-check cosmetic equips. Guests resolve to '' (defaults only).
    const playerId = accountIdFromCookieHeader(req?.headers?.cookie);
    // The display name is SERVER-AUTHORITATIVE — never taken from the client.
    // A logged-in player gets their account username (moderated at registration,
    // see server/profanity.ts); a guest starts as "Guest" and gets a random
    // per-room handle on join (assignGuestHandle). This is the only name other
    // players ever see, so a modified client can't inject a slur via `name`.
    const account = playerId ? findUserById(playerId) : undefined;
    // A banned account cannot open the game socket at all. The cookie is the
    // only identity here, so clearing it falls back to a guest connection.
    if (account?.isBanned) {
      sendRaw(socket, { type: 'banned', reason: account.banReason || 'banned' });
      socket.close(4003, 'banned');
      return;
    }
    const accountName = account?.username;
    const record: ClientRecord = {
      id,
      socket,
      name: accountName ?? 'Guest',
      roomId: null,
      spectating: null,
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      frags: 0,
      deaths: 0,
      hp: PLAYER_MAX_HP,
      invulnUntilMs: 0,
      respawnAt: 0,
      connectedAt: now,
      lastSeen: now,
      lastActiveMs: now,
      rttMs: 0,
      resumeToken: genToken(),
      disconnectedAt: 0,
      lastRecoverMs: 0,
      lastShotMs: new Map(),
      fireGraceMs: 0,
      fireDrops: 0,
      lastThrowMs: 0,
      melee: 'blade',
      utility: 'frag',
      guardOn: false,
      guardSince: 0,
      guardReadyAt: 0,
      shieldHits: SHIELD_BREAK_HITS,
      healReadyAt: 0,
      mags: new Map(),
      reloadUntilMs: 0,
      lastPosMs: 0,
      lastPosRxMono: 0,
      posCreditMs: 0,
      msgWindowStart: now,
      msgCount: 0,
      roomWindowStart: now,
      roomCount: 0,
      chatWindowStart: now,
      chatCount: 0,
      hat: 'hat.none',
      unusual: 'unusual.none',
      emote: 'emote.cheer',
      nameColor: 'name.default',
      spawnEffect: 'spawn.beam',
      killEffect: DEFAULT_KILL_EFFECT,
      title: 'title.none',
      railColor: DEFAULT_RAIL_COLOR,
      railgunFinish: DEFAULT_RAILGUN_FINISH,
      weapon: 'rail',
      looks: {},
      strangeUids: [],
      lastTauntMs: 0,
      lastCloakMs: 0,
      lastTrapMs: 0,
      voiceOn: false,
      voiceSignalStart: 0,
      voiceSignalCount: 0,
      lastLoadoutMs: 0,
      pendingLoadout: null,
      loadoutTimer: null,
      crosshair: '',
      card: null,
      playerId,
      alive: true,
      ggTier: 0,
      netId: netIdFrom(req),
      admin: !!account?.isAdmin,
      verified: !!account?.isVerified,
      history: [],
      posSamples: [],
      posTl: newPosTimeline(),
      renderPos: { x: 0, y: 0, z: 0, yaw: 0 },
      posGapEma: 0,
      posGapJitterEma: 0,
      aimShots: 0,
      aimHits: 0,
      aimHeadshots: 0,
      aimFlagged: false,
      mShots: 0,
      mHits: 0,
      mKills: 0,
      mKillWeight: 0,
      mVictims: new Map(),
      mHeadshots: 0,
      mStreak: 0,
      mBestStreak: 0,
      mStartedAt: now,
      mSettled: false,
      undeliveredProgression: null,
      team: null,
    };
    // Start from the account's persisted equipment (guests: stock defaults) so
    // even a client that never sends `loadout` is shown correctly.
    if (playerId) {
      try {
        const eq = resolveEquipped(playerId);
        applyLooks(record, eq.looks, eq.strangeUids);
      } catch (err) {
        console.error('[lined] resolveEquipped failed', err);
      }
    }
    clients.set(id, record);
    sendRaw(socket, { type: 'welcome', clientId: id, serverTime: now, resumeToken: record.resumeToken });
    schedulePresence(); // a new socket bumps the online count for everyone in the menu

    socket.on('message', (raw, isBinary) => {
      const ts = Date.now();
      // Inbound message-rate guard (#2): a flood of pos/shoot/list is a cheap
      // DoS. Count per rolling second and close a socket that blows past the cap.
      if (ts - record.msgWindowStart >= MSG_RATE_WINDOW_MS) {
        record.msgWindowStart = ts;
        record.msgCount = 0;
      }
      record.msgCount += 1;
      if (record.msgCount > MSG_RATE_LIMIT) {
        flagCheat(record, 'msg-flood', `${record.msgCount} messages in ${MSG_RATE_WINDOW_MS}ms (cap ${MSG_RATE_LIMIT}) — socket closed`);
        try {
          socket.close();
        } catch {
          // ignore
        }
        return;
      }
      let msg: ClientMessage;
      if (isBinary) {
        // The only binary frame a client sends is the hot 64Hz position update;
        // it crosses the transport seam (see decodeUnreliable above).
        const decoded = decodeUnreliable(raw);
        if (!decoded) return;
        msg = decoded;
      } else {
        try {
          const parsed: unknown = JSON.parse(raw.toString());
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== 'string') return;
          msg = parsed as ClientMessage;
        } catch {
          return;
        }
      }
      if (
        !['pos', 'ping', 'shoot', 'throw', 'voice', 'voice-signal'].includes(msg.type) &&
        !controlHits.allow(record.id, ts)
      )
        return;
      record.lastSeen = ts;
      switch (msg.type) {
        case 'hello':
          // Names are server-authoritative (set on connect from the account, or
          // assigned a random handle on join), so the client's name is ignored.
          break;

        case 'list':
          listers.add(record.id);
          sendRaw(socket, { type: 'rooms', rooms: lobbyRoomList() });
          // Opening the menu: seed the live online list + recent chat, then
          // refresh everyone else (this client's inMatch flag just cleared).
          sendRaw(socket, buildPresence());
          if (chatHistory.length > 0) sendRaw(socket, { type: 'chat-history', messages: chatHistory });
          if (record.playerId) {
            const party = parties.get(partyOf.get(record.playerId) ?? '');
            if (party) sendPartyState(party);
            else sendPartyGone(record.playerId);
            sendPartyInvites(record.playerId);
          }
          schedulePresence();
          break;

        case 'party-create': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const existing = parties.get(partyOf.get(record.playerId) ?? '');
          if (existing) {
            sendPartyState(existing);
            break;
          }
          for (const [id, inv] of partyInvites) {
            if (inv.toId === record.playerId) partyInvites.delete(id);
          }
          sendPartyInvites(record.playerId);
          const party = createParty(record.playerId, record.name);
          sendPartyState(party);
          break;
        }

        case 'party-invite': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const pid = record.playerId;
          const party = parties.get(partyOf.get(pid) ?? '');
          if (!party) {
            sendRaw(socket, { type: 'party-error', reason: 'not_in_party' });
            break;
          }
          if (party.leaderId !== pid) {
            sendRaw(socket, { type: 'party-error', reason: 'not_leader' });
            break;
          }
          const targetName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 20) : '';
          if (!targetName) {
            sendRaw(socket, { type: 'party-error', reason: 'no_such_player' });
            break;
          }
          const target = findAccountByName(targetName.toLowerCase());
          if (!target) {
            sendRaw(socket, { type: 'party-error', reason: 'no_such_player' });
            break;
          }
          if (target.id === pid) {
            sendRaw(socket, { type: 'party-error', reason: 'self' });
            break;
          }
          if (party.members.has(target.id)) {
            sendRaw(socket, { type: 'party-error', reason: 'already_in_party', name: target.username });
            break;
          }
          const isFriend = listFriends(pid).some((f) => f.direction === 'friend' && f.otherId === target.id);
          if (!isFriend) {
            sendRaw(socket, { type: 'party-error', reason: 'not_friend', name: target.username });
            break;
          }
          if (party.members.size >= PARTY_MAX) {
            sendRaw(socket, { type: 'party-error', reason: 'party_full' });
            break;
          }
          if (liveRecordsForAccount(target.id).length === 0) {
            sendRaw(socket, { type: 'party-error', reason: 'offline', name: target.username });
            break;
          }
          for (const [id, inv] of partyInvites) {
            if (inv.partyId === party.id && inv.toId === target.id) partyInvites.delete(id);
          }
          const invite: PartyInvite = {
            id: genToken().slice(0, 16),
            partyId: party.id,
            fromId: pid,
            fromName: record.name,
            toId: target.id,
            expiresAt: Date.now() + PARTY_INVITE_TTL_MS,
          };
          partyInvites.set(invite.id, invite);
          sendPartyInvites(target.id);
          break;
        }

        case 'party-respond': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const pid = record.playerId;
          const inviteId = typeof msg.id === 'string' ? msg.id : '';
          const invite = partyInvites.get(inviteId);
          if (!invite || invite.toId !== pid || invite.expiresAt <= Date.now()) {
            if (invite && invite.toId === pid) partyInvites.delete(inviteId);
            sendPartyInvites(pid);
            sendRaw(socket, { type: 'party-error', reason: 'invite_gone' });
            break;
          }
          const accept = msg.accept === true;
          partyInvites.delete(inviteId);
          if (!accept) {
            sendPartyInvites(pid);
            break;
          }
          if (partyOf.has(pid)) {
            sendPartyInvites(pid);
            sendRaw(socket, { type: 'party-error', reason: 'already_in_party' });
            break;
          }
          const party = parties.get(invite.partyId);
          if (!party) {
            sendPartyInvites(pid);
            sendRaw(socket, { type: 'party-error', reason: 'invite_gone' });
            break;
          }
          if (party.members.size >= PARTY_MAX) {
            sendPartyInvites(pid);
            sendRaw(socket, { type: 'party-error', reason: 'party_full' });
            break;
          }
          for (const [id, inv] of partyInvites) {
            if (inv.toId === pid) partyInvites.delete(id);
          }
          sendPartyInvites(pid);
          const name = findUserById(pid)?.username ?? record.name;
          party.members.set(pid, { accountId: pid, name, joinedAt: Date.now() });
          partyOf.set(pid, party.id);
          sendPartyState(party);
          break;
        }

        case 'party-leave': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const party = parties.get(partyOf.get(record.playerId) ?? '');
          if (!party) {
            sendRaw(socket, { type: 'party-error', reason: 'not_in_party' });
            break;
          }
          removeFromParty(party, record.playerId);
          break;
        }

        case 'party-kick': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const pid = record.playerId;
          const party = parties.get(partyOf.get(pid) ?? '');
          if (!party) {
            sendRaw(socket, { type: 'party-error', reason: 'not_in_party' });
            break;
          }
          if (party.leaderId !== pid) {
            sendRaw(socket, { type: 'party-error', reason: 'not_leader' });
            break;
          }
          const targetName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 20) : '';
          const target = targetName ? findAccountByName(targetName.toLowerCase()) : undefined;
          if (!target) {
            sendRaw(socket, { type: 'party-error', reason: 'no_such_player' });
            break;
          }
          if (target.id === pid) {
            sendRaw(socket, { type: 'party-error', reason: 'self' });
            break;
          }
          if (!party.members.has(target.id)) {
            sendRaw(socket, { type: 'party-error', reason: 'not_in_party', name: target.username });
            break;
          }
          removeFromParty(party, target.id);
          break;
        }

        case 'party-start': {
          if (!record.playerId) {
            sendRaw(socket, { type: 'party-error', reason: 'login_required' });
            break;
          }
          const pid = record.playerId;
          const party = parties.get(partyOf.get(pid) ?? '');
          if (!party) {
            sendRaw(socket, { type: 'party-error', reason: 'not_in_party' });
            break;
          }
          if (party.leaderId !== pid) {
            sendRaw(socket, { type: 'party-error', reason: 'not_leader' });
            break;
          }
          if (party.members.size < 2) {
            sendRaw(socket, { type: 'party-error', reason: 'need_more_players' });
            break;
          }
          const mode: GameMode = msg.mode === 'tdm' || msg.mode === 'duel' ? msg.mode : 'ffa';
          if (mode === 'duel' && party.members.size !== 2) {
            sendRaw(socket, { type: 'party-error', reason: 'bad_mode' });
            break;
          }
          const lobbyRecs = new Map<string, ClientRecord>();
          let notReady: string | null = null;
          for (const m of party.members.values()) {
            const rec = liveRecordsForAccount(m.accountId).find(
              (c) => c.roomId === null && c.spectating === null && listers.has(c.id),
            );
            if (!rec) {
              notReady = m.name;
              break;
            }
            lobbyRecs.set(m.accountId, rec);
          }
          if (notReady) {
            sendRaw(socket, { type: 'party-error', reason: 'member_not_ready', name: notReady });
            break;
          }
          const pool = mapPoolForMode(mode);
          const mapId = pool[Math.floor(Math.random() * pool.length)] ?? DEFAULT_ARENA_ID;
          const capacity = Math.min(modeCapacity(mode), Math.max(4, party.members.size));
          const leaderRec = lobbyRecs.get(pid);
          if (!leaderRec) {
            sendRaw(socket, { type: 'party-error', reason: 'member_not_ready', name: record.name });
            break;
          }
          const room = createRoom({
            name: `${record.name}'s Party`,
            mode,
            mapId,
            isPublic: false,
            capacity,
            hostId: leaderRec.id,
          });
          for (const m of party.members.values()) {
            const rec = lobbyRecs.get(m.accountId);
            if (!rec) continue;
            sendRaw(rec.socket, { type: 'party-match', roomId: room.id, mapId: room.mapId, mode: room.mode });
          }
          break;
        }

        case 'chat': {
          // Three contexts share this message: a player IN A ROOM → match chat
          // (everyone in the match, GMod-style); a SPECTATOR → the watched room's
          // match chat (tagged so players can tell it's an observer); a menu
          // client (lister) → the global lobby chat. Identity is server-
          // authoritative; content is sanitized, length-capped, profanity-
          // filtered, and rate-limited for all. In-room/spectating take priority.
          const inRoom = !!record.roomId;
          const isSpectator = !inRoom && !!record.spectating;
          const inLobby = !inRoom && !isSpectator && listers.has(record.id);
          if (!inRoom && !isSpectator && !inLobby) break;
          const text = sanitizeChat(msg.text);
          if (!text) break;
          // Global lobby chat is accounts-only — anonymous broadcast is the abuse
          // vector. Match chat (playing OR spectating) allows everyone (guests
          // show as their random room handle).
          if (!inRoom && !isSpectator && !record.playerId) {
            sendRaw(socket, { type: 'chat-rejected', reason: 'account' });
            break;
          }
          if (ts - record.chatWindowStart >= CHAT_RATE_WINDOW_MS) {
            record.chatWindowStart = ts;
            record.chatCount = 0;
          }
          record.chatCount += 1;
          if (record.chatCount > CHAT_RATE_LIMIT) {
            flagCheat(
              record,
              'chat-rate',
              `${record.chatCount} chat lines in ${Math.round((ts - record.chatWindowStart) / 1000)}s (cap ${CHAT_RATE_LIMIT})`,
            );
            sendRaw(socket, { type: 'chat-rejected', reason: 'rate' });
            break;
          }
          if (containsProfanity(text)) {
            sendRaw(socket, { type: 'chat-rejected', reason: 'blocked' });
            break;
          }
          const out: ChatBroadcast = {
            type: 'chat',
            id: (chatSeq += 1),
            name: record.name, // server-authoritative (account username or random guest handle)
            text,
            ts,
            admin: record.admin,
            verified: record.verified,
            guest: !record.playerId,
            spectator: isSpectator, // UI shows a "spec" tag on observer lines
          };
          if (inRoom || isSpectator) {
            const room = rooms.get((record.roomId ?? record.spectating)!);
            if (room) broadcastRoom(room, out); // sender included (member or spectator) → sees own line
          } else {
            chatHistory.push(out);
            if (chatHistory.length > CHAT_HISTORY_MAX) chatHistory.shift();
            const payload = JSON.stringify(out);
            for (const lid of listers) {
              const c = clients.get(lid);
              if (c && c.socket.readyState === c.socket.OPEN) sendPayload(c.socket, payload);
            }
          }
          break;
        }

        case 'voice': {
          // Voice chat is room-only (spectators and browsers have no mesh). The
          // client owns the mic; the server tracks membership so peers can find
          // each other, and relays their handshake below. Audio never arrives.
          if (!record.roomId) break;
          const room = rooms.get(record.roomId);
          if (!room) break;
          const on = msg.on === true;
          if (!on) {
            if (record.voiceOn) {
              record.voiceOn = false;
              broadcastRoom(room, { type: 'voice-peer', clientId: record.id, name: record.name, on: false });
            }
            break;
          }
          // The joiner always gets the live roster — also on resume, when the
          // server record may already say voiceOn (a reconnect must re-learn it).
          const voicePeers: { clientId: string; name: string }[] = [];
          for (const id of room.members) {
            if (id === record.id) continue;
            const c = clients.get(id);
            if (c && c.voiceOn && c.disconnectedAt === 0 && c.roomId === room.id) {
              voicePeers.push({ clientId: id, name: c.name });
            }
          }
          const wasOn = record.voiceOn;
          record.voiceOn = true;
          sendRaw(record.socket, { type: 'voice-roster', peers: voicePeers });
          if (!wasOn) {
            broadcastRoom(
              room,
              { type: 'voice-peer', clientId: record.id, name: record.name, on: true },
              record.id,
            );
          }
          break;
        }

        case 'voice-signal': {
          // Relay one WebRTC handshake (offer/answer/ICE) to a peer in the same
          // room that has voice on. Shape + size checked, flood-capped.
          if (!record.roomId) break;
          if (!record.voiceOn) break; // only players in the voice mesh may signal
          const to = typeof msg.to === 'string' ? msg.to : '';
          if (!to || to === record.id) break;
          const target = clients.get(to);
          if (!target || !target.voiceOn || target.roomId !== record.roomId) break;
          const data = msg.data;
          if (!data || typeof data !== 'object') break;
          const kind = (data as { kind?: unknown }).kind;
          if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice') break;
          if (ts - record.voiceSignalStart >= 1_000) {
            record.voiceSignalStart = ts;
            record.voiceSignalCount = 0;
          }
          if (++record.voiceSignalCount > VOICE_SIGNAL_RATE_LIMIT) break;
          let size = 0;
          try {
            size = JSON.stringify(data).length;
          } catch {
            break;
          }
          if (size > VOICE_SIGNAL_MAX_CHARS) break;
          sendRaw(target.socket, { type: 'voice-signal', from: record.id, data });
          break;
        }

        case 'create': {
          rankedQueue.delete(record.id); // creating a room → leave the ranked queue
          if (rooms.size >= 256 || !chargeRoomCreate(record, ts)) {
            sendRaw(socket, { type: 'join-failed', reason: 'rate' });
            break;
          }
          const isPublic = msg.isPublic !== false; // default public
          const mode = parseMode(msg.mode);
          const mapId = typeof msg.mapId === 'string' ? msg.mapId : DEFAULT_ARENA_ID;
          const capacity = clampInt(msg.capacity, 2, DEFAULT_CAPACITY, DEFAULT_CAPACITY);
          const label =
            isPublic ? `${record.name}'s Lobby` : `${record.name}'s Private Match`;
          // Multi-server (docs/MULTI-SERVER.md): a PUBLIC match is placed on a
          // game server when one is registered, and this node tells the browser
          // which hostname to open the match socket on. A private room stays
          // here, because its invite code is only known to this node.
          if (isPublic && canPlaceRooms()) {
            placeRoom({ name: label, mode, mapId, isPublic, capacity }, (placed) => {
              if (placed) {
                sendRaw(socket, {
                  type: 'created',
                  roomId: placed.roomId,
                  mode: placed.mode,
                  mapId: placed.mapId,
                  isPublic,
                  nodeUrl: placed.nodeUrl,
                });
                return;
              }
              const local = createRoom({ name: label, mode, mapId, isPublic, capacity, hostId: record.id });
              sendRaw(socket, {
                type: 'created',
                roomId: local.id,
                mode: local.mode,
                mapId: local.mapId,
                isPublic: local.isPublic,
              });
            });
            break;
          }
          const room = createRoom({
            name: label,
            mode,
            mapId,
            isPublic,
            capacity,
            hostId: record.id,
          });
          sendRaw(socket, {
            type: 'created',
            roomId: room.id,
            mode: room.mode,
            mapId: room.mapId,
            isPublic: room.isPublic,
          });
          break;
        }

        case 'quickmatch': {
          // Find the fullest joinable public room. `mode: 'any'` (the "Play Now"
          // super-queue) matches ANY mode so a small population concentrates
          // instead of fragmenting three ways; otherwise the SAME mode only. A
          // room JUST created (empty during the matched→join handoff) counts as a
          // target too (#9), so two players quick-matching within ~1s land
          // together instead of in two empties.
          const anyMode = msg.mode === 'any';
          const mode = anyMode ? 'ffa' : parseMode(msg.mode); // 'any' creates FFA if nothing's live
          // Multi-server: join the fullest public room on a game server, or ask
          // one to start a new match. Falls through to this node's own rooms and
          // the local create path when no game server answers.
          if (canPlaceRooms()) {
            rankedQueue.delete(record.id);
            const remote = remoteRoomList().find(
              (r) => r.joinable && !!r.nodeUrl && (anyMode || r.mode === mode),
            );
            if (remote?.nodeUrl) {
              sendRaw(socket, {
                type: 'matched',
                roomId: remote.id,
                mapId: remote.mapId,
                mode: parseMode(remote.mode),
                nodeUrl: remote.nodeUrl,
              });
              break;
            }
            if (rooms.size >= 256 || !chargeRoomCreate(record, ts)) {
              sendRaw(socket, { type: 'join-failed', reason: 'rate' });
              break;
            }
            const pool = mapPoolForMode(mode);
            const mapId = pool[Math.floor(Math.random() * pool.length)];
            const label =
              mode === 'duel' ? 'Quick Duel' : mode === 'tdm' ? 'Quick TDM' : 'Quick Match';
            placeRoom({ name: label, mode, mapId, isPublic: true, capacity: modeCapacity(mode) }, (placed) => {
              if (placed) {
                sendRaw(socket, {
                  type: 'matched',
                  roomId: placed.roomId,
                  mapId: placed.mapId,
                  mode: placed.mode,
                  nodeUrl: placed.nodeUrl,
                });
                return;
              }
              const local = createRoom({
                name: label,
                mode,
                mapId,
                isPublic: true,
                capacity: modeCapacity(mode),
                hostId: null,
              });
              sendRaw(socket, { type: 'matched', roomId: local.id, mapId: local.mapId, mode: local.mode });
            });
            break;
          }
          let target: Room | null = null;
          for (const r of rooms.values()) {
            if (!r.isPublic) continue;
            if (!anyMode && r.mode !== mode) continue;
            if (r.members.size >= r.capacity) continue;
            if (r.state !== 'active') continue;
            if (sameAccountMember(r, record)) continue; // this account is already in there (another tab)
            const reserved =
              r.members.size === 0 &&
              !r.wasEverOccupied &&
              ts - r.emptySince < 8_000; // create→join reservation window
            if (r.members.size === 0 && !reserved) continue;
            if (!target || r.members.size > target.members.size) target = r;
          }
          if (!target) {
            if (rooms.size >= 256 || !chargeRoomCreate(record, ts)) {
              sendRaw(socket, { type: 'join-failed', reason: 'rate' });
              break;
            }
            const pool = mapPoolForMode(mode);
            const mapId = pool[Math.floor(Math.random() * pool.length)];
            target = createRoom({
              name: mode === 'duel' ? 'Quick Duel' : mode === 'tdm' ? 'Quick TDM' : 'Quick Match',
              mode,
              mapId,
              isPublic: true,
              capacity: modeCapacity(mode),
              hostId: null,
            });
          }
          rankedQueue.delete(record.id); // chose casual → leave the ranked queue
          sendRaw(socket, { type: 'matched', roomId: target.id, mapId: target.mapId, mode: target.mode });
          break;
        }

        case 'ranked-queue': {
          // Ranked Duel is account-only — a guest has no persistent rating.
          if (!record.playerId) {
            sendRaw(socket, { type: 'ranked-status', state: 'idle', reason: 'account' });
            break;
          }
          if (record.roomId || record.spectating) break; // can't queue mid-match
          // Anti-abuse: one account may hold at most ONE queue slot. Drop any other
          // connection of the same account already queued (a second tab) so a
          // player can never be matched against themselves.
          for (const [qid] of rankedQueue) {
            const qc = clients.get(qid);
            if (qid !== record.id && qc?.playerId === record.playerId) rankedQueue.delete(qid);
          }
          // And can't queue while already playing a ranked match in another tab.
          if (accountInRankedMatch(record.playerId)) {
            sendRaw(socket, { type: 'ranked-status', state: 'idle', reason: 'in-match' });
            break;
          }
          rankedQueue.set(record.id, { rating: getRankedRating(record.playerId), joinedAt: ts });
          sendRaw(socket, { type: 'ranked-status', state: 'searching', size: rankedQueue.size, since: ts });
          break;
        }

        case 'ranked-cancel': {
          rankedQueue.delete(record.id);
          sendRaw(socket, { type: 'ranked-status', state: 'idle' });
          break;
        }

        case 'ranked-rooms': {
          // Live ranked duels available to spectate (the ladder side-panel).
          const list: {
            id: string;
            mapId: string;
            spectators: number;
            players: { name: string; frags: number }[];
          }[] = [];
          for (const r of rooms.values()) {
            if (!r.isRanked || r.members.size === 0 || r.state !== 'active') continue;
            const players: { name: string; frags: number }[] = [];
            for (const mid of r.members) {
              const c = clients.get(mid);
              if (c) players.push({ name: c.name, frags: c.frags });
            }
            list.push({ id: r.id, mapId: r.mapId, spectators: r.spectators.size, players });
          }
          sendRaw(socket, { type: 'ranked-rooms', rooms: list });
          break;
        }

        case 'join': {
          rankedQueue.delete(record.id); // joining a room → leave the ranked queue
          const room = msg.roomId ? rooms.get(msg.roomId) : undefined;
          if (!room) {
            sendRaw(socket, { type: 'join-failed', reason: 'gone' });
            break;
          }
          if (room.tourney && record.playerId !== room.tourney.a && record.playerId !== room.tourney.b) {
            sendRaw(socket, { type: 'join-failed', reason: 'full' });
            break;
          }
          if (handleSameAccount(record, room)) break; // reclaimed own slot, or 'duplicate'
          if (room.members.size >= room.capacity && !room.members.has(record.id)) {
            sendRaw(socket, { type: 'join-failed', reason: 'full' });
            break;
          }
          joinRoom(record, room);
          break;
        }

        case 'spectate': {
          // Watch a live match read-only. No capacity check — full matches are
          // exactly what you can't join but should be able to watch. Spectators
          // never enter members, so they're excluded from snapshots, shots,
          // teams, and votes; they only receive the room's broadcasts + state.
          const room = msg.roomId ? rooms.get(msg.roomId) : undefined;
          if (!room) {
            sendRaw(socket, { type: 'spectate-failed', reason: 'gone' });
            break;
          }
          rankedQueue.delete(record.id); // watching instead → leave the ranked queue
          leaveRoom(record); // can't be a player and a spectator at once
          leaveSpectate(record); // single-spectate invariant
          // If THIS connection was the room's last member, leaveRoom just emptied
          // it (and released any other spectators) — there's nothing live to
          // watch, so refuse rather than freeze on a 0-member room until reap.
          if (room.members.size === 0) {
            sendRaw(socket, { type: 'spectate-failed', reason: 'gone' });
            break;
          }
          listers.delete(record.id);
          record.spectating = room.id;
          room.spectators.add(record.id);
          sendRaw(socket, {
            type: 'spectating',
            roomId: room.id,
            mode: room.mode,
            mapId: room.mapId,
            state: room.state,
          });
          // Ship the current roster immediately so names/cosmetics resolve before
          // the first state frame, and replay an in-progress vote (mirrors join).
          sendRaw(socket, roomMeta(room));
          if (room.state === 'voting' && room.vote) {
            sendRaw(socket, {
              type: 'vote-start',
              options: room.vote.options,
              endsAt: room.vote.endsAt,
              durationMs: MAP_VOTE_DURATION_SEC * 1000,
            });
          }
          broadcastRoomList(); // spectator count changed
          schedulePresence();
          break;
        }

        case 'resume': {
          // A reconnecting client presents its previous resume token to reclaim
          // its in-match slot + score. On miss/expiry, fall back to a fresh join.
          const token = typeof msg.token === 'string' ? msg.token : '';
          let old: ClientRecord | null = null;
          if (token) {
            for (const c of clients.values()) {
              if (c !== record && c.disconnectedAt > 0 && c.resumeToken === token) {
                old = c;
                break;
              }
            }
          }
          if (old && Date.now() - old.disconnectedAt <= RESUME_GRACE_MS && resumeMatch(record, old)) {
            break;
          }
          // No resumable slot → behave like a normal join (or fail).
          const room = msg.roomId ? rooms.get(msg.roomId) : undefined;
          if (!room) {
            sendRaw(socket, { type: 'join-failed', reason: 'gone' });
            break;
          }
          if (room.tourney && record.playerId !== room.tourney.a && record.playerId !== room.tourney.b) {
            sendRaw(socket, { type: 'join-failed', reason: 'full' });
            break;
          }
          if (handleSameAccount(record, room)) break; // reclaimed own slot, or 'duplicate'
          if (room.members.size >= room.capacity && !room.members.has(record.id)) {
            sendRaw(socket, { type: 'join-failed', reason: 'full' });
            break;
          }
          joinRoom(record, room);
          break;
        }

        case 'leave':
          leaveRoom(record);
          leaveSpectate(record); // also covers a spectator stopping watching
          broadcastRoomList(); // refresh players/spectator counts in the lobby
          break;

        case 'vote': {
          if (!record.roomId) break;
          const room = rooms.get(record.roomId);
          if (!room || room.state !== 'voting' || !room.vote) break;
          if (typeof msg.mapId === 'string' && room.vote.options.includes(msg.mapId)) {
            room.vote.votes.set(record.id, msg.mapId);
            broadcastRoom(room, { type: 'vote-update', counts: tallyVotes(room) });
            // Everyone voted → resolve early.
            if (room.vote.votes.size >= room.members.size) resolveVote(room);
          }
          break;
        }

        // Economy v3 loadout: the client names the equipped tokens (instance uids,
        // or `def:<id>` for defaults / entitlements); the server checks ownership
        // and resolves the Looks itself. Guests: stock defaults only.
        case 'loadout': {
          const tokens = Array.isArray(msg.uids) ? (msg.uids as unknown[]).filter((u): u is string => typeof u === 'string') : [];
          if (!record.playerId) break;
          const pid = record.playerId;
          queueLoadout(record, () => resolveTokens(pid, tokens.slice(0, 32)));
          break;
        }

        // Pre-v3 per-slot cosmetic messages: the payload is ignored (ownership is
        // instance-based now) — re-read the account's persisted equipment instead.
        case 'hat':
        case 'unusual':
        case 'emote':
        case 'nameColor':
        case 'spawnEffect':
        case 'killEffect':
        case 'title':
        case 'railColor':
        case 'railgunFinish': {
          if (!record.playerId) break;
          const pid = record.playerId;
          queueLoadout(record, () => resolveEquipped(pid));
          break;
        }

        case 'taunt': {
          // Plays the equipped emote for everyone in the room. Alive players only,
          // 3 s cooldown; the payload carries the emote Look (incl. an unusual effect).
          if (!record.roomId || record.disconnectedAt > 0) break;
          const room = rooms.get(record.roomId);
          if (!room || !room.members.has(record.id) || room.state !== 'active') break;
          if (record.respawnAt > ts) break; // dead / in the killcam
          if (ts - record.lastTauntMs < TAUNT_COOLDOWN_MS) break;
          record.lastTauntMs = ts;
          broadcastRoom(room, { type: 'taunt', id: record.id, look: record.looks.emote ?? { d: 'emote.cheer' } });
          break;
        }

        case 'cloak': {
          // Phantom's cloak. Hiding a body from OTHER players is a client render
          // decision, so the server only relays it — but it owns the limits: a
          // 15 s per-player rate limit and a hard 6 s window, whatever the
          // client asks for. Alive, in an active room, not in the killcam.
          if (!record.roomId || record.disconnectedAt > 0) break;
          const room = rooms.get(record.roomId);
          if (!room || !room.members.has(record.id) || room.state !== 'active') break;
          if (record.respawnAt > ts) break;
          if (ts - record.lastCloakMs < CLOAK_RATE_MS) break;
          const ms = Math.max(0, Math.min(CLOAK_MAX_MS, Number(msg.ms) || 0));
          if (ms <= 0) break;
          record.lastCloakMs = ts;
          broadcastRoom(room, { type: 'cloak', id: record.id, ms });
          break;
        }

        case 'weapon': {
          // The item in this player's hands (gun / melee / utility). It is a
          // render hint for other players, not gameplay state: validate the id
          // and echo it in `meta` so their 3rd-person model follows the swap.
          const id = typeof msg.id === 'string' ? msg.id : '';
          if (HELD_ITEM_IDS.has(id) && id !== record.weapon) {
            record.weapon = id;
            bumpMeta(record);
          }
          break;
        }

        case 'crosshair': {
          // Crosshair as an opaque share-code string (the client encodes/decodes
          // it). Not an unlockable, so no ownership check — just length-cap it.
          // Echoed via meta so a spectator can render the watched player's reticle.
          const next = typeof msg.code === 'string' ? msg.code.slice(0, 200) : '';
          if (next !== record.crosshair) { record.crosshair = next; bumpMeta(record); }
          break;
        }

        case 'card':
          record.card = sanitizeCard(msg.card, record.name, record.looks.card?.d ?? 'card.slate', {
            admin: record.admin,
            verified: record.verified,
            title: resolveTitleText(record.playerId, record.title),
            level: levelFor(record.playerId),
          });
          break;

        case 'pos': {
          if (
            !record.roomId ||
            record.respawnAt > ts ||
            !Number.isFinite(msg.x) ||
            !Number.isFinite(msg.y) ||
            !Number.isFinite(msg.z) ||
            !Number.isFinite(msg.yaw) ||
            Math.abs(msg.x) > POS_MAX_COORD ||
            Math.abs(msg.y) > POS_MAX_COORD ||
            Math.abs(msg.z) > POS_MAX_COORD ||
            Math.abs(msg.yaw) > POS_MAX_ANGLE
          ) {
            break;
          }
          const movementRoom = rooms.get(record.roomId);
          if (!movementRoom || !validPlayerMove(movementRoom.mapId, record.pos, msg)) break;
          // Only a well-formed u32 tick opts into the tick timeline (JSON uploads
          // could otherwise carry negative / huge / fractional ticks).
          const hasTick = msg.tick !== undefined;
          const ticked =
            hasTick && Number.isInteger(msg.tick) && (msg.tick as number) >= 0 && (msg.tick as number) <= 0xffffffff;
          if (hasTick && !ticked) break;
          const flags = Number.isInteger(msg.flags) ? (msg.flags as number) & 0xff : 0;
          const yaw = wrapAngle(msg.yaw);
          {
            const tl = record.posTl;
            const prevPosMs = record.lastPosMs;
            // Movement credit (see POS_SILENT_CREDIT_MS): real time since the
            // previous RECEIVED upload, silence capped. The speed clamp below
            // allows at most this much movement time since the last ACCEPTED pos.
            const mono = performance.now();
            if (record.lastPosRxMono > 0) {
              record.posCreditMs += Math.min(mono - record.lastPosRxMono, POS_SILENT_CREDIT_MS);
            }
            record.lastPosRxMono = mono;
            // Elapsed movement time for the clamp. Tick-stamped uploads use the
            // sender's SIM dt, bounded by the credit + POS_DT_SLACK_MS (the old
            // receive-time dt read a flush of several ticks landing ~1ms apart as
            // 100+ m/s and DROPPED legitimate movement); legacy uploads use the credit.
            let clampMs = record.posCreditMs;
            let simMs = ts;
            let hold: PosSample | null = null;
            if (ticked) {
              const tick = msg.tick as number;
              simMs = tick * TICK_MS;
              const lead = simMs - mono;
              if (tl.lastTick >= 0) {
                if (tick <= tl.lastTick) break; // stale/duplicate (a reordered datagram)
                const creep = ((mono - tl.lastMono) / 1000) * POS_LEAD_CREEP_PER_S;
                if (lead > tl.leadBase + creep + POS_LEAD_SLACK_MS) {
                  // Sim clock ahead of real time: drop — unless it persists, which
                  // is a genuine shift (see POS_LEAD_RESEED_REJECTS), not a hack.
                  tl.leadRejects += 1;
                  if (tl.leadRejects < POS_LEAD_RESEED_REJECTS) break;
                  tl.leadBase = lead;
                  tl.leadRejects = 0;
                  // (the re-seed upload's clamp gets the real-time credit only)
                } else {
                  tl.leadRejects = 0;
                  tl.leadBase = Math.max(tl.leadBase, Math.min(lead, tl.leadBase + creep));
                  clampMs = Math.min((tick - tl.lastTick) * TICK_MS, record.posCreditMs + POS_DT_SLACK_MS);
                }
                // The sender skipped uploads because nothing changed (or its sim
                // froze): hold the last pose up to the tick before this one
                // instead of gliding across the gap.
                const last = record.posSamples[record.posSamples.length - 1];
                if ((flags & POS_FLAG_HOLD) !== 0 && tick - tl.lastTick > 1 && last) {
                  hold = { t: simMs - TICK_MS, x: last.x, y: last.y, z: last.z, yaw: last.yaw };
                }
              } else {
                // First tick-stamped upload of this timeline: seed the baseline
                // (the clamp uses the real-time credit).
                tl.leadBase = lead;
                tl.leadRejects = 0;
              }
            }
            // Speed clamp (#3): reject implausible teleports/speedhacks — these
            // positions feed both the snapshot broadcast and lag-comp rewind, so
            // a spoof would poison what every other player sees + shoots.
            // Respawns already assign the new position server-side, so every
            // upload is bounded, including the first and those after a respawn.
            {
              if (prevPosMs === 0) clampMs = Math.max(clampMs, POS_SILENT_CREDIT_MS);
              const horiz = Math.hypot(msg.x - record.pos.x, msg.z - record.pos.z);
              const vert = Math.abs(msg.y - record.pos.y);
              const dtSec = Math.max(clampMs, 1) / 1000;
              // Clamp BOTH axes — vertical was previously untrusted, letting a
              // client fly/noclip straight up (moving its hitbox + snapshot).
              const hSpeed = horiz / dtSec;
              const vSpeed = vert / dtSec;
              if (hSpeed > MAX_MOVE_SPEED || vSpeed > MAX_VERTICAL_SPEED) {
                flagCheat(
                  record,
                  'move-speed',
                  `${hSpeed.toFixed(0)} m/s across, ${vSpeed.toFixed(0)} m/s vertical over ${Math.round(dtSec * 1000)}ms (caps ${MAX_MOVE_SPEED}/${MAX_VERTICAL_SPEED})`,
                );
                break; // drop, keep last good pos (credit keeps accruing)
              }
            }
            record.posCreditMs = 0;
            record.lastPosMs = ts;
            if (ticked) {
              tl.lastTick = msg.tick as number;
              tl.lastArrival = ts;
              tl.lastMono = mono;
              noteLateness(tl, ts, ts - simMs);
            }
            // Count real movement as activity (resets the AFK timer; pings don't),
            // and break spawn invuln — protection lasts only while you hold still.
            const moved = Math.hypot(msg.x - record.pos.x, msg.z - record.pos.z);
            if (moved > 0.1) {
              record.lastActiveMs = ts;
              if (record.invulnUntilMs > ts) record.invulnUntilMs = 0;
              // Legacy uploads: track this sender's arrival cadence ONLY while
              // moving (idle-dedup heartbeats would otherwise inflate the gap).
              // Drives their adaptive resample lag at snapshot time.
              if (!ticked && prevPosMs > 0) {
                const gap = ts - prevPosMs;
                if (gap > 0 && gap < 500) {
                  record.posGapEma =
                    record.posGapEma === 0 ? gap : record.posGapEma + (gap - record.posGapEma) * 0.1;
                  record.posGapJitterEma += (Math.abs(gap - record.posGapEma) - record.posGapJitterEma) * 0.1;
                }
              }
            }
            record.pos.x = msg.x;
            record.pos.y = msg.y;
            record.pos.z = msg.z;
            record.yaw = yaw;
            if (typeof msg.pitch === 'number' && Number.isFinite(msg.pitch)) {
              record.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, msg.pitch));
            }
            // Buffer the sample (sim- or receive-time stamped) so the snapshot
            // tick can resample to a consistent instant (see POS_LAG_MS / TICK_MS).
            if (hold) record.posSamples.push(hold);
            record.posSamples.push({ t: simMs, x: msg.x, y: msg.y, z: msg.z, yaw });
            const sCut = simMs - (ticked ? POS_TICK_SAMPLE_WINDOW_MS : POS_SAMPLE_WINDOW_MS);
            while (record.posSamples.length > 2 && record.posSamples[0].t < sCut) {
              record.posSamples.shift();
            }
            // (Lag-comp history is sampled — from the RESAMPLED pos — on the snapshot tick.)
            const room = rooms.get(record.roomId);
            if (room) recoverIfOob(record, room, ts);
          }
          break;
        }

        case 'ping':
          if (typeof msg.rtt === 'number' && msg.rtt >= 0 && msg.rtt < 2000) {
            record.rttMs = msg.rtt; // client-measured ping, echoed in snapshots
          }
          sendRaw(socket, { type: 'pong', ts: msg.ts, serverTime: Date.now() });
          break;

        case 'shoot':
          handleShoot(record, msg);
          break;

        case 'throw':
          handleThrow(record, msg);
          break;

        case 'reload':
          handleReload(record, msg);
          break;

        case 'kit':
          handleKit(record, msg);
          break;

        case 'guard':
          handleGuard(record, msg);
          break;

        case 'heal':
          handleHeal(record);
          break;

        case 'trap':
          handleTrap(record);
          break;

        default:
          break;
      }
    });

    socket.on('close', () => handleDisconnect(record));
    socket.on('error', () => handleDisconnect(record));
  });

  const tallyVotes = (room: Room): Record<string, number> => {
    const counts: Record<string, number> = {};
    if (!room.vote) return counts;
    for (const opt of room.vote.options) counts[opt] = 0;
    for (const choice of room.vote.votes.values()) {
      counts[choice] = (counts[choice] ?? 0) + 1;
    }
    return counts;
  };

  // ── Timers ────────────────────────────────────────────────────────────
  let snapshotDiagLastTick = 0;
  let snapshotDiagStarted = Date.now();
  let snapshotDiagTicks = 0;
  let snapshotDiagTickGapTotal = 0;
  let snapshotDiagTickGapMax = 0;
  let snapshotDiagFrames = 0;
  let snapshotDiagBytes = 0;
  let snapshotDiagBufferedMax = 0;
  let snapshotDiagSkipped = 0;

  // Always-on event-loop health gauge (vs NETCODE_DIAG which is opt-in + log-only).
  // The 64Hz tick is the canary: ANY synchronous stall on the shared event loop —
  // a slow better-sqlite3 query, a GC pause, host CPU steal/throttling on the
  // platform — delays the NEXT tick, and with it every player's pong, which is
  // exactly the "all players' ping spiked at once" symptom. Measuring how late
  // each tick fires surfaces that class of problem regardless of its source.
  // Surfaced via liveCounts() → /api/live so it can be read without a redeploy.
  const TICK_INTERVAL_MS = 1000 / SNAPSHOT_HZ;
  // Room → last time the 1 Hz scoreboard stats were pushed (see the tick).
  const lastScoreAt = new WeakMap<Room, number>();
  let lastTickAt = 0;
  let loopLagEmaMs = 0; // smoothed recent lag (~150ms time constant)
  let loopLagMaxMs = 0; // peak lag over a rolling ≤30s window
  let loopLagMaxResetAt = 0;
  let loopLagWarnAt = 0;

  const snapshotTimer = setInterval(() => {
    const now = Date.now();
    const tickDtMs = lastTickAt > 0 ? Math.min(100, now - lastTickAt) : TICK_INTERVAL_MS;
    if (lastTickAt > 0) {
      const lag = Math.max(0, now - lastTickAt - TICK_INTERVAL_MS);
      loopLagEmaMs += (lag - loopLagEmaMs) * 0.1;
      if (now - loopLagMaxResetAt > 30_000) {
        loopLagMaxMs = 0;
        loopLagMaxResetAt = now;
      }
      if (lag > loopLagMaxMs) loopLagMaxMs = lag;
      if (lag >= 50 && now - loopLagWarnAt > 2_000) {
        loopLagWarnAt = now;
        console.warn(
          `[loop-lag] tick fired ${Math.round(lag)}ms late (event loop stalled) — clients:${clients.size} rooms:${rooms.size}`,
        );
      }
    }
    lastTickAt = now;
    if (NETCODE_DIAG) {
      if (snapshotDiagLastTick > 0) {
        const gap = now - snapshotDiagLastTick;
        snapshotDiagTickGapTotal += gap;
        snapshotDiagTickGapMax = Math.max(snapshotDiagTickGapMax, gap);
      }
      snapshotDiagLastTick = now;
      snapshotDiagTicks += 1;
    }
    for (const room of rooms.values()) {
      if (room.members.size === 0) continue;
      // Rolling match capture for anti-cheat review. Sampled here because this
      // tick already holds the authoritative, resampled pose each client is
      // about to be shown — so the replay is what the players saw, not what any
      // one client claims.
      const replay = room.replay ?? (room.replay = new RoomReplay());
      const replayActors: ReplayActorInput[] = [];
      const replayPoses: Record<string, ReplayPose> = Object.create(null);
      // Record each member's pose into the lag-comp history AT SNAPSHOT TIME (not
      // at pos-receive time). Clients interpolate remotes by snapshot timestamp,
      // so stamping history on the same timeline makes a rewind reconstruct the
      // exact position the shooter saw — hits land where you aimed regardless of
      // the target's ping (a high-ping target is no longer harder to hit).
      for (const id of room.members) {
        const c = clients.get(id);
        if (!c || c.disconnectedAt > 0) continue;
        // Resample to a consistent instant (anti-alias). The SAME resampled pos
        // is what the snapshot sends AND what the lag-comp history records, so a
        // viewer's render and the server's rewind agree exactly. Falls back to
        // the raw latest pos until a sample buffer exists (just-joined / respawn).
        // PER-PLAYER lag: buffer a bursty sender enough to stay interpolating
        // (smooth) instead of holding-then-jumping; clean senders get the floor.
        let sp: PosSample | null;
        if (c.posTl.lastTick >= 0) {
          // Tick-stamped sender: play their own sim timeline back at a bounded-
          // rate playout offset (see TICK_MS / playoutSimTime).
          sp = sampleAtTick(c.posSamples, playoutSimTime(c.posTl, now, tickDtMs), extrapScratch);
        } else {
          const lag = Math.max(
            POS_LAG_MS,
            Math.min(POS_LAG_MAX_MS, c.posGapEma + POS_LAG_JITTER_K * c.posGapJitterEma),
          );
          sp = sampleAt(c.posSamples, now - lag);
        }
        if (sp) {
          c.renderPos.x = sp.x; c.renderPos.y = sp.y; c.renderPos.z = sp.z; c.renderPos.yaw = sp.yaw;
        } else {
          c.renderPos.x = c.pos.x; c.renderPos.y = c.pos.y; c.renderPos.z = c.pos.z; c.renderPos.yaw = c.yaw;
        }
        // Snap the outgoing position to the wire grid BEFORE recording history.
        // The browser decodes these exact values, so lag-comp rewinds to the
        // same pose the shooter rendered (render == rewind stays intact).
        c.renderPos.x = quantizeStateCoord(c.renderPos.x);
        c.renderPos.y = quantizeStateCoord(c.renderPos.y);
        c.renderPos.z = quantizeStateCoord(c.renderPos.z);
        c.history.push({ t: now, x: c.renderPos.x, y: c.renderPos.y, z: c.renderPos.z });
        replayActors.push({
          id: c.id,
          name: c.name,
          hat: c.hat,
          unusual: c.unusual,
          nameColor: c.nameColor,
          team: c.team,
        });
        replayPoses[c.id] = {
          x: c.renderPos.x,
          y: c.renderPos.y,
          z: c.renderPos.z,
          yaw: c.renderPos.yaw,
          pitch: c.pitch,
          visible: c.respawnAt <= now,
        };
        const cutoff = now - HISTORY_MS;
        while (c.history.length > 2 && c.history[0].t < cutoff) c.history.shift();
      }
      replay.sample(now, replayActors, replayPoses);
      // Encode the snapshot ONCE as a binary frame and fan it out (vs JSON per
      // tick). ~3× smaller and no JSON.parse on the client's hot path.
      const snap = roomSnapshot(room, now);
      const buf = encodeState(snap.t, snap.players as unknown as BinStatePlayer[], snap.resumeAt ?? 0);
      if (NETCODE_DIAG) {
        snapshotDiagFrames += 1;
        snapshotDiagBytes += buf.byteLength;
      }
      for (const id of room.members) {
        const c = clients.get(id);
        if (c) sendUnreliable(c, buf);
      }
      // Spectators get the same state frames (they observe but don't appear in
      // the snapshot, since they're not in members).
      for (const id of room.spectators) {
        const c = clients.get(id);
        if (c) sendUnreliable(c, buf);
      }
      // Trip Mines: arming, trigger and blast on the authoritative tick.
      updateTraps(room, now);
      // CTF flag pickups / returns / captures run on the authoritative tick.
      if (room.mode === 'ctf' && updateCtf(room, now)) continue;
      // Per-player score stats (accuracy / best streak / headshots) at 1 Hz.
      // They change slowly and the results scoreboard is the only reader, so
      // they ride their own channel instead of widening every 64 Hz state frame.
      if (now - (lastScoreAt.get(room) ?? 0) >= 1000) {
        lastScoreAt.set(room, now);
        const players: {
          id: ClientId;
          bestStreak: number;
          headshots: number;
          accuracy: number | null;
        }[] = [];
        for (const id of room.members) {
          const c = clients.get(id);
          if (!c || c.disconnectedAt > 0) continue;
          players.push({
            id: c.id,
            bestStreak: c.mBestStreak,
            headshots: c.mHeadshots,
            accuracy: c.mShots > 0 ? Math.round((c.mHits / c.mShots) * 100) : null,
          });
        }
        if (players.length > 0) broadcastRoom(room, { type: 'scoreboard', players });
        // Mode rules (CTF flags/scores, LMS alive count, Gun Game tiers) at 1 Hz.
        if (room.mode === 'ctf' || room.mode === 'lms' || room.mode === 'gungame') {
          broadcastModeState(room);
        }
      }
    }
    if (NETCODE_DIAG && now - snapshotDiagStarted >= NETCODE_DIAG_INTERVAL_MS) {
      console.log('[netcode-diag]', JSON.stringify({
        elapsedMs: now - snapshotDiagStarted,
        rooms: rooms.size,
        clients: clients.size,
        tickHz: Number((snapshotDiagTicks * 1000 / (now - snapshotDiagStarted)).toFixed(1)),
        tickGapMeanMs: Number((snapshotDiagTickGapTotal / Math.max(1, snapshotDiagTicks - 1)).toFixed(1)),
        tickGapMaxMs: snapshotDiagTickGapMax,
        frameBytesMean: Math.round(snapshotDiagBytes / Math.max(1, snapshotDiagFrames)),
        socketBufferedMax: snapshotDiagBufferedMax,
        snapshotsSkipped: snapshotDiagSkipped,
      }));
      snapshotDiagStarted = now;
      snapshotDiagTicks = 0;
      snapshotDiagTickGapTotal = 0;
      snapshotDiagTickGapMax = 0;
      snapshotDiagFrames = 0;
      snapshotDiagBytes = 0;
      snapshotDiagBufferedMax = 0;
      snapshotDiagSkipped = 0;
    }
  }, 1000 / SNAPSHOT_HZ);

  const voteTimer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.state === 'voting' && room.vote && now >= room.vote.endsAt) {
        resolveVote(room);
      }
    }
  }, 250);

  // Ranked matchmaking: pair the closest-rated waiters (oldest waiter first), the
  // acceptable rating gap widening the longer they've waited so a lone outlier
  // still gets a game. The ONLY hard block is same-account (you can't be matched
  // against your own second tab); everything else — including two accounts on one
  // office IP — is allowed to match freely. Match-fixing is neutralized by the
  // diminishing-Elo-vs-repeat-opponent rule in endRankedMatch, not by blocking
  // matches. Pairs spawn a private ranked room — both clients are 'matched' in.
  const rankedTimer = setInterval(() => {
    const now = Date.now();
    // Prune stale entries (socket gone, or the client moved into a match/spectate).
    for (const [id] of rankedQueue) {
      const c = clients.get(id);
      if (!c || c.socket.readyState !== c.socket.OPEN || c.roomId || c.spectating || !c.playerId) {
        rankedQueue.delete(id);
      }
    }
    let guard = 0;
    let progressed = true;
    while (progressed && rankedQueue.size >= 2 && guard++ < 64) {
      progressed = false;
      const waiting = [...rankedQueue.entries()].sort((a, b) => a[1].joinedAt - b[1].joinedAt);
      // Pair the oldest waiter that has an eligible partner (only same-account is
      // skipped). An oldest waiter with no eligible partner just waits while
      // others can still match.
      for (let wi = 0; wi < waiting.length && !progressed; wi++) {
        const [aId, a] = waiting[wi];
        const ca = clients.get(aId);
        if (!ca) {
          rankedQueue.delete(aId);
          progressed = true;
          break;
        }
        let bestId: ClientId | null = null;
        let bestGap = Infinity;
        for (let j = 0; j < waiting.length; j++) {
          if (j === wi) continue;
          const [cid, cv] = waiting[j];
          const cc = clients.get(cid);
          if (!cc) continue;
          if (cc.playerId === ca.playerId) continue; // same account (two tabs) — never self-match
          const gap = Math.abs(cv.rating - a.rating);
          if (gap < bestGap) {
            bestGap = gap;
            bestId = cid;
          }
        }
        if (!bestId) continue; // this waiter has no eligible partner yet — try the next
        const allowedGap = 150 + ((now - a.joinedAt) / 1000) * 75; // ~75 elo/sec wider
        if (bestGap > allowedGap) continue; // closest eligible still too far — keep waiting
        const cb = clients.get(bestId);
        rankedQueue.delete(aId);
        rankedQueue.delete(bestId);
        progressed = true;
        if (!cb) break;
        const pool = mapPoolForMode('duel');
        const mapId = pool[Math.floor(Math.random() * pool.length)] ?? DEFAULT_ARENA_ID;
        const room = createRoom({
          name: 'Ranked Duel',
          mode: 'duel',
          mapId,
          isPublic: false,
          capacity: 2,
          hostId: null,
          isRanked: true,
        });
        sendRaw(ca.socket, { type: 'matched', roomId: room.id, mapId: room.mapId, mode: 'duel', ranked: true });
        sendRaw(cb.socket, { type: 'matched', roomId: room.id, mapId: room.mapId, mode: 'duel', ranked: true });
      }
    }
  }, 1500);

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    // Drop stale clients (socket dead) and AFK players (alive socket but no real
    // input in a while — pings alone keep `lastSeen` fresh but not `lastActiveMs`,
    // so an idle client used to hold a slot, e.g. blocking a 2-cap duel room).
    for (const [id, c] of clients) {
      // Dropped-but-held for a possible resume: reap once the grace expires
      // (skip the stale/AFK paths — its socket is already gone).
      if (c.disconnectedAt > 0) {
        if (now - c.disconnectedAt > RESUME_GRACE_MS) {
          leaveRoom(c);
          leaveSpectate(c);
          listers.delete(id);
          clients.delete(id);
        }
        continue;
      }
      const stale = now - c.lastSeen > STALE_CLIENT_TIMEOUT_MS;
      const afk = c.roomId != null && now - c.lastActiveMs > AFK_TIMEOUT_MS;
      if (stale || afk) {
        try {
          if (afk && !stale) sendRaw(c.socket, { type: 'error', message: 'Kicked for inactivity' });
          c.socket.close();
        } catch {
          // ignore
        }
        leaveRoom(c);
        leaveSpectate(c); // a stale spectator socket must also leave room.spectators
        listers.delete(id);
        clients.delete(id);
      }
    }
    // Reap rooms that have been empty past the grace window. A room that has
    // never been joined (a private invite waiting for its first player) gets a
    // much longer grace so sharing a code over chat doesn't race a 30s reap (#16).
    for (const [rid, room] of rooms) {
      if (room.members.size !== 0 || room.emptySince <= 0) continue;
      // Long grace ONLY for never-occupied PRIVATE invite rooms (a shared code
      // waiting for a slow join). Public/quickmatch rooms that nobody joined are
      // phantoms — reap them on the short window so spam can't pile them up.
      const grace =
        !room.wasEverOccupied && !room.isPublic ? FRESH_ROOM_GRACE_MS : EMPTY_ROOM_GRACE_MS;
      if (now - room.emptySince > grace) {
        if (room.spectators.size > 0) endSpectators(room); // release stragglers before delete
        rooms.delete(rid);
      }
    }
    // Catch-all so the menu's online list reflects in-match joins/leaves and any
    // reaped sockets even on paths that don't call schedulePresence() directly.
    broadcastPresence();
  }, 5000);

  const roomPublishTimer = setInterval(publishRooms, 5000);

  snapshotTimer.unref?.();
  voteTimer.unref?.();
  rankedTimer.unref?.();
  tourneyTimer.unref?.();
  sweepTimer.unref?.();
  roomPublishTimer.unref?.();

  // The admin console's live-match controls (see AdminLiveMatch above): list
  // occupied rooms, drop one player, or end a whole match. `error` with
  // code 'staff' tells that client to leave the match with a clear message (the
  // game client maps it to its join-failed overlay).
  matchControl = {
    list() {
      return [...rooms.values()]
        .filter((r) => r.members.size > 0)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((r) => ({
          id: r.id,
          name: r.name,
          mode: r.mode,
          mapId: r.mapId,
          isPublic: r.isPublic,
          isRanked: r.isRanked,
          state: r.state,
          capacity: r.capacity,
          spectators: r.spectators.size,
          createdAt: r.createdAt,
          matchStartAt: r.matchStartAt,
          players: [...r.members].flatMap((id) => {
            const c = clients.get(id);
            if (!c) return [];
            return [
              {
                clientId: c.id,
                name: c.name,
                playerId: c.playerId,
                kills: c.frags,
                deaths: c.deaths,
                team: c.team,
                connected: c.disconnectedAt === 0,
              },
            ];
          }),
        }));
    },
    kick(roomId, clientId) {
      const room = rooms.get(roomId);
      const c = room?.members.has(clientId) ? clients.get(clientId) : undefined;
      if (!room || !c) return 'not_found';
      sendRaw(c.socket, { type: 'error', code: 'staff', message: 'A staff member removed you from the match.' });
      c.resumeToken = ''; // a kick must not hand the slot back on reconnect
      leaveRoom(c);
      return 'ok';
    },
    end(roomId) {
      const room = rooms.get(roomId);
      if (!room) return 'not_found';
      for (const id of [...room.members]) {
        const c = clients.get(id);
        if (!c) {
          room.members.delete(id);
          continue;
        }
        sendRaw(c.socket, { type: 'error', code: 'staff', message: 'A staff member ended this match.' });
        c.resumeToken = '';
        leaveRoom(c);
      }
      endSpectators(room);
      rooms.delete(room.id);
      broadcastRoomList();
      schedulePresence();
      return 'ok';
    },
    update(roomId, patch) {
      const room = rooms.get(roomId);
      if (!room) return { ok: false, error: 'not_found' };
      if (patch.capacity !== undefined) {
        const maxCap = modeCapacity(room.mode);
        const cap =
          room.mode === 'duel' || room.isRanked
            ? 2
            : clampInt(patch.capacity, 2, maxCap, maxCap);
        if (cap < room.members.size) return { ok: false, error: 'bad_capacity' };
        room.capacity = cap;
      }
      if (patch.isPublic !== undefined) room.isPublic = patch.isPublic;
      if (patch.mapId && patch.mapId !== room.mapId) {
        if (!mapPoolForMode(room.mode).includes(patch.mapId)) {
          return { ok: false, error: 'bad_map' };
        }
        // Reuse the vote reset: new map, cleared traps/replay, fresh scores and
        // a per-client respawn, so nobody keeps an old-map position.
        room.vote = { options: [patch.mapId], votes: new Map(), endsAt: 0, winnerId: null, winnerTeam: null };
        resolveVote(room);
      } else {
        broadcastRoomList();
      }
      return { ok: true };
    },
  };

  // Live counts for the lobby/landing "N playing now" social-proof readout, plus
  // a read-only presence lookup for the friends API (which lobby an account is
  // sitting in right now — only ever exposed to that account's friends).
  return {
    liveCounts() {
      let inMatch = 0;
      for (const c of clients.values()) if (c.roomId) inMatch++;
      let activeRooms = 0;
      for (const r of rooms.values()) if (r.members.size > 0) activeRooms++;
      return {
        online: clients.size,
        inMatch,
        rooms: activeRooms,
        loopLagMs: Math.round(loopLagEmaMs), // smoothed event-loop lag
        loopLagMaxMs: Math.round(loopLagMaxMs), // peak lag, rolling ≤30s window
      };
    },
    accountPresence(accountId: string): {
      inMatch: boolean;
      roomId: string | null;
      mapId: string | null;
      joinable: boolean;
    } | null {
      if (!accountId) return null;
      for (const c of clients.values()) {
        if (c.playerId !== accountId || c.disconnectedAt > 0) continue;
        if (c.roomId) {
          const r = rooms.get(c.roomId);
          if (!r) return { inMatch: true, roomId: null, mapId: null, joinable: false };
          return {
            inMatch: true,
            roomId: r.id,
            mapId: r.mapId,
            joinable: r.members.size < r.capacity,
          };
        }
        return { inMatch: c.spectating != null, roomId: null, mapId: null, joinable: false };
      }
      return null;
    },
  };
}
