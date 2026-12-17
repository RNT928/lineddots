import type { AbilityHud, CharacterId } from './characters';
import type { StoryHud } from './story/types';
import type { GameMode, GunLoadout, LoadoutSlot, MeleeId, UtilityId, WeaponId } from './constants';

export type Vec3 = { x: number; y: number; z: number };

export type AABB = { min: Vec3; max: Vec3 };

export type EntityId = string;

export type InputState = {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  jumpPressed: boolean;
  dash: boolean;
  dashPressed: boolean;
  crouch: boolean; // held → slide (ground, while moving)
  crouchPressed: boolean; // edge
  boost: boolean;
  boostPressed: boolean;
  ability: boolean; // RMB held — the equipped character's ability (boost too)
  abilityPressed: boolean; // edge
  guard: boolean; // held guard key — the slot-3 katana parry / shield block
  fire: boolean;
  firePressed: boolean;
  fireHeld: boolean;
  zoom: boolean; // held → narrow FOV
  use: boolean; // held → plant / defuse the spike (bomb mode)
  scoreboard: boolean;
  chatPressed: boolean; // edge: the chat key was just pressed (open the composer)
  yawDelta: number;
  pitchDelta: number;
};

export type BotState = {
  id: EntityId;
  name: string;
  pos: Vec3;
  alive: boolean;
  respawnTimer: number;
};

export type Medal =
  | 'first-blood'
  | 'headshot'
  | 'mid-air'
  | 'double-kill'
  | 'multi-kill'
  | 'ultra-kill'
  | 'monster-kill'
  | 'killing-spree'
  | 'rampage'
  | 'dominating'
  | 'unstoppable'
  | 'godlike'
  | 'comeback';

export type MedalTier = 'multi' | 'streak' | 'special';

export type PlayerScore = {
  id: EntityId;
  name: string;
  isLocal: boolean;
  frags: number;
  deaths: number;
  bestStreak: number;
  currentStreak: number;
  // Accuracy as a percent (0..100), or null when unknown (e.g. remote players —
  // the server doesn't report their shot counts).
  accuracy: number | null;
  // Team index (0 = red, 1 = blue) in TDM; null in FFA/Duel.
  team?: number | null;
  // Equipped cosmetics, used to render this player on the end-of-match podium.
  // Known for the local player + (online) remotes; absent for offline bots.
  hat?: string;
  emote?: string;
  // Equipped title flair text ('' / undefined = none). Shown under the name on
  // the scoreboard; broadcast for online players, local for the player themself.
  title?: string;
  // Equipped nameplate-colour cosmetic id (e.g. 'name.gold'); tints the scoreboard name.
  nameColor?: string;
  // Round-trip ping (ms) for online players; undefined for bots / offline.
  ping?: number;
  // Headshot frags this match (online: server-authoritative 1 Hz stats; local /
  // bots: tracked client-side). Omitted when unknown.
  headshots?: number;
  // Account moderation flags (online only): staff badge + verified blue check.
  admin?: boolean;
  verified?: boolean;
  // True for a socket with no account (server-authoritative online only).
  guest?: boolean;
};

// Duel HUD: round number + each side's round wins.
export type KillfeedEntry = {
  id: number;
  killer: string;
  killerLocal: boolean;
  victim: string;
  weapon: 'rail';
  special: 'mid-air' | 'headshot' | null;
  remaining: number;
  total: number;
};

export type ToastEntry = {
  id: number;
  medal: Medal;
  title: string;
  subtitle?: string;
  tier: MedalTier;
  remaining: number;
  total: number;
};

// One line in the in-game chat log. Identity is server-authoritative; `at` is a
// Date.now() stamp used purely for the idle fade-out when the composer is closed.
export type ChatLine = {
  id: number;
  name: string;
  text: string;
  admin: boolean;
  verified: boolean;
  guest: boolean;
  at: number;
};

export type BannerState = {
  id: number;
  tier: MedalTier;
  title: string;
  subtitle?: string;
  remaining: number;
  total: number;
};

export type HitMarker = {
  id: number;
  kind: 'hit' | 'kill' | 'headshot';
  remaining: number;
  total: number;
};

// Floating damage counter: how much HP YOUR hits took off an enemy. It pops at
// the hit point on the enemy (screen fractions x/y). Repeated hits on the same
// target add into one counter ("10 DMG" → "20 DMG"); a spread or blast that
// touches several targets keeps its summed total in one popup.
export type HitDamage = {
  id: number;
  amount: number;
  headshot: boolean;
  kill: boolean;
  targetId: string | null; // victim the counter is stacking on (null = several)
  x: number; // 0..1 across the HUD
  y: number; // 0..1 down the HUD
  remaining: number;
  total: number;
};

// "Gibbed <victim>" floating text when YOU score a kill.
export type KillConfirm = {
  id: number;
  victimName: string;
  headshot: boolean;
  remaining: number;
  total: number;
};

// Brief full-screen confirmation pulse when YOU score a kill (edge vignette, so
// it never covers the crosshair). Tinted amber for headshots, cyan otherwise.
export type KillFlash = {
  id: number;
  headshot: boolean;
  remaining: number;
  total: number;
};

// Killcam state when YOU are dead. While non-null, the camera is locked
// onto the killer and the player's input is ignored — clears when the
// timer runs out and gameplay resumes from the new spawn.
// A player's "card" shown on kill (Valorant-style kill banner): card graphic +
// level + the player's chosen career stats. Built client-side from the profile.
export type CardPayload = {
  name: string;
  level: number;
  style: string; // card cosmetic id
  stats: { label: string; value: string }[]; // up to 3
  title?: string; // equipped title flair text ('' = none); ownership-checked server-side
  verified?: boolean; // blue verified check (server-set from the account)
  admin?: boolean; // staff badge (server-set from the account)
};

// Authoritative rules state for the special online modes (CTF / LMS / Gun Game),
// pushed on its own 1 Hz channel. Null outside those modes.
// Bomb Defusal's local rules state (offline, 5v5 vs bots). Null outside the
// mode. `score` is [attackers, defenders] round wins.
export type BombPhase = 'freeze' | 'live' | 'planted' | 'roundOver';
export type BombHud = {
  phase: BombPhase;
  round: number; // 1-based
  score: [number, number]; // [attackers, defenders]
  toWin: number;
  timer: number; // seconds: round clock, or the spike fuse once planted
  planted: boolean;
  site: string | null; // planted site, else the site you are standing in
  youCarry: boolean;
  spikeDropped: boolean;
  prompt: 'plant' | 'defuse' | null; // hold-to-use available right now
  progress: number; // 0..1 of the current hold (plant or defuse)
  message: string | null;
  youDead: boolean;
  attacker: boolean; // your side
};

export type ModeState = {
  mode: string;
  ctf?: {
    scores: [number, number];
    toWin: number;
    flags: Array<{
      team: number;
      state: 'base' | 'carried' | 'dropped';
      carrierId: string | null;
      x: number;
      y: number;
      z: number;
    }>;
  };
  lms?: { alive: number; aliveIds: string[] };
  gungame?: { tiers: Record<string, number>; toWin: number };
};

export type KillcamState = {
  killerId: string;
  killerName: string;
  deathPos: Vec3;
  remaining: number;
  total: number;
  killerCard?: CardPayload; // the killer's playercard (shown on the death screen)
  // What the killer was holding (from their equipped Looks): the gun with its
  // qualities and their finisher — shown on the killcam card when known.
  killerKit?: { weapon: string; weaponKills?: number; finisher: string };
};

export type NetStatus = 'off' | 'idle' | 'connecting' | 'open' | 'closed' | 'error';

// End-of-match map vote (multiplayer). While non-null the pointer is released
// and the vote overlay is shown; the countdown self-ticks off `endsAtClient`
// (already converted to the local Date.now() clock).
export type MapVoteState = {
  options: string[]; // mapIds on the ballot
  endsAtClient: number; // Date.now()-domain deadline
  durationMs: number;
  counts: Record<string, number>; // mapId → votes
  myVote: string | null;
};

// "Play of the Match" cinematic state. While non-null the end-of-match replay
// is playing in the live 3D scene (camera taken over by the ReplayPlayer) and
// the results/podium/vote overlays are suppressed in React until it clears.
export type PomState = {
  // Sequence: slow-mo of the final blow → VICTORY/DEFEAT card → Play of the Match.
  phase: 'finale' | 'verdict' | 'potg';
  won: boolean; // drives the VICTORY/DEFEAT card
  star: string; // star player's name
  label: string; // headline, e.g. "TRIPLE KILL"
  subLabel?: string; // e.g. "3 KILLS"
  remaining: number; // seconds left in the clip (drives the auto-advance bar)
  total: number; // clip duration in seconds
  // Bumps each time the POV star scores a kill during the replay, so the overlay
  // can flash a hit-marker (clarifies what's happening). `hitHeadshot` colours it.
  hitId: number;
  hitHeadshot: boolean;
  // The star's kills in this clip: the overlay shows one tick per kill, lit as
  // each one lands (hitId counts the landed ones).
  killTotal?: number;
  // The star's own crosshair (share-code; '' = draw the viewer's): online players echo theirs.
  crosshairCode?: string;
  // The star's setup for the Play of the Match title card (from their recorded Looks).
  kit?: {
    weapon: string;
    weaponKills?: number;
    finisher: string;
    title: string;
    cardBg: string;
    cardAccent: string;
    nameColor: string;
  };
};

// Live net diagnostics for the in-match debug overlay (toggle). Read-only — used
// to SEE the cause of jitter in real play (TCP stalls vs clock vs render), which
// localhost can't reproduce.
export type NetDebugStats = {
  rttMs: number; // round-trip ping
  interpDelayMs: number; // current interpolation buffer delay
  snapHz: number; // measured snapshot arrival rate
  snapJitterMs: number; // arrival-interval jitter (high = bursty/TCP stalls)
  extrapPct: number; // % of frames extrapolating (the TCP head-of-line tell)
  bufferMs: number; // headroom: newest snapshot time − renderT (− = underrunning)
  clockDriftMs: number; // clock-offset wander (high = render-clock jitter)
  transport: 'ws' | 'wt'; // reliable WS today; 'wt' once datagrams are wired
  peers: number;
};

export type VoiceHud = {
  enabled: boolean; // voice chat is on (mic open, push-to-talk armed)
  supported: boolean; // the browser exposes WebRTC + getUserMedia
  talking: boolean; // transmitting right now (PTT held, not muted)
  muted: boolean;
  error: 'denied' | 'unavailable' | 'failed' | null;
  peers: { id: string; name: string; speaking: boolean; connected: boolean }[];
};

export type HudState = {
  frags: number;
  health: number;
  maxHealth: number;
  weapon: WeaponId; // the active slot's hitscan (blade included)
  slot: LoadoutSlot; // which of the four loadout slots is out
  loadout: GunLoadout; // all four slots (for the 1-4 readout)
  melee: MeleeId; // the slot-3 item this life
  utility: UtilityId; // the slot-4 item this life
  guardOn: boolean; // the katana parry / riot-shield block is raised
  shieldHits: number; // shield durability left (0 = broken for this life)
  blind: number; // 0..1 flashbang white-out still on the screen
  utilityCharges: number; // slot-4 uses ready (0 or 1)
  utilityRecharge: number; // 0..1 toward the next use
  blockedFlash: number; // id of the last blocked hit (0 = none)
  // 0..1 how far into the ADS zoom the camera is, and only while the sniper is
  // the gun in hand. The HUD draws the scope overlay from it; cosmetic only.
  zoom: number;
  fragCharges: number; // frags left this life (0 or 1)
  fragRecharge: number; // 0..1 toward the next frag
  railCooldown: number;
  railCooldownTotal: number; // seconds a shot locks the rail for (shorter in Flick)
  // Seconds of cooldown left per loadout slot. Every weapon cools down on its
  // own clock, so switching slots never inherits another weapon's wait.
  slotCooldowns: Record<LoadoutSlot, number>;
  // The active gun's magazine, and the reload in progress (0 / false for melee).
  ammo: number;
  magSize: number;
  reloading: boolean;
  reloadProgress: number; // 0..1 through the reload; 0 when not reloading
  dashCooldown: number;
  airJumpsLeft: number;
  boostReady: boolean; // a boostable surface is in range under the crosshair
  character: CharacterId; // the picked character (and so the RMB ability)
  ability: AbilityHud; // the ability's cooldown / open window, for the HUD pip
  locked: boolean;
  currentStreak: number;
  bestStreak: number;
  fps: number;
  scores: PlayerScore[];
  killfeed: KillfeedEntry[];
  toasts: ToastEntry[];
  banner: BannerState | null;
  // Current arena id (MAPS id), the server's join/spectate acknowledgement for
  // an online match, and the event id of the latest post-vote map switch
  // (0 = none) — the loading screen + scoreboard key off these.
  mapId: string;
  netJoined: boolean;
  mapSwitchId: number;
  hitMarker: HitMarker | null;
  hitDamage: HitDamage | null;
  killConfirm: KillConfirm | null;
  killFlash: KillFlash | null;
  damageFlash: number; // 0..1 red "you were hit" vignette intensity (decays)
  killcam: KillcamState | null;
  taunting: boolean; // the 3rd-person taunt camera is out (centre prints stand down)
  showScoreboard: boolean;
  matchOver: { won: boolean } | null; // non-null freezes the match → results screen
  netStatus: NetStatus;
  netPeers: number;
  practice: boolean; // online + alone: local practice bots are in the arena
  netRttMs: number; // round-trip time to the game server (0 when offline)
  warmupMsLeft: number; // ms left in the match-start "get ready" warmup; 0 when live
  localInvulnMs: number; // remaining server-tracked invuln; 0 when killable
  vote: MapVoteState | null; // non-null → end-of-match map vote in progress
  // Active game mode (offline defaults to 'ffa').
  mode: GameMode;
  localTeam: number | null; // your team index in TDM; null otherwise
  // TDM team frag totals [red, blue]; null outside TDM.
  teamScores: [number, number] | null;
  // CTF/LMS/Gun Game rules state (flags, alive list, tiers) from the server.
  modeState: ModeState | null;
  // Bomb Defusal round/objective state (offline 5v5); null outside the mode.
  bomb: BombHud | null;
  // LMS: you are out for the rest of the round (no respawn until the next match).
  eliminated: boolean;
  // Gun Game: your tier (1-based once you have a frag) for the HUD ladder line.
  localGgTier: number;
  // Training-range live stats; null outside the training range.
  training: TrainingHud | null;
  // Single-player campaign mission state; null outside story mode.
  story: StoryHud | null;
  // Play of the Match cinematic; non-null → replay playing, results deferred.
  pom: PomState | null;
  // In-game chat: the composer's open state + the recent message log.
  chat: { open: boolean; lines: ChatLine[] };
  // In-match voice chat: mic state + the players currently in the voice mesh.
  voice: VoiceHud;
  // Net-debug overlay stats when toggled on (F3); null when hidden.
  netDebug: NetDebugStats | null;
  // Spectator HUD: who you're watching + the roster you can cycle through, and
  // the watched player's crosshair (share-code). null when not spectating.
  spectator: SpectatorHud | null;
};

export type SpectatorHud = {
  watchingId: string | null; // the player currently in view (null = none available yet)
  watchingName: string;
  index: number; // 1-based position in `players` (0 when none)
  count: number; // number of watchable players
  players: { id: string; name: string }[]; // ordered switch list
  crosshairCode: string; // watched player's crosshair share-code ('' = default)
  freecam: boolean; // the detached spectator camera is flying
};

export type TrainingHud = {
  // Free-practice stats (only count while no challenge runs).
  shots: number;
  hits: number;
  destroyed: number;
  streak: number;
  bestStreak: number;
  accuracy: number; // 0..1
  elapsed: number; // seconds
  challenge: TrainingChallengeHud | null; // a challenge counting down / running
  result: TrainingResultHud | null; // the last finished run (cleared after a few seconds)
  notice: string | null; // short-lived line: "Left the firing line — cancelled"
  pop: TrainingPopHud | null; // the last target kill (popup under the crosshair)
};

// A target kill: "+1" plus the reaction time (Flick) or HEADSHOT, and the
// current streak. A new key per kill restarts the popup's CSS animation.
export type TrainingPopHud = {
  key: number;
  label: string; // "+1", "HEADSHOT", "+2" (a rail through two)
  ms: number | null; // Flick: time from the target popping up to the kill
  streak: number; // kills in a row without a miss
  headshot: boolean;
};

export type TrainingChallengeId = 'flick' | 'strafers' | 'course' | 'gauntlet';

export type TrainingChallengeHud = {
  id: TrainingChallengeId;
  name: string;
  kind: 'aim' | 'race';
  phase: 'countdown' | 'running';
  countdown: number; // whole seconds left before GO (3, 2, 1)
  time: number; // aim: seconds left; race: seconds elapsed (tenths)
  hits: number; // targets destroyed (a rail through two counts two)
  shots: number;
  landed: number; // shots that hit at least one target (accuracy = landed / shots)
  gate: number; // race: gates passed
  gates: number;
  split: number | null; // race: seconds vs your best at the last gate (− = ahead)
  targetsLeft: number | null; // gauntlet: targets still standing
  missed: number | null; // flick: targets that timed out before you hit them
  streak: number; // aim: kills in a row without a miss
  best: number | null; // your best score (hits, or seconds for races)
};

export type TrainingResultHud = {
  key: number; // changes per result (animation key)
  id: TrainingChallengeId;
  name: string;
  kind: 'aim' | 'race';
  score: number; // hits, or total seconds for races
  hits: number;
  shots: number;
  landed: number;
  penalty: number; // seconds added (Gauntlet)
  avgMs: number | null; // flick: mean reaction time over the run's kills
  missed: number | null; // flick: targets that timed out
  bestStreak: number; // aim: longest run of kills without a miss
  best: number | null; // best BEFORE this run
  newBest: boolean;
};
