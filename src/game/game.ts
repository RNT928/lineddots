import * as ENG from '@lined/engine';
import type { ProgressionResp } from '../app-types';
import { SoundManager, type AnnouncerPackId, type SoundClipName } from './audio';
import {
  BotManager,
  loadBotModel,
  pickFreeSpot,
  pickSpawnPoint,
  type Bot,
  type BotFireIntent,
  type BotModel,
  type BotTarget,
} from './bots';
import {
  BANNER_DURATION_SEC,
  BOT_HEADSHOT_THRESHOLD,
  BOT_HEIGHT,
  DEFAULT_BOT_DIFFICULTY,
  DEFAULT_FOV,
  DEFAULT_ZOOM_FOV,
  MIN_ZOOM_FOV,
  MAX_ZOOM_FOV,
  VIEWMODEL_BASE,
  VIEWMODEL_SCALE,
  SCOPE_HIDE_AT,
  SCOPE_POSE,
  EYE_HEIGHT,
  HIT_MARKER_KILL_DURATION_SEC,
  HIT_DAMAGE_DURATION_SEC,
  HIT_DAMAGE_STACK_SEC,
  MAX_FOV,
  MIN_FOV,
  KILL_CONFIRM_DURATION_SEC,
  KILLCAM_DURATION_SEC,
  KILLFEED_DURATION_SEC,
  LOCAL_RESPAWN_INVULN_SEC,
  LOCAL_WARMUP_SEC,
  MATCH_FRAG_LIMIT,
  MAX_KILLFEED_ENTRIES,
  MAX_TOASTS,
  NUM_BOTS,
  WEEKLY_CHALLENGE_FRAG_LIMIT,
  WEEKLY_CHALLENGE_MAP,
  PITCH_LIMIT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  KILL_FLASH_DURATION_SEC,
  SLIDE_EYE_DIP,
  PLAYER_MAX_HP,
  WEAPONS,
  DEFAULT_LOADOUT,
  FRAG_FUSE_S,
  FRAG_MAX_DAMAGE,
  FRAG_MIN_DAMAGE,
  FRAG_RADIUS,
  FRAG_RECHARGE_S,
  GUARD_CONE_DEG,
  KATANA_PARRY_GAP_MS,
  SHIELD_BREAK_HITS,
  GL_MAX_DAMAGE,
  GL_MIN_DAMAGE,
  GL_RADIUS,
  FLARE_MAX_DAMAGE,
  FLARE_MIN_DAMAGE,
  FLARE_RADIUS,
  FLARE_BURN_S,
  isLobbedGun,
  lobbedSpec,
  MEDKIT_HEAL,
  MEDKIT_RECHARGE_S,
  FLASH_FUSE_S,
  FLASH_RADIUS,
  FLASH_BLIND_S,
  SMOKE_FUSE_S,
  SMOKE_RADIUS,
  SMOKE_DURATION_S,
  isMeleeWeapon,
  ROCKET_MAX_DAMAGE,
  ROCKET_MIN_DAMAGE,
  ROCKET_RADIUS,
  ROCKET_SPEED,
  gunGameWeapon,
  loadoutSlotWeapon,
  normalizeLoadout,
  shotgunDirections,
  type GunId,
  type GunLoadout,
  type LoadoutSlot,
  type WeaponId,
  RAIL_COOLDOWN,
  RAIL_HELIX_COLOR,
  RAIL_RANGE,
  SHAKE_DEATH,
  SHAKE_FIRE,
  SHAKE_KILL,
  SHAKE_MAX,
  TICK_DT,
  TOAST_DURATION_SEC,
  TEAM_COLORS,
  TDM_FRIEND_COLOR,
  TDM_FRAG_LIMIT,
  DUEL_FRAG_LIMIT,
  RANKED_DUEL_FRAG_LIMIT,
  type BotDifficulty,
  type GameMode,
  type KeybindAction,
} from './constants';
import { EffectsManager, prewarmFx } from './effects';
import { prewarmGuns } from './gun/prewarm';
import { prewarmPodiumTextures } from './podium-textures';
import { setRailBeamsReduced, type RailBeamMode } from './fx/rail-beam';
import {
  characterById,
  characterDef,
  DEFAULT_CHARACTER,
  TRAP_ARM_MS,
  TRAP_MAX_LIVE,
  TRAP_PLACE_AHEAD,
  TRAP_RADIUS,
  type AbilityHud,
  type CharacterId,
} from './characters';
import { TrainingRange, type TrainingTeleport } from './training';
import { TRAINING_LAYOUT } from './maps/training';
import { InputManager } from './input';
import type { TouchButtonAction } from './touch-input';
import { buildMapMesh, DEFAULT_MAP, MAPS, mapById, rayAabb, setMapBuildQuality, type ArenaMap } from './map';
import { BANNER_MEDALS, MEDAL_LABELS, MedalTracker, medalSting } from './medals';
import { sessionMapTheme } from './arena-map-data';
import { BombDirector, type BombCombatant } from './bot-bomb';
import {
  BOMB_DEFUSE_RADIUS,
  BOMB_DEFUSE_TIME,
  BOMB_FREEZE_TIME,
  BOMB_PICKUP_RADIUS,
  BOMB_PLANT_TIME,
  BOMB_ROUNDS_TO_WIN,
  BOMB_ROUND_END_TIME,
  BOMB_ROUND_TIME,
  BOMB_SPIKE_TIME,
  BOMB_STILL_SPEED,
  BOMB_TEAM_ATTACK,
  BOMB_TEAM_DEFEND,
  BOMB_TEAM_SIZE,
  bombMapFor,
  siteAt,
  type BombMapData,
  type BombSite,
} from './bomb';
import { FOOTSTEP_STRIDE, MotionTracker } from './sfx/motion-tracker';
import { floorBelow, setCharacterFxQuality, setGibFloorProbe } from './character/gibs';
import { CharacterOutline, OutlineStyle } from './character/outline';
import type { Character } from './character/character';
import {
  DEFAULT_KILL_EFFECT,
  DEFAULT_RAIL_COLOR,
  DEFAULT_HAT,
  DEFAULT_UNUSUAL,
  DEFAULT_EMOTE,
  DEFAULT_RAILGUN_FINISH,
  DEFAULT_NAME_COLOR,
  DEFAULT_SPAWN_EFFECT,
  DEFAULT_TITLE,
  isKillEffectStyle,
  isRailColor,
  isRailgunFinish,
  isHat,
  isUnusual,
  isEmote,
  isNameColor,
  isSpawnEffect,
  isTitle,
  railColorById,
  railgunFinishById,
  spawnEffectById,
  killEffectById,
  SPAWN_EFFECTS,
  KILL_EFFECTS,
  titleById,
  type KillEffectStyle,
} from './cosmetics';
import { NetClient, type KillEvent, type ChatMessage, type RankedResult } from './net';
import { Player } from './player';
import { RemotePlayer } from './remote-player';
import { applyFinishLook, asV3, emoteKindOfLook, kitInfo, loadoutTokens } from './look-runtime';
import { makeReplaySfx } from './replay-audio';
import { emoteClip, type AnyEmoteKind } from './emotes';
import type { ItemSlot, Loadout, Look } from './items/types';
import {
  MatchRecorder,
  ReplayPlayer,
  buildReplayActor,
  type ReplayPose,
  type HighlightClip,
  type ReplayOptions,
} from './replay';
import { encodeReplay } from './replay-codec';

// End-of-match cinematic: how the final-blow slow-mo is paced before the PotG.
const FINALE_TIME_SCALE = 0.5; // play the final blow at half speed
const FINALE_FREEZE_SEC = 1.9; // then hold on the frozen frame: the VICTORY/DEFEAT beat

// Killcam: a third-person showcase of the player who got you — full body at
// medium range (hat, face, back gear, unusual, gun all in shot), from a slightly
// low angle, on a slow arc that starts on the side you died from (so it frames
// what the old fixed cam did: them, facing you) and dollies in a touch. Driven
// by the killcam's own clock, so it is frame-rate independent.
const KILLCAM_DIST_FROM = 3.9; // metres from the killer's focus point at the start…
const KILLCAM_DIST_TO = 3.35; // …easing in to this by the end
const KILLCAM_ARC = 0.9; // radians swept across the killcam (centred on your side)
const KILLCAM_FOCUS_Y = 1.05; // look at this height above their feet (chest: head-to-toe fits)
const KILLCAM_CAM_Y = 0.7; // lens height above their feet (below the focus → low angle)
const KILLCAM_WALL_MARGIN = 0.3; // sphere-sweep radius: the lens stays this far off walls
const KILLCAM_FOV = 58; // tighter than gameplay FOV → a portrait, not a wide shot

// Spectator freecam flight: base speed in m/s, the dash-key multiplier, and how
// far past the arena bounds the camera may go.
const FREECAM_SPEED = 11;
const FREECAM_BOOST = 3;
const FREECAM_MARGIN = 30;

// Play-of-the-Match replay bodies (one per player): pre-built one at a time in
// live play every REPLAY_WARM_SEC and reused across the cinematic's segments, so
// match end never builds a crowd of characters on one frame.
const REPLAY_ACTOR_POOL_MAX = 16;
const REPLAY_WARM_SEC = 0.5;
// First-person guns parked for reuse (yours + replay stars' custom models).
const VM_SPARES_MAX = 3;

// One stage of the end-of-match cinematic (slow-mo finale, then Play of Match).
type ReplaySegment = { kind: 'finale' | 'potg'; clip: HighlightClip; opts: ReplayOptions };
import {
  PostFxPipeline,
  applyMapShadowFlags,
  createCamera,
  createRenderer,
  createScene,
  SHADOW_TUNING,
  type PostFxOptions,
} from './renderer';
import { buildRailgun, setRailgunReducedEffects, type RailgunModel } from './weapon-model';
import { buildWeaponModel } from './gun/weapon-models';
import { buildItemViewmodel, type ItemViewmodel } from './item-model';
import { grenadePath, grenadeVelocity, GRENADE_RADIUS, type GrenadeVec } from './grenade';
import { POS_FLAG_HOLD } from './netcodec';
import { liveViewmodelMuzzle, localRail } from './fx/rail-state';
import { ViewmodelMotion } from './viewmodel-motion';
import type {
  AABB,
  BannerState,
  BombHud,
  BombPhase,
  CardPayload,
  ChatLine,
  HitDamage,
  HitMarker,
  HudState,
  VoiceHud,
  KillConfirm,
  KillFlash,
  KillcamState,
  KillfeedEntry,
  MapVoteState,
  Vec3,
  Medal,
  PlayerScore,
  PomState,
  SpectatorHud,
  ToastEntry,
} from './types';
import { Railgun, type RailTarget } from './weapon';
import { StoryRun } from './story/run';
import type { StoryLevel } from './story/types';
import { VoiceChat } from './voice';

export type HudListener = (state: HudState) => void;

// Reported to the client when a match ends (frag limit) or the player leaves.
export type MatchResult = {
  won: boolean;
  kills: number;
  deaths: number;
  bestStreak: number;
  headshots: number;
  shotsFired: number;
  shotsHit: number;
};
export type MatchEndListener = (result: MatchResult) => void;

// Multiplayer-only lifecycle signals the client surfaces outside the HUD
// (e.g. "couldn't join — lobby is gone/full" → bounce back to the menu). Map
// changes are shown in-game via a HUD banner, not through this channel.
export type NetMatchEvent =
  | { type: 'join-failed'; reason: string }
  | { type: 'spectate-ended' } // the watched match ended / room reaped → leave to lobby
  | { type: 'ranked-result'; result: RankedResult; won: boolean } // ranked match over → show overlay
  | { type: 'progression'; progression: ProgressionResp }; // server-recorded rewards for this online match
export type NetMatchListener = (ev: NetMatchEvent) => void;

const PLAYER_NAME_DEFAULT = 'You';
// Practice bots that fill an online room while you're alone in it (FFA/TDM
// maps; a duel arena gets one).
const PRACTICE_BOT_COUNT = 3;
// Stream our position at the sim-tick rate (64Hz) rather than the 32Hz snapshot
// rate. The server samples whatever pos it last received when it builds each
// 32Hz snapshot; if we only send at 32Hz those two unsynchronized clocks beat
// against each other, so the captured sample is anywhere from 0–31ms stale and
// the staleness wobbles snapshot-to-snapshot. Remote viewers interpolate
// assuming an even 31.25ms spacing, so that wobble reads as velocity jitter —
// the worse the faster you strafe. Sending every tick keeps the server's
// sample ≤~16ms fresh, halving the aliasing. Idle frames are deduped below so
// this isn't a bandwidth regression when nobody's moving.
const POS_SEND_HZ = 64;
// Heartbeat a position even when we haven't moved, so the server's activity /
// AFK bookkeeping and any late joiner stay current. Well under the snapshot
// rate, so idle players cost almost nothing on the wire.
const POS_HEARTBEAT_MS = 250;
// Below these deltas a frame counts as "not moved" and the pos send is skipped
// (subject to the heartbeat). Tight enough that real movement always sends.
const POS_EPSILON = 1e-3; // metres
const YAW_EPSILON = 5e-4; // radians
// A single sim tick can move the local player at most ~0.8m (max speed × TICK_DT).
// A render-frame delta above this is a teleport (respawn / vote reset / OOB
// recovery), so we snap the camera instead of gliding the interpolation across it.
const LOCAL_RENDER_TELEPORT_M = 2;

const MEDAL_VOICE: Partial<Record<Medal, SoundClipName>> = {
  'first-blood':   'first-blood',
  'double-kill':   'double-kill',
  'multi-kill':    'triple-kill',
  'ultra-kill':    'quad-kill',
  'monster-kill':  'penta-kill',
  'killing-spree': 'killing-spree',
  'rampage':       'rampage',
  'dominating':    'dominating',
  'unstoppable':   'unstoppable',
  'godlike':       'godlike',
  'headshot':      'headshot',
  'mid-air':       'humiliation',
  'comeback':      'comeback',
};

// A single kill can earn several medals at once (e.g. a headshot that's also a
// double kill and a killing spree). To avoid overlapping announcer lines + a
// banner that flickers to whichever medal happened to be last, we pick ONE
// "headline" — the most significant — to drive the banner + the announcer voice;
// the rest still show as stacked toasts. Higher number = more headline-worthy.
// Deploy/encouragement announcer line on respawn: min seconds between lines + the
// chance one fires when off cooldown (kept sparse — you respawn a lot in lined).
const SPAWN_LINE_COOLDOWN_SEC = 18;
const SPAWN_LINE_CHANCE = 0.55;

const MEDAL_PRIORITY: Record<Medal, number> = {
  'godlike':       95,
  'unstoppable':   85,
  'monster-kill':  80,
  'dominating':    75,
  'ultra-kill':    70,
  'rampage':       65,
  'multi-kill':    60,
  'comeback':      55,
  'killing-spree': 50,
  'double-kill':   40,
  'first-blood':   30,
  'headshot':      20,
  'mid-air':       15,
};

// Taunt camera: a third-person orbit around your own body for one emote loop.
const TAUNT_ORBIT_RADIUS = 1.3; // metres (kept short so it can't scout around cover)
const TAUNT_MAX_SWING = 1.15; // rad either side of straight-behind: no full rear view
const TAUNT_ORBIT_RISE = 0.55; // camera height above the body centre
const TAUNT_ORBIT_SPEED = 0.9; // rad/s of the sweep phase (eased in)
const TAUNT_OUT_SEC = 0.45; // the camera returns to your eyes over the last stretch
const TAUNT_COOLDOWN_MS = 3000;
const TAUNT_WALL_MARGIN = 0.35; // keep the camera this far off any wall
type TauntState = {
  kind: AnyEmoteKind;
  look: Look | undefined;
  t: number;
  dur: number;
  blend: number; // 0 = your eyes, 1 = full orbit
  orbit: number; // radians travelled round the body
  dist: number; // smoothed, wall-clamped orbit distance
  cancelled: boolean; // jumped out: movement is yours again, the camera is returning
};

// Nameplate line-of-sight gate (fairness): recheck interval and the body
// heights (m above the feet) sampled — knees, chest, head.
const LOS_RECHECK_MS = 100;
const LOS_SAMPLE_HEIGHTS = [0.5, 1.1, 1.7] as const;

// Nearby-combatant fade (visual only): a body inside the outer radius fades
// toward MIN opacity at the inner radius, so a combatant standing on the camera
// can't wall off the view. Fully opaque again past the outer radius.
const NEAR_FADE_INNER_M = 0.55;
const NEAR_FADE_OUTER_M = 2.3;
const NEAR_FADE_MIN_ALPHA = 0.12;

export class Game {
  private renderer: ENG.WebGLRenderer;
  private scene: ENG.Scene;
  private camera: ENG.PerspectiveCamera;
  // Post chain (bloom / SMAA / vignette) + sun shadows. Prefs are what the
  // player asked for; low-spec overrides them all off (see applyPostFx).
  private postFx: PostFxPipeline;
  private postFxPrefs: PostFxOptions = { bloom: true, shadows: true, aa: true, vignette: true };
  private map: ArenaMap = DEFAULT_MAP;
  private mapMesh: ENG.Group;
  // CTF flag markers (poles + team-coloured cloth), built with the arena and
  // positioned from the authoritative mode-state each HUD tick.
  private flagGroup: ENG.Group | null = null;
  private flagPoles: { team: number; group: ENG.Group }[] = [];
  private player: Player;
  private weapon = new Railgun();
  private input: InputManager;
  private bots: BotManager | null = null;
  private botModel: BotModel | null = null;
  private medals = new MedalTracker();
  private effects = new EffectsManager();
  private audio = new SoundManager();
  // Other combatants' movement sounds (footsteps / jumps / landings), derived
  // from their observed motion — bots in simStep, remotes in syncRemotePlayers.
  private readonly motionSfx = new MotionTracker((kind, x, y, z, s) =>
    this.audio.remoteMove(kind, x, y, z, s),
  );
  private stepDist = 0; // metres walked since the last local footstep
  // Last seen gait footfall count per remote/bot (their animated foot plants
  // drive their footstep sounds — see MotionTracker.footfall).
  private footfallSeen = new Map<string, number>();
  private locked = false;
  private accumulator = 0;
  private lastTime = 0;
  private rafHandle: number | null = null;
  private contextLost = false; // true while the WebGL context is lost (skip render)
  // Frame scheduler: 0 = VSync (rAF, default), >0 = cap to that fps (setTimeout),
  // <0 = uncapped (MessageChannel tight loop — renders past vsync for the lowest
  // input latency, at high CPU cost). See scheduleFrame().
  private fpsLimit = 0;
  private photoMode = false; // dev: see constructor
  private netDebugOn = false; // F3 net-debug overlay
  private frameTimeout: ReturnType<typeof setTimeout> | null = null;
  private fpsChannel: MessageChannel | null = null;
  private tickFn: ((now: number) => void) | null = null;
  private disposed = false;
  private resizeHandler: () => void;
  private elapsed = 0;
  private lastSpawnLine = -999; // elapsed-seconds of the last deploy/encouragement line

  private playerName = PLAYER_NAME_DEFAULT;
  private playerFrags = 0;
  private playerDeaths = 0;
  private playerHeadshots = 0;
  private playerShotsFired = 0;
  private playerShotsHit = 0;
  private botDeathCounts = new Map<string, number>();
  private botFrags = new Map<string, number>();
  // Per-bot shot tallies so the scoreboard can show bot accuracy too.
  private botShotsFired = new Map<string, number>();
  private botShotsHit = new Map<string, number>();

  // Match config + state
  private botCount = NUM_BOTS;
  private botDifficulty: BotDifficulty = DEFAULT_BOT_DIFFICULTY;
  private botMode: GameMode = 'ffa'; // offline game mode (ffa/duel/tdm) for Solo vs Bots
  // Weekly-challenge run: an 8p FFA speedrun vs easy bots. Uses a dedicated frag
  // cap and exports the whole run as a rewatchable replay (see getChallengeRun).
  private challenge = false;
  private challengeMapId = WEEKLY_CHALLENGE_MAP;
  private matchOver = false;
  private matchWon = false;
  // Match "drama" cues, evaluated from the scoreboard in emitHud. One-shot per
  // match (offline: a fresh Game per match; online: reset on vote/round).
  private worstDeficit = 0; // largest frag gap you've trailed the leader by
  private comebackAwarded = false; // Comeback medal fires at most once per match
  private matchPointAnnounced = false; // "Match point" banner fires once per match
  private matchFirstBloodAwarded = false; // First Blood fires on the first kill of the match/round
  private training = false; // endless practice — never hit the frag limit
  private trainingRange: TrainingRange | null = null; // target-practice range (training mode)
  private storyRun: StoryRun | null = null; // single-player campaign mission (story mode)
  private localRespawnInvuln = 0; // seconds of post-respawn grace vs bots
  private localHp = PLAYER_MAX_HP; // authoritative online (server `damage`), local vs bots
  // ── Loadout (1 primary gun · 2 secondary gun · 3 melee · 4 utility) ──────
  private localLoadout: GunLoadout = DEFAULT_LOADOUT;
  private activeSlot: LoadoutSlot = 'primary';
  // The slot-4 charge. `fragCharges` is the historical name: it now counts the
  // equipped utility (a frag, flash, smoke or med kit), one at a time.
  private fragCharges = 1;
  private fragRechargeAt = 0; // performance.now() ms when the next use is ready
  private utilityRechargeMs = FRAG_RECHARGE_S * 1000; // the recharge the last use started
  // ── Slot 3 guard + slot 4 effects ────────────────────────────────────────
  // Holding RMB with the katana or the riot shield out raises a frontal guard.
  // The katana deflects inside a short parry window; the shield blocks until its
  // durability is spent. Both only stop shots, never a frag blast.
  private guardOn = false;
  private katanaReadyAt = 0; // the parry's recovery after a deflected shot
  private shieldGuard = 0; // 0..1 eased raise of the shield plate
  private shieldRaise = 0; // 0..1 eased slide of the plate into view
  private shieldHits = SHIELD_BREAK_HITS; // shield durability, reset each life
  private blockedFlash = 0; // id of the last blocked hit (the HUD's "BLOCKED")
  private blindUntil = 0; // performance.now() ms the flashbang white-out ends
  private blindTotal = 1; // the white-out's full length (for the 0..1 level)
  private botBlind = new Map<string, number>(); // offline bots flashed until (ms)
  private smokeClouds: {
    group: ENG.Group;
    mats: ENG.Material[];
    geos: ENG.BufferGeometry[];
    bornMs: number;
    untilMs: number;
    pos: GrenadeVec;
  }[] = [];
  private shieldProp: ENG.Group | null = null; // first-person riot-shield plate
  // Magazines (rounds left per gun) + the running reload. A gun never fills two
  // slots, so one map is enough; the server mirrors it for online ammo.
  private mags = new Map<GunId, number>();
  // Per-weapon cooldown clocks (seconds left, total). Each slot keeps its own:
  // firing the primary never puts the secondary or the blade on cooldown.
  private weaponCooldowns = new Map<WeaponId, number>();
  private weaponCooldownTotals = new Map<WeaponId, number>();
  private reloadUntil = 0; // performance.now() ms; 0 = not reloading
  private reloadStartedAt = 0;
  private reloadGun: GunId | null = null;
  private grenades: {
    mesh: ENG.Mesh;
    path: GrenadeVec[];
    startMs: number;
    fuseMs: number;
    kind: 'frag' | 'flash' | 'smoke' | 'gl' | 'flare';
    lamp: ENG.PointLight | null; // a flare carries its own light
    nextStarMs: number; // next burning-star sprite on the flight
    nextSmokeMs: number; // next smoke mote on the flight
  }[] = [];
  private grenadeGeo: ENG.SphereGeometry | null = null;
  private grenadeId = 0;
  private grenadeMat: ENG.MeshStandardMaterial | null = null;
  // A flare that has landed keeps burning: a short lit stick on the floor, a
  // lamp and the star/smoke it gives off until FLARE_BURN_S runs out.
  private burningFlares: {
    stick: ENG.Mesh;
    lamp: ENG.PointLight;
    tip: GrenadeVec;
    untilMs: number;
    nextStarMs: number;
    nextSmokeMs: number;
  }[] = [];
  private flareStickGeo: ENG.CylinderGeometry | null = null;
  private flareStickMat: ENG.MeshStandardMaterial | null = null;
  private tmpFlareAt = new ENG.Vector3(); // shared point for the flare effect calls
  // RPG rockets in flight: the line they fly and when they land.
  private rockets: {
    mesh: ENG.Mesh;
    from: Vec3;
    to: Vec3;
    startMs: number;
    travelMs: number;
  }[] = [];
  private rocketGeo: ENG.SphereGeometry | null = null;
  private rocketMat: ENG.MeshBasicMaterial | null = null;
  private itemViewmodel: ItemViewmodel | null = null;
  private meleeSwing = 0; // 1 → 0 after a swing (drives the blade arc)
  private throwPose = 0; // 1 → 0 after a throw (drives the frag thrust)
  private botHp = new Map<string, number>(); // offline bot health, reset on respawn
  private weaponKeyHandler = (e: KeyboardEvent) => {
    const slot: LoadoutSlot | null =
      e.code === 'Digit1' ? 'primary'
      : e.code === 'Digit2' ? 'secondary'
      : e.code === 'Digit3' ? 'melee'
      : e.code === 'Digit4' ? 'utility'
      : null;
    if (!slot || this.chatOpen || !this.locked) return;
    this.setActiveSlot(slot);
  };
  private localWarmupUntil = 0; // perf.now() ms; offline pre-match no-fire window
  // Offline only: true once beginLocalWarmup has run (bots spawned, the match has
  // truly opened). Before this — during the async bot-model load at start() —
  // localWarmupUntil is 0 so inCountdown is false; gating the recorder/clock on
  // this flag keeps the run from recording bot-less load frames or starting the
  // timer early (the replay + run timer begin exactly at the gun-go).
  private localWarmupArmed = false;
  private shake = 0; // camera screen-shake amount, decays each render frame

  // Visual customization
  private worldColor = new ENG.Color(0xffffff);
  private worldBrightness = 0;
  private enemyColor: ENG.Color | null = null; // null = natural enemies
  // Enemy outline (viewer accessibility option): one hull per outlined enemy
  // body, kept in sync each frame by syncEnemyOutlines(). Style is shared.
  private outlineStyle: OutlineStyle | null = null;
  private outlines = new Map<Character, CharacterOutline>();
  private outlineFrame = 0;
  // Trapper: planted mines (a glowing disc + pulse ring each), live until they
  // fire or are replaced. See placeTrap().
  private traps: { group: ENG.Group; ring: ENG.Mesh; pos: ENG.Vector3; armedAt: number; netId?: string }[] = [];
  // Phantom: remotes the server has told us are cloaked, and when each cloak
  // ends (performance.now() ms). Their bodies stay hidden until then.
  private cloakUntil = new Map<string, number>();

  // Multiplayer
  private net: NetClient | null = null;
  private remotePlayers = new Map<string, RemotePlayer>();
  private wantBots = true;
  private practiceBots = false; // online + alone: local bots until a player joins
  private wantMultiplayer = false;
  private multiplayerUrl = '';
  private multiplayerRoomId = '';
  // Spectator mode: this client WATCHES the room (no local player sim, no fire,
  // no pos upload). The camera rides `spectatedId`'s first-person POV.
  private spectator = false;
  private spectatedId: string | null = null;
  // Spectator freecam: a detached camera flown with the movement keys. It only
  // renders a match the server already simulates, so it changes nothing.
  private freecam = false;
  private readonly freecamPos = new ENG.Vector3();
  private readonly freecamVel = new ENG.Vector3();
  // When set, buildViewmodel() uses this finish (the watched player's gun skin)
  // instead of the local player's; cleared outside spectator mode.
  private viewmodelFinishOverride: string | null = null;
  // Last item id sent to the server (so other players draw the right 3rd-person
  // model). See heldWeaponId().
  private lastHeldWeapon = '';
  // The killer whose nameplate the killcam showcase has tucked away (the card
  // names them; a big plate would sit over their hat).
  private showcasedPlate: { setPlateSuppressed(off: boolean): void } | null = null;
  private tauntHidden: ENG.Object3D[] = []; // opponents hidden from the taunt camera this frame
  // Fairness: an enemy's nameplate floats above the head, so it could peek over
  // a low wall while the body is fully hidden (a free wallhack). Plates of
  // enemies with no body part in line of sight are hidden for the frame.
  private plateHidden: ENG.Object3D[] = [];
  private plateLos = new Map<object, { at: number; seen: boolean }>();
  private replayVmActive = false; // the viewmodel is showing the replay star's gun
  private replayVmStreak = -1;
  // Which gun model the first-person viewmodel is showing (rail, rifle, …) and
  // the last gun slot held, so the blade / frag slots can hide the gun without
  // forgetting it.
  private vmGun: GunId | null = null;
  private lastGunModel: GunId = DEFAULT_LOADOUT.primary;
  // Built viewmodel guns kept for reuse, keyed by custom-model key ('' = the
  // standard gun): a replay star's custom gun (and swapping back to yours)
  // doesn't rebuild — or recompile — each killcam. Detached, never drawn.
  private vmSpares = new Map<string, RailgunModel>();
  // A freshly built gun is hidden until its programs have compiled
  // (compileAsync), so the swap never stalls a frame on a shader compile.
  private vmWarming = false;
  private vmWarmToken = 0;
  // Live bodies hidden for the frame while a replay draws its own actors.
  private replayHidden: ENG.Object3D[] = [];
  // Replay bodies kept between replays (see ReplayDeps.acquireActor), detached
  // from the scene while parked; oldest freed past REPLAY_ACTOR_POOL_MAX.
  private replayActorPool = new Map<string, RemotePlayer>();
  private replayWarmAccum = 0;
  private posSendAccumMs = 0;
  // 64Hz simulation tick clock stamped on every position upload (see
  // net.sendPosition / BIN_POS_TICK) so the server replays our motion on our
  // own sim timeline, not its arrival times. Counts sim steps; re-synced forward
  // when the loop drops time (hidden tab, a hitch past the 5-step cap).
  // HudState.netJoined / mapSwitchId (see types.ts).
  private netJoined = false;
  private mapSwitchId = 0;
  private simTick = 0;
  private simEpochMs = -1;
  private lastSentTick = -1;
  // The last upload carried a changed pose. Dedup sends one UNCHANGED pose after
  // movement stops before going quiet, so the server sees the stop as zero
  // velocity and its short late-burst extrapolation can't coast past it.
  private lastSentMoved = false;
  // The local player's sim position at the start of the most recent sim step, so
  // render() can interpolate the camera between the last two 64Hz sim states by
  // the leftover accumulator fraction. Without this the camera translates in
  // 64Hz steps and judders on >64Hz displays (aim is already per-frame smooth).
  private simPrevPos = { x: 0, y: 0, z: 0 };
  // performance.now() of the last LOCALLY-PREDICTED hit, so the server kill
  // broadcast doesn't replay the hit-confirm sound we already played instantly.
  private predictedHitMs = 0;
  // Reused AABB for the predicted-hit raycast (no per-shot allocation).
  private tmpAabb: AABB = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  // Last position/orientation actually sent to the server + when, for idle dedup
  // (see POS_SEND_HZ / POS_HEARTBEAT_MS). lastPosSentMs = 0 makes the heartbeat
  // branch fire on the very first tick, so we always send an initial position.
  private lastSentPos = { x: NaN, y: NaN, z: NaN };
  private lastSentYaw = NaN;
  private lastSentPitch = NaN;
  private lastPosSentMs = 0;
  // End-of-match map vote (server-driven). Non-null → vote overlay + pointer
  // released; the local player idles until the result resumes play.
  private vote: MapVoteState | null = null;
  private onNetEvent: NetMatchListener = () => {};
  // Multiplayer match result latch: in MP the server (not checkMatchEnd) ends a
  // match — the vote opening IS the end. wonLastMatch is latched from the
  // vote-start winnerId; matchSubmitted guards a single stats POST per match.
  private wonLastMatch = false;
  private matchSubmitted = false;
  // Active online game mode + this client's team (TDM). Offline is always FFA.
  private netMode: GameMode = 'ffa';
  private ranked = false; // current online match is a ranked Duel (first-to-N)
  private localTeam: number | null = null;

  // ── Bomb Defusal (offline 5v5) ─────────────────────────────────────────
  // The mode is a small round state machine layered on the bot match: teams
  // are fixed (0 attacks, 1 defends), one side carries a spike, and rounds
  // end on elimination, detonation, defuse or the round clock.
  private bombSide: 0 | 1 = BOMB_TEAM_ATTACK; // the side YOU play
  private bombDirector: BombDirector | null = null;
  private bombPhase: BombPhase = 'freeze';
  private bombRound = 0;
  private bombWins: [number, number] = [0, 0];
  private bombTimer = 0;
  private bombFreezeUntil = 0; // perf.now ms
  private bombRoundOverAt = 0; // perf.now ms
  private bombSiteIdx = -1;
  private bombCarrier: string | null = null; // 'player' or a bot id
  private bombSpikeState: 'carried' | 'dropped' | 'planted' = 'carried';
  private bombSpikePos: Vec3 = { x: 0, y: 0, z: 0 };
  private bombLocalDead = false; // dead until the next round (no respawn)
  private bombPlantProgress = 0;
  private bombDefuseProgress = 0;
  private bombMessage: string | null = null;
  private bombTargetSite = 0;
  // World markers: two site rings + the spike body.
  private bombProps: ENG.Group | null = null;
  private bombSpikeMesh: ENG.Mesh | null = null;
  private bombRingMats: ENG.MeshStandardMaterial[] = [];

  private killfeed: KillfeedEntry[] = [];
  private toasts: ToastEntry[] = [];
  private banner: BannerState | null = null;
  private hitMarker: HitMarker | null = null;
  private hitDamage: HitDamage | null = null;
  private killConfirm: KillConfirm | null = null;
  private killFlash: KillFlash | null = null;
  private damageFlash = 0; // 0..1, set on death, decays — red "you were hit" vignette
  private killcam: KillcamState | null = null;
  // Killcam showcase state: the smoothed feet point being framed, the arc's
  // starting yaw, and the line-of-sight-clamped lens distance, for this death.
  private killcamLookAt = new ENG.Vector3();
  private killcamFor: KillcamState | null = null;
  private killcamBaseYaw = 0;
  private killcamReach = 0;
  private readonly tmpBox: AABB = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  private readonly killcamDir = { x: 0, y: 0, z: 0 };
  private readonly killcamOrigin = { x: 0, y: 0, z: 0 };

  // Play of the Match: record the live match, then on match-end pick the best
  // moment and replay it cinematically before the results screen. All captured
  // client-side, so it works offline-vs-bots and online (no server changes).
  private recorder = new MatchRecorder();
  private replay: ReplayPlayer | null = null;
  private replaySegments: ReplaySegment[] = [];
  private replaySegIdx = 0;
  private pom: PomState | null = null;
  private pomOnDone: (() => void) | null = null;
  // In-game chat (online matches only). chatOpen = composer showing; chatLines =
  // recent log (server-authoritative, capped). hideChat mirrors the setting.
  private chatOpen = false;
  private chatLines: ChatLine[] = [];
  private nextChatLineId = 1;
  private hideChat = false;
  // In-match voice chat (WebRTC mesh; see voice.ts). The persisted setting opens
  // the mic only while a live online match is joined.
  private voiceEnabled = false;
  private readonly voice = new VoiceChat({
    onSignal: (to, data) => this.net?.sendVoiceSignal(to, data),
    onChange: () => this.emitHud(),
  });
  private endWon = false; // win/loss latched for the end-of-match cinematic
  private verdictSpoken = false; // guards the one-shot VICTORY/DEFEAT callout
  private nextEventId = 1;
  private fireWasAirborne = false;
  private weaponWasReady = true; // tracks cooldown-to-ready transition
  // Character ability state (see characters.ts): the picked character, the
  // cooldown left, and how much of an open window (Aimbot / 8 Eyes) remains.
  private character: CharacterId = DEFAULT_CHARACTER;
  private abilityCooldownLeft = 0;
  private abilityActiveLeft = 0;
  private abilityUseId = 0;

  private fps = 60;
  private fpsFrames = 0;
  private fpsAccumMs = 0;
  private hudAccumMs = 0; // throttles HUD delivery in runLoop (#24)
  private frameDt = 1 / 60; // last real frame delta (s) — for framerate-independent juice

  private tmpForward = new ENG.Vector3();
  private tmpEuler = new ENG.Euler(0, 0, 0, 'YXZ');
  private tmpRight = new ENG.Vector3();
  private tmpUp = new ENG.Vector3();
  private tmpBeamOrigin = new ENG.Vector3();
  private tmpReplayMuzzle = new ENG.Vector3();
  private readonly tmpBotMuzzle = new ENG.Vector3();

  // Railgun viewmodel (first-person), parented to the camera. Quake-centered low
  // so it never blocks the crosshair; user offset + hide applied on top.
  private viewmodel: ENG.Group | null = null;
  // The viewmodel's coil driver + when the WATCHED player last fired, so a
  // spectator's coils show their gun's recharge instead of a permanent "ready".
  private viewmodelRail: RailgunModel | null = null;
  private spectatedShotMs = -1e9;
  private viewmodelGlow: ENG.MeshStandardMaterial | null = null;
  private viewmodelOffset = { x: 0, y: 0, z: 0 };
  private hideViewmodel = false;
  private killEffectStyle: KillEffectStyle = DEFAULT_KILL_EFFECT;
  // Online: each killer's server-stamped finisher, remembered for replays.
  private readonly finisherSeen = new Map<string, KillEffectStyle>();
  private localRailgunFinish: string = DEFAULT_RAILGUN_FINISH; // viewmodel skin (local)
  private localNameColor: string = DEFAULT_NAME_COLOR; // nameplate tint (broadcast)
  private localSpawnEffect: string = DEFAULT_SPAWN_EFFECT; // spawn-in burst (broadcast)
  private localTitle: string = DEFAULT_TITLE; // earned title flair under the name (broadcast)
  private botAlive = new Map<string, boolean>(); // prev alive-state per bot (spawn fx edge)
  // ── v3 Looks + killstreak/strange runtime ──
  private localLooks: Loadout | undefined = undefined; // resolved equipped Looks (Settings.looks)
  private localTokens: string[] | undefined = undefined;
  private localUidsKey = ''; // dedupe of the loadout we last told the server
  private strangeBase: number | null = null; // equipped Strange finish's kills before this match
  private vmStreakShown = -1;
  private vmStrangeShown = -2;
  // Killstreak of every OTHER combatant (net ids / bot ids), from kill events.
  private readonly streaks = new Map<string, number>();
  // ── Taunt (in-game emote) ──
  private taunt: TauntState | null = null;
  private tauntBody: RemotePlayer | null = null; // your own 3rd-person body, shown during a taunt only
  private tauntCooldownUntil = 0; // performance.now() ms
  private tauntCode = 'KeyG';
  private inspectCode = 'KeyF';
  private restartCode = 'KeyR';
  private voiceMuteCode = 'KeyM';
  private readonly tauntKeyHandler = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === this.tauntCode) this.tryTaunt();
    else if (e.code === this.inspectCode) this.tryInspect();
    else if (e.code === this.restartCode) {
      // One key, two jobs: restart a training run, reload in a match.
      if (this.trainingRange) this.tryTrainingRestart();
      else this.tryReload();
    } else if (e.code === this.voiceMuteCode) this.toggleVoiceMute();
  };
  // Weapon inspect (first-person gun look-over): the HUD card listens.
  private inspectShown = false;
  private lastShotMs = -1e9;
  private inspectListener: ((active: boolean, strangeKills: number | null) => void) | null = null;
  private readonly tmpM4 = new ENG.Matrix4();
  private readonly tmpQ1 = new ENG.Quaternion();
  private readonly tmpQ2 = new ENG.Quaternion();
  private readonly tmpV3 = new ENG.Vector3();
  private readonly tmpV3b = new ENG.Vector3();
  private localHat: string = DEFAULT_HAT; // equipped hat (broadcast to remotes)
  private localUnusual: string = DEFAULT_UNUSUAL; // equipped unusual effect
  private localEmote: string = DEFAULT_EMOTE; // equipped podium emote (broadcast to remotes)
  private localCard: CardPayload | null = null; // your playercard (kill banner)
  private reducedEffects = false; // accessibility: gate shake/flash/heavy bursts
  // Weapon feedback: viewKick punches the view up on fire (transient, decays to
  // 0 each frame; aim is unaffected — it's layered on top of the real pitch).
  // The gun's own kick — plus bob / look sway / landing dip / dash lean / zoom
  // tuck / idle breathing — lives in viewmodelMotion (viewmodel-motion.ts) and
  // is applied in render() on top of the base position + user offset.
  private viewKick = 0;
  // Eased camera drop while sliding (visual only — collision, aim and the
  // server's view of where you are all stay untouched).
  private slideDip = 0;
  private readonly viewmodelMotion = new ViewmodelMotion();
  private viewmodelMuzzle: ENG.Mesh<ENG.BufferGeometry, ENG.MeshBasicMaterial> | null = null;

  // FOV / zoom. baseFov is the settings FOV; camera.fov lerps toward zoomFov
  // while the zoom bind is held.
  private baseFov = DEFAULT_FOV;
  private zoomFov = DEFAULT_ZOOM_FOV;
  private zoomSensMul = 1; // ADS sensitivity multiplier (blends in while zoomed)
  private wantZoom = false;
  // 0..1 ADS blend read by the HUD's sniper scope (see emitHud). Kept off the
  // killcam / replay / spectator cameras, which change the FOV on their own.
  private zoomT = 0;
  // The same blend for the sniper alone — zero unless the sniper is the gun in
  // hand — which drives the HUD scope and the rifle's ride onto the eye.
  private scopeT = 0;
  // Graphics quality
  private resolutionScale = 1;
  private lowSpec = false;

  private onMatchEnd: MatchEndListener;

  constructor(
    private canvas: HTMLCanvasElement,
    private onHud: HudListener,
    onMatchEnd?: MatchEndListener,
  ) {
    this.onMatchEnd = onMatchEnd ?? (() => {});
    this.renderer = createRenderer(canvas);
    this.scene = createScene(this.renderer);
    this.camera = createCamera(canvas);
    this.postFx = new PostFxPipeline(this.renderer, this.scene, this.camera);
    this.applyPostFx();
    // Dev-only handle for the visual-critique harness (console / screenshot bots).
    if (import.meta.env.DEV) {
      (window as unknown as { __ig?: Game }).__ig = this;
      // `?photo=1`: run without a real pointer lock (automation can't grant one)
      // and keep rendering while the tab is hidden (rAF is paused there).
      this.photoMode = new URLSearchParams(window.location.search).get('photo') === '1';
    }
    // Parent the viewmodel to the camera so it tracks the view. The camera is
    // added to the scene so its child (the gun) is part of the render.
    this.scene.add(this.camera);
    window.addEventListener('keydown', this.weaponKeyHandler);
    this.buildViewmodel();
    this.itemViewmodel = buildItemViewmodel();
    this.postFx.viewmodel.camera.add(this.itemViewmodel.group);

    // WebGL context loss (GPU reset, driver hiccup, backgrounded low-VRAM tab):
    // preventDefault keeps the context recoverable; we pause GL rendering and
    // tell the player, then resume automatically when it's restored.
    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      this.banner = {
        id: this.nextEventId++,
        tier: 'special',
        title: 'Graphics paused',
        subtitle: 'GPU context lost — restoring…',
        remaining: 999,
        total: 999,
      };
      this.emitHud();
    };
    this.onContextRestored = () => {
      this.contextLost = false;
      this.banner = null;
      this.emitHud();
    };
    // Removed in dispose(): a session-cached texture keeps a listener into each
    // old renderer → its context → this canvas, so a canvas listener closing
    // over `this` kept every finished match's whole Game alive (Play Again leak).
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.mapMesh = buildMapMesh(this.map);
    applyMapShadowFlags(this.mapMesh, this.map);
    this.scene.add(this.mapMesh);
    this.buildFlagMarkers();
    this.effects.warm(this.scene); // FX lights present before the first compile
    // Compile every FX / gun shader variant now (async), not on the first kill
    // or the first remote with a new finish mid-match.
    // One after the other: each temporarily adds/unhides probe objects, and two
    // concurrent compileAsync polls over the same scene race (one sees the
    // other's probe material after it's gone). Best-effort — never throws.
    void prewarmFx(this.renderer, this.scene, this.camera)
      .then(() => (this.disposed ? undefined : prewarmGuns(this.postFx, { lowSpec: this.lowSpec })))
      // The results podium's procedural textures (session-cached): drawn now,
      // one per task, so the end-of-match screen only wraps finished canvases.
      .then(() => (this.disposed || this.training ? undefined : prewarmPodiumTextures()))
      .catch(() => {});
    this.player = new Player(this.map.spawn);
    // Gibs bounce on the real floor under the victim (closure reads the current map).
    setGibFloorProbe((x, y, z) => floorBelow(this.map.boxes, x, y, z));
    this.motionSfx.cadenceSteps = false; // steps come from the animated foot plants

    this.input = new InputManager(
      canvas,
      (locked) => {
        this.locked = locked;
        // Losing the pointer (Esc / alt-tab) closes the chat composer too — Esc
        // can't be intercepted before the browser exits pointer lock.
        if (!locked && this.chatOpen) this.closeChat();
        this.emitHud();
        if (locked) this.audio.resume();
      },
      () => {
        // Pointer lock was refused (no gesture / unsupported / touch). Surface a
        // hint instead of a silently dimmed screen (#14).
        this.banner = {
          id: this.nextEventId++,
          tier: 'special',
          title: 'Click the arena to play',
          subtitle: 'mouse capture needed',
          remaining: BANNER_DURATION_SEC,
          total: BANNER_DURATION_SEC,
        };
        this.emitHud();
      },
    );
    void this.audio.init();
    this.audio.setMap(mapIdOf(this.map));

    this.resizeHandler = () => this.handleResize();
    window.addEventListener('resize', this.resizeHandler);
    window.addEventListener('keydown', this.tauntKeyHandler);
    this.handleResize();
    this.emitHud();
  }

  requestLock() {
    // Refuse to re-capture the cursor once the match is over / a cinematic or
    // vote is up — otherwise a stray click on the canvas during the Play of the
    // Match re-locks the pointer and the results screen opens with no cursor.
    if (this.matchOver || this.vote || this.replay || this.replaySegments.length) return;
    this.input.requestLock();
    this.audio.resume();
  }

  setSensitivity(s: number) {
    this.input.setSensitivity(s);
  }

  setVertScale(v: number) {
    this.input.setVertScale(v);
  }

  setRawInput(on: boolean) {
    this.input.setRawInput(on);
  }

  setKeybinds(binds: Record<KeybindAction, string>) {
    this.input.setBindings(binds);
    this.tauntCode = binds.taunt || '';
    this.inspectCode = binds.inspect || '';
    this.restartCode = binds.restart || '';
    this.voiceMuteCode = binds.mute || '';
  }

  // ── Touch controls ────────────────────────────────────────────────────────
  // The pad feeds the same InputManager a mouse + keyboard would; requestLock()
  // then starts touch play instead of grabbing the pointer.

  setTouchControls(on: boolean) {
    this.input.setTouchMode(on);
  }

  setTouchSensitivity(radPerPx: number) {
    this.input.setTouchSensitivity(radPerPx);
  }

  touchMove(x: number, y: number) {
    this.input.touchMove(x, y);
  }

  touchLook(dxPx: number, dyPx: number) {
    this.input.touchLook(dxPx, dyPx);
  }

  touchButton(action: TouchButtonAction, down: boolean) {
    this.input.touchButton(action, down);
  }

  // Pause from the touch pad: drop back to the "tap to play" card.
  pauseTouch() {
    this.input.exitTouchPlay();
  }

  // ── In-game chat (online only) ────────────────────────────────────────
  setHideChat(on: boolean) {
    this.hideChat = on;
    if (on && this.chatOpen) this.closeChat();
  }

  // Open the chat composer: in a live online match, including while dead (you can
  // chat through your killcam). Not over the results/vote/replay screens (the
  // pointer is unlocked there). Keyboard input is routed to the chat box; the
  // pointer stays locked and the game ignores keys via input.setChatting.
  openChat() {
    if (this.hideChat || !this.net || this.chatOpen) return;
    if (!this.locked || this.matchOver || this.vote || this.replay) return;
    this.chatOpen = true;
    this.input.setChatting(true);
    this.emitHud();
  }

  closeChat() {
    if (!this.chatOpen) return;
    this.chatOpen = false;
    this.input.setChatting(false);
    this.emitHud();
  }

  // Send a chat line to the match room (server validates + echoes it back, so we
  // render our own message from handleNetChat — never optimistically).
  sendChat(text: string) {
    const t = text.trim();
    if (t) this.net?.sendChat(t);
    this.closeChat();
  }

  // Server-authoritative incoming chat line → append to the capped log.
  private handleNetChat(m: ChatMessage) {
    this.chatLines.push({
      id: this.nextChatLineId++,
      name: m.name,
      text: m.text,
      admin: m.admin,
      verified: m.verified,
      guest: m.guest,
      at: Date.now(),
    });
    if (this.chatLines.length > 8) this.chatLines.shift();
    this.emitHud();
  }

  setFov(fov: number) {
    // Clamp + finite-guard so a corrupt/hand-edited persisted FOV can't write an
    // invalid projection matrix (black/garbled viewport with no recovery). (#25)
    const f = Number.isFinite(fov) ? fov : DEFAULT_FOV;
    this.baseFov = Math.max(MIN_FOV, Math.min(MAX_FOV, f));
    // Apply immediately unless mid-zoom (the per-frame lerp owns it then).
    if (!this.wantZoom) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
  }

  setZoomFov(fov: number) {
    const f = Number.isFinite(fov) ? fov : DEFAULT_ZOOM_FOV;
    this.zoomFov = Math.max(MIN_ZOOM_FOV, Math.min(MAX_ZOOM_FOV, f));
  }

  // Independent zoom/ADS sensitivity multiplier (1 = same feel as the FOV-scaled
  // default; <1 = slower while zoomed for precise long-range flicks).
  setZoomSens(mul: number) {
    this.zoomSensMul = Number.isFinite(mul) ? Math.max(0.1, Math.min(3, mul)) : 1;
  }

  // Render quality. resolutionScale scales the render resolution (perf ↔ sharp);
  // lowSpec caps high-DPI rendering at 1× and thins out particle effects.
  setQuality(resolutionScale: number, lowSpec: boolean) {
    this.resolutionScale = Number.isFinite(resolutionScale)
      ? Math.max(0.4, Math.min(2, resolutionScale))
      : 1;
    this.lowSpec = !!lowSpec;
    this.applyPixelRatio();
    this.effects.setQuality(lowSpec ? 0.5 : 1);
    this.viewmodelRail?.setLowSpec(this.lowSpec);
    this.audio.setLowSpec(this.lowSpec); // shorter reverb, cheaper panning, fewer voices
    this.voice.setLowSpec(this.lowSpec); // equal-power peer panning on weak hardware
    this.postFx.setWorldQuality(this.lowSpec); // sky drops its procedural detail on the low tier
    setCharacterFxQuality({ lowSpec: this.lowSpec }); // fewer gib chunks
    setMapBuildQuality(this.lowSpec); // lighter dressing from the next map build
    this.applyPostFx();
  }

  private applyPixelRatio() {
    if (typeof window === 'undefined') return;
    const dpr = window.devicePixelRatio || 1;
    const cap = this.lowSpec ? 1 : 2; // low-spec ignores high-DPI displays
    const pr = Math.min(Math.min(dpr, cap) * this.resolutionScale, this.lowSpec ? 1.5 : 3);
    this.renderer.setPixelRatio(pr);
    this.postFx.setPixelRatio(pr);
  }

  // Post-processing + shadows toggles (bloom / sun shadows / SMAA / vignette).
  // Stored as prefs so a later settings UI can drive them; low-spec forces all
  // of them off and the frame renders straight to the canvas.
  setPostFx(opts: Partial<PostFxOptions>) {
    this.postFxPrefs = { ...this.postFxPrefs, ...opts };
    this.applyPostFx();
  }

  // Bloom intensity multiplier (Settings → Video), on top of the Bloom toggle.
  setBloomScale(k: number) {
    this.postFx.setBloomScale(k);
  }

  private applyPostFx() {
    const p = this.postFxPrefs;
    const on = !this.lowSpec;
    this.postFx.setOptions({
      bloom: on && p.bloom,
      shadows: on && p.shadows,
      aa: on && p.aa,
      vignette: on && p.vignette,
    });
    this.postFx.setShadowMapSize(
      this.resolutionScale < 0.75 ? SHADOW_TUNING.mapSizeLow : SHADOW_TUNING.mapSize,
    );
  }

  setViewmodel(offset: { x: number; y: number; z: number }, hide: boolean) {
    this.viewmodelOffset = { x: offset.x, y: offset.y, z: offset.z };
    this.hideViewmodel = hide;
    this.applyViewmodelTransform();
  }

  // Viewmodel motion intensity, 0–1 (0 = static gun, only the fire kick and zoom
  // tuck remain; 1 = full bob / sway / landing dip / dash lean / idle). A
  // settings slider can be wired straight to this.
  setViewmodelMotion(intensity: number) {
    this.viewmodelMotion.setIntensity(intensity);
  }

  private applyViewmodelTransform() {
    if (!this.viewmodel) return;
    this.viewmodel.position.set(
      VIEWMODEL_BASE.x + this.viewmodelOffset.x,
      VIEWMODEL_BASE.y + this.viewmodelOffset.y,
      VIEWMODEL_BASE.z + this.viewmodelOffset.z,
    );
  }

  setMasterVolume(v: number) {
    this.audio.setVolume(v);
  }

  setSfxVolume(v: number) {
    this.audio.setSfxVolume(v);
  }

  setAnnouncerVolume(v: number) {
    this.audio.setAnnouncerVolume(v);
  }

  setAnnouncerEnabled(on: boolean) {
    this.audio.setAnnouncerEnabled(on);
  }

  setAnnouncerPack(id: AnnouncerPackId) {
    this.audio.setAnnouncerPack(id);
  }

  setPlayerName(name: string) {
    const trimmed = name?.trim() ?? '';
    this.playerName = trimmed || PLAYER_NAME_DEFAULT;
  }

  setTraining(on: boolean) {
    this.training = on;
  }

  // Single-player campaign: one authored mission (or null to clear it). The
  // mission owns its markers, gates, records and boss cores; the engine keeps
  // movement, combat and the HUD push exactly as they are in a normal match.
  // Local only — a story level never opens a socket or reports stats.
  setStory(level: StoryLevel | null) {
    this.storyRun?.dispose(this.scene);
    this.storyRun = null;
    if (!level) {
      this.emitHud();
      return;
    }
    this.storyRun = new StoryRun(this.scene, level);
    // No frag-limit match end and no warmup countdown: the mission's own goal
    // and clock are the whole rule set.
    this.matchOver = false;
    this.emitHud();
  }

  setBotsEnabled(enabled: boolean) {
    this.wantBots = enabled;
    this.applyBotsState();
  }

  // Online + alone in the room: local practice bots fill the empty arena until
  // a real player joins. Purely client-side — the server never sees them, so
  // nothing they do counts toward stats or XP — and they leave the moment a
  // peer arrives (see endPracticeBots). Never in ranked or while spectating.
  setPracticeBots(on: boolean) {
    if (on === this.practiceBots) return;
    if (on && (!this.net || this.spectator || this.ranked || this.vote || this.net.otherPeers() > 0)) return;
    if (!on) {
      this.endPracticeBots(false);
      return;
    }
    this.practiceBots = true;
    this.botDifficulty = 'easy';
    this.botCount = this.netMode === 'duel' ? 1 : PRACTICE_BOT_COUNT;
    this.wantBots = true;
    this.applyBotsState();
    // The same cold-open grace an offline match gets, so the first bot to spot
    // you can't frag you on the spawn frame.
    this.localRespawnInvuln = LOCAL_WARMUP_SEC + LOCAL_RESPAWN_INVULN_SEC;
    this.emitHud();
  }

  // Practice is over (a player joined, a vote began, or the socket dropped):
  // drop the bots and every local count they fed, so the real match starts
  // from zero — including a killcam/replay that would star a vanished bot.
  private endPracticeBots(playerJoined: boolean) {
    if (!this.practiceBots) return;
    this.practiceBots = false;
    this.wantBots = false;
    this.applyBotsState();
    this.clearTraps(); // local practice mines don't belong to the real match
    this.killcam = null;
    this.localRespawnInvuln = 0;
    this.recorder.reset();
    this.medals = new MedalTracker();
    this.streaks.clear();
    this.killfeed.length = 0;
    this.playerFrags = 0;
    this.playerDeaths = 0;
    this.playerHeadshots = 0;
    this.playerShotsFired = 0;
    this.playerShotsHit = 0;
    this.resetMatchDrama();
    if (playerJoined) {
      this.banner = {
        id: this.nextEventId++,
        tier: 'special',
        title: 'Player joined',
        subtitle: 'Match starting',
        remaining: BANNER_DURATION_SEC,
        total: BANNER_DURATION_SEC,
      };
    }
    this.emitHud();
  }

  setBotCount(n: number) {
    // Bomb fields two five-player teams (the human + nine bots). Every other
    // Solo line-up is bounded by its own UI at the shared 8-slot room.
    const next = Math.max(0, Math.min(BOMB_TEAM_SIZE * 2 - 1, Math.floor(n)));
    if (next === this.botCount) return;
    this.botCount = next;
    this.rebuildBots();
  }

  setBotDifficulty(difficulty: BotDifficulty) {
    if (difficulty === this.botDifficulty) return;
    this.botDifficulty = difficulty;
    this.rebuildBots();
  }

  // Offline game mode for Solo vs Bots (ffa/duel/tdm/bomb). Drives the win
  // condition, the HUD, and — in TDM/bomb — bot team assignment + friendly
  // fire + team colors.
  setBotMode(mode: GameMode) {
    if (this.botMode === mode && (mode !== 'bomb' || this.bombDirector)) {
      this.applyBotTeams();
      this.emitHud();
      return;
    }
    this.botMode = mode;
    this.bombDirector = null;
    this.bombLocalDead = false;
    this.applyBotTeams();
    if (mode === 'bomb' && this.bots) this.beginBombMatch();
    this.emitHud();
  }

  // Which side the human plays in Bomb Defusal (0 attack / 1 defend). Must be
  // set before the bots are built so applyBotTeams can split the rosters.
  setBombSide(side: 0 | 1) {
    this.bombSide = side === BOMB_TEAM_DEFEND ? BOMB_TEAM_DEFEND : BOMB_TEAM_ATTACK;
  }

  // Mark this offline run as the weekly challenge: a fixed-map FFA speedrun whose
  // whole run is exported to a replay. `mapId` must match the MAPS registry so the
  // rewatch viewer can rebuild the same arena.
  setChallenge(mapId: string) {
    this.challenge = true;
    this.challengeMapId = mapId || WEEKLY_CHALLENGE_MAP;
  }

  // Assign offline teams from the current bot mode. TDM splits the player (team 0)
  // + bots across two balanced teams and tints bot nameplates (ally green / foe
  // team color) since friendly fire is off; FFA/Duel clear teams. Online is
  // server-driven, so this is a no-op there. Re-run after any bot (re)build.
  private applyBotTeams() {
    if (this.net) return;
    this.netMode = this.botMode;
    if (this.botMode === 'bomb' && this.bots) {
      // 5v5: the human + four allies on one side, five bots on the other.
      this.localTeam = this.bombSide;
      const list = this.bots.bots;
      const allyBots = Math.max(0, BOMB_TEAM_SIZE - 1);
      list.forEach((b, i) => {
        const team = i < allyBots ? this.bombSide : 1 - this.bombSide;
        b.setTeam(team, this.teamColorHex(team) ?? '#ffd1d8');
      });
    } else if (this.botMode === 'tdm' && this.bots) {
      this.localTeam = 0;
      const list = this.bots.bots;
      const total = list.length + 1; // bots + the human
      const team0Bots = Math.max(0, Math.ceil(total / 2) - 1); // human takes one team-0 slot
      list.forEach((b, i) => {
        const team = i < team0Bots ? 0 : 1;
        b.setTeam(team, this.teamColorHex(team) ?? '#ffd1d8');
      });
    } else {
      this.localTeam = null;
      if (this.bots) for (const b of this.bots.bots) b.setTeam(null);
    }
  }

  // ── Bomb Defusal ──────────────────────────────────────────────────────────
  // Round state machine, spike handling and the bot-director bridge. All of it
  // only runs for an offline (Solo vs Bots) bomb match: online rooms never
  // adopt this mode (the server does not implement its objective).

  private beginBombMatch() {
    if (!this.bots) return;
    this.bombDirector = new BombDirector();
    this.bombWins = [0, 0];
    this.bombRound = 0;
    this.bombLocalDead = false;
    this.killcam = null;
    // The match clock/replay starts at the first round (there is no warmup).
    this.localWarmupArmed = true;
    this.localWarmupUntil = 0;
    for (const b of this.bots.bots) b.setAutoRespawn(false);
    this.startBombRound();
  }

  private startBombRound() {
    const data = bombMapFor(mapIdOf(this.map));
    if (!data || !this.bots) return;
    this.bombRound += 1;
    this.bombPhase = 'freeze';
    this.bombTimer = BOMB_ROUND_TIME;
    this.bombFreezeUntil = performance.now() + BOMB_FREEZE_TIME * 1000;
    this.bombSiteIdx = -1;
    this.bombSpikeState = 'carried';
    this.bombPlantProgress = 0;
    this.bombDefuseProgress = 0;
    this.bombMessage = null;
    this.bombLocalDead = false;
    this.killcam = null;
    this.localHp = PLAYER_MAX_HP;
    this.localRespawnInvuln = 1;
    this.resetLifeKit();
    this.resetWeaponCooldowns();
    this.weaponWasReady = true;
    this.resetMags(); // a fresh spawn comes with loaded magazines

    // The human spawns with their side; bots spawn on theirs and are revived
    // (no auto-respawn inside a round).
    const attackSpawns = data.attackSpawns.length ? data.attackSpawns : data.spawns;
    const defendSpawns = data.defendSpawns.length ? data.defendSpawns : data.spawns;
    const playerSpawns = this.localTeam === BOMB_TEAM_DEFEND ? defendSpawns : attackSpawns;
    const spot = playerSpawns[(this.bombRound - 1) % playerSpawns.length] ?? playerSpawns[0];
    this.player.pos = { ...spot };
    // Face down the map: attackers look north, defenders south (their spawns
    // sit in the door mouths, so straight ahead is a route rather than a wall).
    this.player.yaw = this.localTeam === BOMB_TEAM_DEFEND ? Math.PI : 0;
    this.player.pitch = 0;
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;

    const attackBots: Bot[] = [];
    const defendBots: Bot[] = [];
    for (const b of this.bots.bots) {
      b.setAutoRespawn(false);
      b.setObjective(null);
      (b.getTeam() === BOMB_TEAM_DEFEND ? defendBots : attackBots).push(b);
    }
    attackBots.forEach((b, i) => this.respawnBombBot(b, attackSpawns[i % attackSpawns.length]));
    defendBots.forEach((b, i) => this.respawnBombBot(b, defendSpawns[i % defendSpawns.length]));

    // One attacker carries the spike. Round 1 on attack always gives it to the
    // human (so the objective is legible), later rounds are a coin flip.
    const carriers: string[] = [];
    if (this.localTeam === BOMB_TEAM_ATTACK) carriers.push('player');
    for (const b of attackBots) carriers.push(b.state.id);
    let carrier = carriers[Math.floor(Math.random() * carriers.length)] ?? null;
    if (this.localTeam === BOMB_TEAM_ATTACK && carriers.length > 1) {
      if (this.bombRound === 1 || Math.random() < 0.4) carrier = 'player';
    }
    this.bombCarrier = carrier;
    const carrierBot = carrier ? attackBots.find((b) => b.state.id === carrier) : undefined;
    this.bombSpikePos = carrier === 'player' ? { ...this.player.pos } : { ...(carrierBot?.state.pos ?? this.player.pos) };
    this.bombDirector?.resetRound();
    this.bombTargetSite = this.bombDirector?.targetSite ?? 0;
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: `Round ${this.bombRound}`,
      subtitle: `${this.localTeam === BOMB_TEAM_DEFEND ? 'Defend' : 'Attack'} · first to ${BOMB_ROUNDS_TO_WIN}`,
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    this.updateBombMarkers();
    this.emitHud();
  }

  private respawnBombBot(bot: Bot, spot: Vec3) {
    bot.respawnAt(spot, this.map);
    this.botHp.set(bot.state.id, PLAYER_MAX_HP);
  }

  private bombAlive(team: number): number {
    let n = 0;
    if (this.localTeam === team && !this.bombLocalDead) n += 1;
    if (this.bots) for (const b of this.bots.bots) if (b.state.alive && b.getTeam() === team) n += 1;
    return n;
  }

  private planarDist(a: Vec3, b: Vec3): number {
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  // The carrier died (or left): the spike drops where they were.
  private dropBomb() {
    if (this.bombSpikeState !== 'carried') return;
    if (this.bombCarrier === 'player') {
      this.bombSpikePos = { ...this.player.pos };
    } else if (this.bombCarrier) {
      const bot = this.bots?.bots.find((b) => b.state.id === this.bombCarrier);
      if (bot) this.bombSpikePos = { ...bot.state.pos };
    }
    this.bombCarrier = null;
    this.bombSpikeState = 'dropped';
    this.bombMessage = 'Spike dropped';
    this.updateBombMarkers();
  }

  private plantBomb(data: BombMapData, site: BombSite, byId: string) {
    if (this.bombPhase !== 'live') return;
    this.bombPhase = 'planted';
    this.bombSpikeState = 'planted';
    this.bombCarrier = null;
    this.bombSiteIdx = data.sites.findIndex((s) => s.id === site.id);
    this.bombSpikePos = { ...site.plantAt };
    this.bombTimer = BOMB_SPIKE_TIME;
    this.bombPlantProgress = 0;
    this.bombDefuseProgress = 0;
    this.bombMessage = `Spike planted at ${site.id}`;
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: 'SPIKE PLANTED',
      subtitle: `Site ${site.id} · ${BOMB_SPIKE_TIME}s`,
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    this.audio.play(byId === 'player' ? 'reload-ready' : 'kill', 0.8);
    this.updateBombMarkers();
    this.emitHud();
  }

  private endBombRound(winner: 0 | 1, reason: string) {
    if (this.bombPhase === 'roundOver' || this.matchOver) return;
    this.bombWins[winner] += 1;
    this.bombPhase = 'roundOver';
    this.bombRoundOverAt = performance.now() + BOMB_ROUND_END_TIME * 1000;
    this.bombPlantProgress = 0;
    this.bombDefuseProgress = 0;
    this.bombMessage = reason;
    const mine = this.localTeam ?? BOMB_TEAM_ATTACK;
    const won = mine === winner;
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: won ? 'ROUND WON' : 'ROUND LOST',
      subtitle: `${reason} · ${this.bombWins[0]}–${this.bombWins[1]}`,
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    this.audio.play(won ? 'victory' : 'defeat', 0.7);
    this.updateBombMarkers();
    this.emitHud();
  }

  // Per-tick bomb logic. Runs before the bots step so this tick's objectives
  // are theirs to execute immediately.
  private updateBomb(dt: number) {
    if (this.botMode !== 'bomb' || !this.bots || this.matchOver) return;
    const data = bombMapFor(mapIdOf(this.map));
    if (!data) return;
    const now = performance.now();

    // Keep the spike attached to a living carrier; a dead one drops it.
    if (this.bombSpikeState === 'carried' && this.bombCarrier) {
      if (this.bombCarrier === 'player') {
        if (this.bombLocalDead) this.dropBomb();
        else this.bombSpikePos = { ...this.player.pos };
      } else {
        const carrier = this.bots.bots.find((b) => b.state.id === this.bombCarrier && b.state.alive);
        if (carrier) this.bombSpikePos = { ...carrier.state.pos };
        else this.dropBomb();
      }
    }

    if (this.bombPhase === 'freeze') {
      if (now >= this.bombFreezeUntil) {
        this.bombPhase = 'live';
        this.bombTimer = BOMB_ROUND_TIME;
        this.audio.play('reload-ready', 0.5);
        this.emitHud();
      }
      this.updateBombMarkers();
      return;
    }
    if (this.bombPhase === 'roundOver') {
      this.updateBombMarkers();
      if (now >= this.bombRoundOverAt) {
        const ai = this.localTeam ?? BOMB_TEAM_ATTACK;
        const won = this.bombWins[ai] > this.bombWins[1 - ai];
        if (Math.max(this.bombWins[0], this.bombWins[1]) >= BOMB_ROUNDS_TO_WIN) this.endMatch(won);
        else this.startBombRound();
      }
      return;
    }

    this.bombTimer = Math.max(0, this.bombTimer - dt);
    if (this.bombPhase === 'planted' && this.bombTimer <= 0) {
      this.endBombRound(BOMB_TEAM_ATTACK, 'Spike detonated');
      return;
    }
    if (this.bombPhase === 'live' && this.bombTimer <= 0) {
      this.endBombRound(BOMB_TEAM_DEFEND, 'Time expired');
      return;
    }

    // Elimination wins. Once planted, a wiped attacker side does NOT end the
    // round — the defenders still have to defuse or run out the fuse.
    if (this.bombAlive(BOMB_TEAM_DEFEND) === 0) {
      this.endBombRound(BOMB_TEAM_ATTACK, 'Defenders eliminated');
      return;
    }
    if (this.bombPhase === 'live' && this.bombAlive(BOMB_TEAM_ATTACK) === 0) {
      this.endBombRound(BOMB_TEAM_DEFEND, 'Attackers eliminated');
      return;
    }

    // Spike pickup: any attacker standing on a dropped spike takes it.
    if (this.bombSpikeState === 'dropped' && !this.bombCarrier) {
      if (this.localTeam === BOMB_TEAM_ATTACK && !this.bombLocalDead && this.planarDist(this.player.pos, this.bombSpikePos) <= BOMB_PICKUP_RADIUS) {
        this.bombCarrier = 'player';
        this.bombSpikeState = 'carried';
        this.bombMessage = 'You have the spike';
      } else {
        for (const b of this.bots.bots) {
          if (!b.state.alive || b.getTeam() !== BOMB_TEAM_ATTACK) continue;
          if (this.planarDist(b.state.pos, this.bombSpikePos) > BOMB_PICKUP_RADIUS) continue;
          this.bombCarrier = b.state.id;
          this.bombSpikeState = 'carried';
          this.bombMessage = 'Spike picked up';
          break;
        }
      }
    }

    // Player hold actions. Moving (or releasing) resets the hold.
    const speed = Math.hypot(this.player.vel.x, this.player.vel.z);
    const still = speed <= BOMB_STILL_SPEED;
    const use = this.input.useHeld;
    if (this.bombPhase === 'live' && this.localTeam === BOMB_TEAM_ATTACK && !this.bombLocalDead && this.bombCarrier === 'player') {
      const site = siteAt(data, this.player.pos);
      if (site && use && still) {
        this.bombPlantProgress = Math.min(1, this.bombPlantProgress + dt / BOMB_PLANT_TIME);
        if (this.bombPlantProgress >= 1) {
          this.plantBomb(data, site, 'player');
          return;
        }
      } else {
        this.bombPlantProgress = 0;
      }
    } else {
      this.bombPlantProgress = 0;
    }
    if (this.bombPhase === 'planted' && this.localTeam === BOMB_TEAM_DEFEND && !this.bombLocalDead) {
      if (this.planarDist(this.player.pos, this.bombSpikePos) <= BOMB_DEFUSE_RADIUS + 1.2 && use && still) {
        this.bombDefuseProgress = Math.min(1, this.bombDefuseProgress + dt / BOMB_DEFUSE_TIME);
        if (this.bombDefuseProgress >= 1) {
          this.endBombRound(BOMB_TEAM_DEFEND, 'Spike defused');
          return;
        }
      } else {
        this.bombDefuseProgress = 0;
      }
    } else {
      this.bombDefuseProgress = 0;
    }

    // Team plan: objectives + plant/defuse completions from the bot director.
    const combatants: BombCombatant[] = [
      { id: 'player', team: this.localTeam, pos: this.player.pos, alive: !this.bombLocalDead },
    ];
    for (const b of this.bots.bots) {
      combatants.push({ id: b.state.id, team: b.getTeam(), pos: b.state.pos, alive: b.state.alive, engaged: b.state.alive && b.isEngaged() });
    }
    const res = this.bombDirector?.tick(dt, {
      phase: this.bombPhase,
      data,
      carrierId: this.bombCarrier,
      spikePlanted: this.bombPhase === 'planted',
      plantedSite: this.bombSiteIdx,
      spikePos: this.bombSpikePos,
      combatants,
      playerId: 'player',
    });
    if (!res) return;
    this.bombTargetSite = res.targetSite;
    for (const b of this.bots.bots) {
      const plan = res.plans.get(b.state.id);
      b.setObjective(plan?.objective ?? null, plan?.look ?? null);
    }
    for (const ev of res.events) {
      if (ev.type === 'plant' && this.bombPhase === 'live') {
        this.plantBomb(data, data.sites[ev.siteIdx], ev.botId);
        return;
      }
      if (ev.type === 'defuse' && this.bombPhase === 'planted') {
        this.endBombRound(BOMB_TEAM_DEFEND, 'Spike defused');
        return;
      }
    }
    this.updateBombMarkers();
  }

  private buildBombHud(): BombHud | null {
    if (this.botMode !== 'bomb') return null;
    const data = bombMapFor(mapIdOf(this.map));
    const standing = data ? siteAt(data, this.player.pos) : null;
    const planted = this.bombSpikeState === 'planted';
    const nearSpike = this.planarDist(this.player.pos, this.bombSpikePos) <= BOMB_DEFUSE_RADIUS + 1.2;
    let prompt: 'plant' | 'defuse' | null = null;
    let progress = 0;
    if (!this.bombLocalDead && this.bombPhase === 'live' && this.localTeam === BOMB_TEAM_ATTACK && this.bombCarrier === 'player' && standing) {
      prompt = 'plant';
      progress = this.bombPlantProgress;
    } else if (!this.bombLocalDead && this.bombPhase === 'planted' && this.localTeam === BOMB_TEAM_DEFEND && nearSpike) {
      prompt = 'defuse';
      progress = this.bombDefuseProgress;
    }
    return {
      phase: this.bombPhase,
      round: Math.max(1, this.bombRound),
      score: [this.bombWins[0], this.bombWins[1]],
      toWin: BOMB_ROUNDS_TO_WIN,
      timer: this.bombTimer,
      planted,
      site: planted ? data?.sites[this.bombSiteIdx]?.id ?? null : standing?.id ?? null,
      youCarry: this.bombCarrier === 'player' && !this.bombLocalDead,
      spikeDropped: this.bombSpikeState === 'dropped',
      prompt,
      progress,
      message: this.bombMessage,
      youDead: this.bombLocalDead,
      attacker: (this.localTeam ?? BOMB_TEAM_ATTACK) === BOMB_TEAM_ATTACK,
    };
  }

  // Two site rings + the spike body, rebuilt with the arena. The rings read the
  // plant zones; the spike shows only when it is on the ground or planted.
  private buildBombMarkers() {
    if (this.bombProps) {
      this.scene.remove(this.bombProps);
      disposeGroup(this.bombProps);
      this.bombProps = null;
      this.bombSpikeMesh = null;
      this.bombRingMats = [];
    }
    const data = bombMapFor(mapIdOf(this.map));
    if (!data) return;
    const group = new ENG.Group();
    for (const site of data.sites) {
      const mat = new ENG.MeshStandardMaterial({
        color: 0xe0a24a,
        emissive: 0xe0a24a,
        emissiveIntensity: 0.7,
        roughness: 0.45,
        metalness: 0.1,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
      });
      const ring = new ENG.Mesh(new ENG.TorusGeometry(site.radius, 0.09, 8, 72), mat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(site.center.x, site.center.y + 0.06, site.center.z);
      group.add(ring);
      this.bombRingMats.push(mat);
      // A thin floor disc makes the zone read from a distance without a map UI.
      const disc = new ENG.Mesh(
        new ENG.CylinderGeometry(site.radius, site.radius, 0.015, 48),
        new ENG.MeshBasicMaterial({ color: 0xe0a24a, transparent: true, opacity: 0.07, depthWrite: false }),
      );
      disc.position.set(site.center.x, site.center.y + 0.03, site.center.z);
      group.add(disc);
    }
    const spike = new ENG.Mesh(
      new ENG.BoxGeometry(0.4, 0.28, 0.26),
      new ENG.MeshStandardMaterial({ color: 0x2a2420, emissive: 0xffb35a, emissiveIntensity: 1.5, roughness: 0.4 }),
    );
    spike.position.set(0, -100, 0);
    group.add(spike);
    this.bombSpikeMesh = spike;
    this.bombProps = group;
    this.scene.add(group);
    this.updateBombMarkers();
  }

  private updateBombMarkers() {
    if (!this.bombProps) return;
    const data = bombMapFor(mapIdOf(this.map));
    if (!data) return;
    const pulse = 0.6 + Math.sin(this.elapsed * 3) * 0.25;
    this.bombRingMats.forEach((m, i) => {
      const active = this.bombPhase === 'planted' && i === this.bombSiteIdx;
      m.emissiveIntensity = active ? 1.4 + pulse : 0.55 + pulse * 0.25;
      m.opacity = active ? 0.8 : 0.42;
    });
    if (this.bombSpikeMesh) {
      const visible = this.bombSpikeState !== 'carried';
      this.bombSpikeMesh.visible = visible;
      if (visible) {
        this.bombSpikeMesh.position.set(this.bombSpikePos.x, this.bombSpikePos.y + 0.16, this.bombSpikePos.z);
        this.bombSpikeMesh.rotation.y += 0.02;
        (this.bombSpikeMesh.material as ENG.MeshStandardMaterial).emissiveIntensity = this.bombPhase === 'planted' ? 1.2 + pulse * 1.6 : 1.2;
      }
    }
  }

  private rebuildBots() {
    if (!this.bots) return; // not spawned yet — applyBotsState() will use the new values
    this.bots.dispose(this.scene);
    this.bots = null;
    this.bombDirector = null;
    this.botDeathCounts.clear();
    this.botFrags.clear();
    this.botShotsFired.clear();
    this.botShotsHit.clear();
    this.applyBotsState();
  }

  // Tint + full-bright the arena surfaces (Ratz-style world color).
  setWorldStyle(colorHex: string, brightness: number) {
    this.worldColor.set(colorHex);
    this.worldBrightness = brightness;
    this.applyWorldStyle();
  }

  private applyWorldStyle() {
    const tint = this.worldColor;
    const intensity = this.worldBrightness * 1.6;
    this.mapMesh.traverse((obj) => {
      const mat = (obj as ENG.Mesh).material;
      const apply = (m: ENG.Material) => {
        const sm = m as ENG.MeshStandardMaterial;
        if (!sm.isMeshStandardMaterial || !sm.emissiveMap) return; // textured surfaces only
        sm.color.copy(tint);
        sm.emissive.copy(tint);
        sm.emissiveIntensity = intensity;
      };
      if (Array.isArray(mat)) mat.forEach(apply);
      else if (mat) apply(mat);
    });
  }

  // Make enemies glow a bright colour for visibility (null = natural).
  setEnemyStyle(colorHex: string | null) {
    this.enemyColor = colorHex ? new ENG.Color(colorHex) : null;
    this.applyEnemyStyle();
  }

  // Outline enemies in a colour + pixel width for visibility (accessibility,
  // available to everyone — like bright enemies). Depth-tested: never through walls.
  setEnemyOutline(on: boolean, colorHex: string, widthPx: number) {
    if (!on) {
      this.clearEnemyOutlines();
      this.outlineStyle?.dispose();
      this.outlineStyle = null;
      return;
    }
    const style = (this.outlineStyle ??= new OutlineStyle());
    style.setColor(/^#[0-9a-f]{6}$/i.test(colorHex) ? colorHex : '#ffffff');
    style.setWidth(widthPx);
  }

  private clearEnemyOutlines() {
    for (const o of this.outlines.values()) o.dispose();
    this.outlines.clear();
  }

  // Attach / show / hide / prune outline hulls to match this frame's enemies:
  // FFA/Duel = every other combatant; TDM = the other team. Hidden while the
  // body is dying (the finisher looks mustn't be traced) or dead; the body's
  // own hides (first-person spectate, replays) apply through the scene graph.
  private syncEnemyOutlines() {
    const style = this.outlineStyle;
    if (!style) return;
    style.syncViewport(this.renderer);
    const frame = ++this.outlineFrame;
    const tdm = this.netMode === 'tdm' && this.localTeam != null;
    for (const rp of this.remotePlayers.values()) {
      this.markOutline(rp.body, !(tdm && rp.team === this.localTeam) && rp.deadTimer <= 0, style, frame);
    }
    if (this.bots) {
      for (const b of this.bots.bots) {
        const friend = this.localTeam != null && b.getTeam() === this.localTeam;
        this.markOutline(b.body, !friend && b.state.alive, style, frame);
      }
    }
    for (const [body, o] of this.outlines) {
      if (o.seen === frame) continue;
      o.dispose(); // the combatant left / was rebuilt
      this.outlines.delete(body);
    }
  }

  // ── Trapper: Trip Mines ─────────────────────────────────────────────────
  // Online a mine belongs to the SERVER: this client only asks for one (no
  // coordinates, no damage), the server plants it from your authoritative pose,
  // broadcasts it to the room and resolves the blast — so every player sees the
  // same mine and stepping on it actually kills. Offline (and while alone in an
  // online room with practice bots, which no server ever sees) there is nobody
  // to ask, so the mine is planted and tripped locally against the bots.
  private placeTrap() {
    if (this.net && !this.practiceBots) {
      this.net.sendTrap();
      return;
    }
    this.spawnTrap(this.trapSpot());
  }

  // Where a mine lands: just ahead of you, on the highest floor under that spot
  // (a mine left hanging in mid-air would just float). The server runs the same
  // rule for online mines (server/lined-game.ts handleTrap).
  private trapSpot(): ENG.Vector3 {
    const p = this.player;
    const x = p.pos.x - Math.sin(p.yaw) * TRAP_PLACE_AHEAD;
    const z = p.pos.z - Math.cos(p.yaw) * TRAP_PLACE_AHEAD;
    let y = p.pos.y;
    let floor = -Infinity;
    for (const b of this.map.boxes) {
      if (x < b.min.x - 0.1 || x > b.max.x + 0.1 || z < b.min.z - 0.1 || z > b.max.z + 0.1) continue;
      if (b.max.y <= p.pos.y + 0.4 && b.max.y > floor) floor = b.max.y;
    }
    if (Number.isFinite(floor)) y = floor;
    return new ENG.Vector3(x, y + 0.02, z);
  }

  private spawnTrap(pos: ENG.Vector3, netId?: string) {
    const group = new ENG.Group();
    const accent = new ENG.Color(characterDef(this.character).accent);
    const base = new ENG.Mesh(
      new ENG.CylinderGeometry(0.26, 0.32, 0.07, 18),
      new ENG.MeshBasicMaterial({ color: accent, toneMapped: false }),
    );
    base.position.y = 0.035;
    const ring = new ENG.Mesh(
      new ENG.RingGeometry(0.34, 0.42, 28),
      new ENG.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.7,
        side: ENG.DoubleSide,
        depthWrite: false,
        blending: ENG.AdditiveBlending,
        toneMapped: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    group.add(base, ring);
    group.position.copy(pos);
    this.scene.add(group);
    this.traps.push({ group, ring, pos, armedAt: performance.now() + TRAP_ARM_MS, netId });
    // Offline mines cap at three live; online the server owns the cap and tells
    // us which one expired (trap-gone).
    if (!netId) {
      while (this.traps.filter((t) => !t.netId).length > TRAP_MAX_LIVE) {
        const i = this.traps.findIndex((t) => !t.netId);
        if (i < 0) break;
        this.dropTrap(i);
      }
    }
  }

  private updateTraps() {
    if (!this.traps.length) return;
    const now = performance.now();
    const pulse = (now % 1100) / 1100;
    for (let i = this.traps.length - 1; i >= 0; i--) {
      const trap = this.traps[i];
      const m = trap.ring.material as ENG.MeshBasicMaterial;
      m.opacity = 0.2 + 0.55 * (1 - pulse);
      const s = 1 + pulse * 0.4;
      trap.ring.scale.set(s, s, 1);
      if (now < trap.armedAt) continue;
      // Server-owned mines are triggered (and detonated) by the server.
      if (trap.netId) continue;
      if (!this.trapTriggered(trap.pos)) continue;
      this.dropTrap(i);
      this.detonateTrap(trap.pos);
    }
  }

  // Any enemy body inside the trigger radius sets the mine off (teammates and
  // the dead don't).
  private trapTriggered(pos: ENG.Vector3): boolean {
    const near = (x: number, y: number, z: number) =>
      Math.hypot(x - pos.x, z - pos.z) < TRAP_RADIUS && Math.abs(y - pos.y) < 2.2;
    for (const b of this.bots?.bots ?? []) {
      if (!b.state.alive) continue;
      if (this.localTeam != null && b.getTeam() === this.localTeam) continue;
      if (near(b.state.pos.x, b.state.pos.y, b.state.pos.z)) return true;
    }
    for (const rp of this.remotePlayers.values()) {
      if (rp.deadTimer > 0) continue;
      if (this.localTeam != null && rp.team === this.localTeam) continue;
      if (near(rp.group.position.x, rp.group.position.y, rp.group.position.z)) return true;
    }
    return false;
  }

  private detonateTrap(at: ENG.Vector3) {
    this.spawnKillEffect(at, false, this.killEffectStyle);
    this.audio.play('kill', 0.5);
    this.addShake(SHAKE_KILL * 0.6);
    // Tight and lethal: stepping on a mine is a kill, not a frag's chip damage.
    this.blastBots({ x: at.x, y: at.y, z: at.z }, TRAP_RADIUS + 0.8, 120, 120);
  }

  private dropTrap(i: number) {
    const trap = this.traps[i];
    if (!trap) return;
    this.traps.splice(i, 1);
    this.scene.remove(trap.group);
    trap.group.traverse((obj) => {
      const mesh = obj as ENG.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
  }

  private clearTraps() {
    for (let i = this.traps.length - 1; i >= 0; i--) this.dropTrap(i);
  }

  // A mine the server planted for the room (its echo of ours included): draw it
  // here, and leave triggering to the server.
  private handleNetTrap(t: { id: string; owner: string; x: number; y: number; z: number }) {
    if (this.traps.some((m) => m.netId === t.id)) return;
    this.spawnTrap(new ENG.Vector3(t.x, t.y, t.z), t.id);
  }

  private dropNetTrap(id: string) {
    const i = this.traps.findIndex((m) => m.netId === id);
    if (i >= 0) this.dropTrap(i);
  }

  private handleNetTrapBoom(b: { id: string; x: number; y: number; z: number }) {
    this.dropNetTrap(b.id);
    const at = new ENG.Vector3(b.x, b.y, b.z);
    this.spawnKillEffect(at, false, this.killEffectStyle);
    this.audio.play('kill', 0.5);
    this.addShake(SHAKE_KILL * 0.6);
    // Practice bots are client-side filler the server can't see, so the same
    // blast takes out any bot caught in it.
    this.blastBots({ x: at.x, y: at.y, z: at.z }, TRAP_RADIUS + 0.8, 120, 120);
  }

  // ── Phantom: Cloak ──────────────────────────────────────────────────────
  // The server relays "player X is cloaked for N ms" to the room; every other
  // client hides that body for the window. Hit detection is untouched — the
  // cloak hides you, it does not protect you.
  private cloaked(): boolean {
    return this.abilityActiveLeft > 0 && characterDef(this.character).ability === 'cloak';
  }

  private handleNetCloak(id: string, ms: number) {
    if (!id || id === this.net?.clientId) return; // our own body isn't drawn
    const until = performance.now() + Math.max(0, Math.min(10_000, ms));
    this.cloakUntil.set(id, until);
    this.remotePlayers.get(id)?.setCloaked(true);
  }

  // Apply / expire the remote cloaks once a frame. Derived from the map every
  // frame, so a relay that arrives before we've built that player's avatar still
  // hides them the moment it appears.
  private syncCloaks() {
    const now = performance.now();
    for (const [id, until] of this.cloakUntil) if (until <= now) this.cloakUntil.delete(id);
    for (const [id, rp] of this.remotePlayers) rp.setCloaked((this.cloakUntil.get(id) ?? 0) > now);
  }


  // Hide (for this frame) the plate of any enemy whose head, chest and knees are
  // all blocked from the camera. Teammates keep their plates. The ray test is
  // cached per combatant for LOS_RECHECK_MS so a full lobby stays cheap.
  private gateEnemyPlates() {
    const now = performance.now();
    const eye = this.camera.position;
    const tdm = this.netMode === 'tdm' && this.localTeam != null;
    const alive = new Set<object>();
    const gate = (key: object, plate: ENG.Sprite, pos: { x: number; y: number; z: number }) => {
      alive.add(key);
      if (!plate.visible) return;
      let c = this.plateLos.get(key);
      if (!c || now - c.at > LOS_RECHECK_MS) {
        c = { at: now + Math.random() * 30, seen: this.bodyInSight(eye, pos) };
        this.plateLos.set(key, c);
      }
      if (c.seen) return;
      plate.visible = false;
      this.plateHidden.push(plate);
    };
    for (const rp of this.remotePlayers.values()) {
      if (tdm && rp.team === this.localTeam) continue;
      gate(rp, rp.plate, rp.group.position);
    }
    if (this.bots) {
      for (const b of this.bots.bots) {
        if (this.localTeam != null && b.getTeam() === this.localTeam) continue;
        gate(b, b.plate, b.state.pos);
      }
    }
    for (const k of this.plateLos.keys()) if (!alive.has(k)) this.plateLos.delete(k);
  }

  private bodyInSight(eye: ENG.Vector3, feet: { x: number; y: number; z: number }): boolean {
    for (const h of LOS_SAMPLE_HEIGHTS) {
      const dx = feet.x - eye.x;
      const dy = feet.y + h - eye.y;
      const dz = feet.z - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1e-3) return true;
      const dir = { x: dx / dist, y: dy / dist, z: dz / dist };
      let blocked = false;
      for (const b of this.map.boxes) {
        const t = rayAabb(eye, dir, b);
        if (t !== null && t > 0.05 && t < dist - 0.1) {
          blocked = true;
          break;
        }
      }
      if (!blocked) return true;
    }
    return false;
  }

  private markOutline(
    body: Character | null,
    show: boolean,
    style: OutlineStyle,
    frame: number,
    map: Map<Character, CharacterOutline> = this.outlines,
  ) {
    if (!body) return; // capsule fallback: no hull
    let o = map.get(body);
    if (!o) {
      if (!show) return; // attach lazily, only to bodies that need one
      o = new CharacterOutline(body, style);
      map.set(body, o);
    }
    o.seen = frame;
    o.setVisible(show);
  }

  // Equipped kill-effect cosmetic (the explosion that plays at YOUR frags).
  // Cosmetic-only; unknown IDs fall back to the default so a stale/forged value
  // can never break rendering.
  setKillEffect(id: string) {
    this.killEffectStyle = isKillEffectStyle(id) ? id : DEFAULT_KILL_EFFECT;
    this.net?.setLocalKillEffect(this.killEffectStyle);
  }

  // A stable per-bot finisher so solo play shows the whole range of death
  // animations (and what's worth unlocking) without any netcode.
  private botFinisher(botId: string): KillEffectStyle {
    const pool = KILL_EFFECTS.filter((k) => k.source.type !== 'admin');
    return pool[hashStr(botId) % pool.length].id;
  }

  // Equipped rail-beam color cosmetic — recolors the local player's beam, and is
  // echoed to the server so other players + spectators see it on this beam too.
  setRailColor(id: string) {
    const safe = isRailColor(id) ? id : DEFAULT_RAIL_COLOR;
    const c = railColorById(safe);
    this.weapon.setBeamColors(c.data.core, c.data.helix, c.mode);
    this.net?.setLocalRailColor(safe);
  }

  // Crosshair (a share-code string) — echoed so a spectator can render the same
  // reticle. Cosmetic-only on this client (the React HUD draws the local one).
  setCrosshairCode(code: string) {
    this.net?.setLocalCrosshair(typeof code === 'string' ? code : '');
  }

  // Which gun's model the viewmodel should show right now. A replay or a
  // spectator view shows the star's railgun (their held weapon is neither
  // recorded nor broadcast), otherwise it is the gun slot in hand.
  private viewmodelGun(): GunId {
    if (this.spectator || this.replayVmActive || this.viewmodelFinishOverride !== null) return 'rail';
    return this.heldGunModel();
  }

  // The gun the local player is holding. Gun Game's forced tier is included
  // (effectiveWeapon); the blade / frag slots hide the gun, so they keep the
  // last one and the swap back is instant.
  // The item other players should see in this player's hands: the slot-3 melee
  // pick, the slot-4 utility, or the gun actually held (Gun Game tiers included).
  private heldWeaponId(): string {
    if (this.activeSlot === 'melee') return this.localLoadout.melee;
    if (this.activeSlot === 'utility') return this.localLoadout.utility;
    return this.effectiveWeapon();
  }

  // Echo the held item when it changes. Cosmetic only: the server stores it for
  // the meta roster and validates the id; damage and aim stay authoritative.
  private syncHeldWeapon(): void {
    const id = this.heldWeaponId();
    if (id === this.lastHeldWeapon) return;
    this.lastHeldWeapon = id;
    this.net?.setLocalWeapon(id);
  }

  private heldGunModel(): GunId {
    if (this.activeSlot === 'primary' || this.activeSlot === 'secondary') {
      const w = this.effectiveWeapon();
      if (!isMeleeWeapon(w)) this.lastGunModel = w;
    }
    return this.lastGunModel;
  }

  // (Re)build the first-person viewmodel with the equipped finish. Called
  // from the constructor and whenever the finish changes (Locker equip / a
  // spectator switching to a player whose gun skin differs), and whenever the
  // gun in hand changes (see viewmodelGun).
  private buildViewmodel() {
    // Spectators show the WATCHED player's finish; normal play shows the local one.
    const finishId = this.viewmodelFinishOverride ?? this.localRailgunFinish;
    const finish = railgunFinishById(isRailgunFinish(finishId) ? finishId : DEFAULT_RAILGUN_FINISH).data;
    const gun = this.viewmodelGun();
    // Key = the railgun's custom-model key, or the other gun's modelKey (see
    // gun/weapon-models.ts) so a spare is found again on the way back.
    const wantKey = gun === 'rail' ? gunModelKey((finish as { model?: string }).model) : `weapon-${gun}`;
    const hadGun = !!this.viewmodelRail;
    if (this.viewmodelRail) {
      // Same gun model → recolour in place (geometry shared). A different gun
      // (another weapon, or a finish with a custom model) swaps models: the
      // current one is parked as a spare (reused on the way back — replays swap
      // to the star's gun and back).
      if (gunModelKey(this.viewmodelRail.modelKey) === wantKey) {
        this.viewmodelRail.setFinish(finish);
        this.applyViewmodelV3(true);
        return;
      }
      if (this.viewmodel) this.postFx.viewmodel.camera.remove(this.viewmodel);
      this.stashViewmodel(this.viewmodelRail);
      this.viewmodelRail = null;
    }
    const spare = this.vmSpares.get(wantKey);
    if (spare) this.vmSpares.delete(wantKey);
    let vm = spare;
    if (!vm) vm = gun === 'rail' ? buildRailgun(finish) : buildWeaponModel(gun) ?? buildRailgun(finish);
    // Every weapon wears the equipped skin on its own model (the railgun swaps
    // custom geometry, the rest recolour in place — see weapon-models.ts).
    vm.setFinish(finish);
    this.viewmodelRail = vm;
    this.vmGun = gun;
    vm.setLowSpec(this.lowSpec);
    // A brand-new railgun build (not the first gun, which the match-load
    // prewarm covers) stays hidden until its programs compile off the frame.
    // The other guns are plain MeshStandardMaterial on shared geometry, so
    // there is nothing to compile: they swap in immediately.
    const token = ++this.vmWarmToken;
    this.vmWarming = false;
    if (!spare && hadGun && gun === 'rail') {
      this.vmWarming = true;
      void this.postFx
        .prewarm(vm.group, 'viewmodel')
        .catch(() => undefined)
        .then(() => {
          if (token === this.vmWarmToken) this.vmWarming = false;
        });
    }
    this.viewmodel = vm.group;
    this.viewmodel.scale.setScalar(VIEWMODEL_SCALE);
    this.viewmodelGlow = vm.glow;
    this.viewmodelMuzzle = vm.muzzleFlash;
    this.applyViewmodelTransform();
    // Drawn in the viewmodel layer (after the world, depth cleared) so the gun
    // never clips into walls; its camera mirrors the world camera every frame.
    this.postFx.viewmodel.camera.add(this.viewmodel);
    this.applyViewmodelV3(true);
  }

  // Park a detached viewmodel gun for reuse (at most VM_SPARES_MAX; the oldest
  // is freed). Its quality overlays are reset by whoever reuses it (applyFinishLook).
  private stashViewmodel(vm: RailgunModel) {
    const key = gunModelKey(vm.modelKey);
    this.vmSpares.get(key)?.dispose();
    this.vmSpares.delete(key);
    this.vmSpares.set(key, vm);
    while (this.vmSpares.size > VM_SPARES_MAX) {
      const [oldKey, old] = this.vmSpares.entries().next().value as [string, RailgunModel];
      old.dispose();
      this.vmSpares.delete(oldKey);
    }
  }

  // Economy v3: the resolved equipped Looks (drive the finish's sheen / festive /
  // strange counter here, and what the taunt body wears) + the equipped item
  // instance ids, which the server validates and turns into the Looks everyone
  // else sees. Legacy per-slot setters still run for un-migrated consumers.
  setLooks(
    looks: Loadout | undefined,
    uids?: Partial<Record<ItemSlot, string>>,
    strangeKills?: number | null,
  ) {
    this.localLooks = looks;
    this.strangeBase = typeof strangeKills === 'number' ? strangeKills : null;
    const tokens = looks || uids ? loadoutTokens(looks, uids) : undefined;
    const key = tokens ? tokens.join(',') : '';
    if (key !== this.localUidsKey) {
      this.localUidsKey = key;
      this.localTokens = tokens;
      this.net?.setLocalLoadout(tokens);
    }
    this.applyViewmodelV3(true);
  }

  // Push the finish Look + this life's streak + the Strange counter onto the
  // first-person gun. The setters are the VFX track's (optional until merged).
  private applyViewmodelV3(force = false) {
    const vm = this.viewmodelRail;
    if (!vm || this.viewmodelFinishOverride) return;
    const streak = this.medals.currentStreak;
    const frags = this.net ? this.net.localFrags : this.playerFrags;
    const strange = this.strangeBase === null ? null : this.strangeBase + frags;
    if (force) {
      applyFinishLook(vm, this.localLooks?.finish);
      this.vmStreakShown = -1;
      this.vmStrangeShown = -2;
    }
    if (streak !== this.vmStreakShown) {
      this.vmStreakShown = streak;
      asV3(vm).setStreak?.(streak);
    }
    const sk = strange ?? -1;
    if (sk !== this.vmStrangeShown) {
      this.vmStrangeShown = sk;
      asV3(vm).setStrangeKills?.(strange);
    }
  }

  // ── Weapon inspect ──────────────────────────────────────────────────────
  // Inspect key: swing the first-person railgun up and turn it to show the side
  // and top (viewmodel-motion.ts). Purely cosmetic and never a disadvantage:
  // firing, zooming, dying or taunting cancels it at once, and it won't start in
  // the first 0.2 s after a shot.
  setInspectListener(fn: ((active: boolean, strangeKills: number | null) => void) | null) {
    this.inspectListener = fn;
  }

  private currentStrangeKills(): number | null {
    if (this.strangeBase === null) return null;
    return this.strangeBase + (this.net ? this.net.localFrags : this.playerFrags);
  }

  tryInspect(): boolean {
    if (this.spectator || !this.locked || this.matchOver || this.vote || this.killcam || this.replay) return false;
    if (this.chatOpen || this.taunt || this.hideViewmodel || this.viewmodelMotion.inspecting) return false;
    if (performance.now() - this.lastShotMs < 200) return false;
    if (this.wantZoom) return false;
    this.viewmodelMotion.startInspect(this.reducedEffects);
    return true;
  }

  // ── Taunts ──────────────────────────────────────────────────────────────
  // Taunt key: play your equipped emote in-match. The camera swings out to a
  // third-person orbit around your body (wall-clamped along the line from your
  // eyes, so it never shows anything you couldn't have seen from where you
  // stand), you can't fire, movement is locked for the clip, jump cancels.
  // Returns whether a taunt started. 3 s cooldown.
  tryTaunt(): boolean {
    if (this.spectator || !this.locked || this.matchOver || this.vote || this.killcam || this.replay) return false;
    if (this.chatOpen || this.taunt || this.inCountdown) return false;
    if (!this.player.onGround) return false;
    const now = performance.now();
    if (now < this.tauntCooldownUntil) return false;
    if (!this.botModel) return false; // the combatant model isn't loaded yet
    const look = this.localLooks?.emote ?? { d: this.localEmote };
    return this.startTaunt(emoteKindOfLook(look), look, now);
  }

  private startTaunt(kind: AnyEmoteKind, look: Look | undefined, now: number): boolean {
    if (!this.botModel) return false;
    this.viewmodelMotion.cancelInspect(true);
    let body = this.tauntBody;
    if (!body) {
      body = new RemotePlayer('local-taunt', this.playerName, this.scene, this.botModel);
      body.hidePlate();
      body.setLocalShown(false);
      this.tauntBody = body;
    }
    body.team = this.localTeam;
    this.applyRemoteColor(body);
    // Dress the body in what you have equipped (Looks when the hub provides them).
    const p = this.player.pos;
    body.apply(this.localSnapshot(), 0);
    body.group.position.set(p.x, p.y, p.z);
    const dur = emoteClip(kind).duration;
    body.setStreak(this.medals.currentStreak);
    body.playTaunt(kind, look, dur);
    this.tauntCooldownUntil = now + TAUNT_COOLDOWN_MS;
    this.taunt = { kind, look, t: 0, dur, blend: 0, orbit: 0, dist: 0, cancelled: false };
    this.net?.sendTaunt();
    this.recorder.logTaunt('you', look);
    return true;
  }

  // The local player as a RemotePlayer snapshot (cosmetics only) so the taunt
  // body resolves its look exactly like everyone else's view of you.
  private localSnapshot() {
    const p = this.player.pos;
    return {
      id: 'local-taunt',
      name: this.playerName,
      pos: { x: p.x, y: p.y, z: p.z },
      yaw: this.player.yaw,
      pitch: 0,
      frags: 0,
      deaths: 0,
      invulnMs: 0,
      team: this.localTeam,
      hat: this.localHat,
      unusual: this.localUnusual,
      emote: this.localEmote,
      nameColor: this.localNameColor,
      spawnEffect: this.localSpawnEffect,
      title: this.localTitle,
      railColor: this.net?.localRailColor ?? 'rail.cyan',
      railgunFinish: this.localRailgunFinish,
      weapon: this.heldWeaponId(),
      crosshair: '',
      looks: this.localLooks,
      ping: 0,
      admin: false,
      verified: false,
      receivedAt: 0,
    };
  }

  // Jump out of a taunt: movement is yours again this tick; the camera glides home.
  private cancelTaunt() {
    if (this.taunt) this.taunt.cancelled = true;
  }

  private abortTaunt() {
    if (!this.taunt) return;
    this.taunt = null;
    this.tauntBody?.endTaunt();
    this.tauntBody?.setLocalShown(false);
  }

  // Third-person orbit for the taunt, blended over the first-person camera that
  // render() just set. (ex,ey,ez) is the eye; dt is the real frame time.
  private applyTauntCamera(ex: number, ey: number, ez: number) {
    const T = this.taunt;
    if (!T) return;
    const dt = this.frameDt;
    T.t += dt;
    const leaving = T.cancelled || T.t >= T.dur - TAUNT_OUT_SEC;
    // Ranked / Duel: the emote still plays for everyone else, but YOUR camera never
    // leaves first person.
    const camOff = this.ranked || (this.net ? this.netMode : this.botMode) === 'duel';
    T.blend += ((leaving || camOff ? 0 : 1) - T.blend) * (1 - Math.exp(-(leaving ? 12 : 6) * dt));
    T.orbit += dt * TAUNT_ORBIT_SPEED * Math.min(1, T.t / 0.6);
    const s = T.blend * T.blend * (3 - 2 * T.blend);
    // Orbit centre = body centre; start behind you, sweep round the side.
    const cx = ex;
    const cy = ey - EYE_HEIGHT + 1.0;
    const cz = ez;
    // Sweep behind → side → behind (never round to the front, which would look back
    // over what's behind you).
    const th = this.player.yaw + TAUNT_MAX_SWING * Math.sin(T.orbit);
    const dx = cx + Math.sin(th) * TAUNT_ORBIT_RADIUS - ex;
    const dy = cy + TAUNT_ORBIT_RISE - ey;
    const dz = cz + Math.cos(th) * TAUNT_ORBIT_RADIUS - ez;
    const len = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / len;
    const ny = dy / len;
    const nz = dz / len;
    // Line of sight from the EYE: never farther than the nearest wall along the
    // way (shrinks instantly, grows back smoothly — so it can't poke through).
    // Sphere sweep: each wall box is inflated by the margin and the eye→camera ray
    // tested against it, so the camera can't graze a corner or slip through a crack.
    // t === 0 means the eye is already inside the inflated box (hugging a wall):
    // the camera stays at the eye (allowed 0), never passes through.
    const d = { x: nx, y: ny, z: nz };
    const o = { x: ex, y: ey, z: ez };
    const M = TAUNT_WALL_MARGIN;
    let allowed = len;
    for (const b of this.map.boxes) {
      const t = rayAabb(o, d, {
        min: { x: b.min.x - M, y: b.min.y - M, z: b.min.z - M },
        max: { x: b.max.x + M, y: b.max.y + M, z: b.max.z + M },
      });
      if (t !== null && t < allowed) allowed = Math.max(0, t);
    }
    if (T.blend > 0.02) this.hideUnseenFromEye(ex, ey, ez);
    T.dist = allowed < T.dist ? allowed : T.dist + (allowed - T.dist) * (1 - Math.exp(-10 * dt));
    const reach = T.dist * s;
    const cam = this.camera;
    this.tmpQ1.copy(cam.quaternion); // the first-person view (set just before this call)
    this.tmpV3.set(ex + nx * reach, ey + ny * reach, ez + nz * reach);
    // Look at the body from the orbit point.
    this.tmpV3b.set(cx, cy + 0.35, cz);
    this.tmpM4.lookAt(this.tmpV3, this.tmpV3b, cam.up);
    this.tmpQ2.setFromRotationMatrix(this.tmpM4);
    cam.position.copy(this.tmpV3);
    cam.quaternion.slerpQuaternions(this.tmpQ1, this.tmpQ2, s);
    // Your body appears once the camera has pulled clear of it, and leaves as it returns.
    const body = this.tauntBody;
    if (body) {
      // Pinned against a wall the camera collapses to your eyes: don't draw the body over the lens.
      body.setLocalShown(s > 0.3 && reach > 0.7);
      const p = this.player.pos;
      body.driveLocal(p.x, p.y, p.z, this.player.yaw, dt);
    }
    if (T.t >= T.dur || (T.cancelled && T.blend < 0.02)) {
      this.taunt = null;
      body?.endTaunt();
      body?.setLocalShown(false);
    }
  }

  // Killcam showcase: hide the killer's nameplate while they're on camera (the
  // killcam card names them), restore it after.
  private showcasePlate(t: { setPlateSuppressed(off: boolean): void } | null) {
    if (this.showcasedPlate === t) return;
    this.showcasedPlate?.setPlateSuppressed(false);
    this.showcasedPlate = t;
    t?.setPlateSuppressed(true);
  }

  // Killcam showcase camera (see KILLCAM_*): frame the killer's full body from a
  // slightly low angle on a slow arc round them. The lens distance is clamped by
  // a sphere sweep from the killer out to the lens, so it never sits in a wall —
  // blocked, it pulls in toward them (instantly), and eases back out when clear.
  private placeKillcamCamera(kc: KillcamState) {
    const killer = this.remotePlayers.get(kc.killerId);
    const killerBot = killer ? null : this.bots?.bots.find((b) => b.state.id === kc.killerId);
    this.showcasePlate(killer ?? killerBot ?? null);
    const feet = killer ? killer.group.position : killerBot ? killerBot.state.pos : kc.deathPos;
    const dt = this.frameDt;
    const look = this.killcamLookAt;
    if (this.killcamFor !== kc) {
      // A new death: snap onto the killer and start the arc on your side of them.
      this.killcamFor = kc;
      look.set(feet.x, feet.y, feet.z);
      const dx = kc.deathPos.x - feet.x;
      const dz = kc.deathPos.z - feet.z;
      const side = Math.hypot(dx, dz) < 0.5 ? 0 : Math.atan2(dx, dz);
      // Your side first; if a wall crowds that arc, the first side with room
      // (a quarter turn either way, then behind them).
      let best = side;
      let bestRoom = -1;
      for (const off of [0, 0.8, -0.8, Math.PI]) {
        const room = this.killcamRoom(feet.x, feet.y + KILLCAM_FOCUS_Y, feet.z, side + off, KILLCAM_DIST_FROM);
        if (room > bestRoom + 0.25) {
          best = side + off;
          bestRoom = room;
        }
        if (room >= KILLCAM_DIST_FROM - 0.05) break;
      }
      this.killcamBaseYaw = best;
      this.killcamReach = Math.min(KILLCAM_DIST_FROM, bestRoom);
    } else if (Math.abs(feet.x - look.x) + Math.abs(feet.y - look.y) + Math.abs(feet.z - look.z) > 6) {
      // They respawned elsewhere mid-killcam: cut to them, don't fly across the map.
      look.set(feet.x, feet.y, feet.z);
      this.killcamReach = Infinity; // snaps to the room below
    } else {
      // Follow them smoothly (real dt → frame-rate independent); height tracks
      // tighter so a jump or a drop never leaves them out of frame.
      const a = 1 - Math.exp(-7 * dt);
      const ay = 1 - Math.exp(-16 * dt);
      look.x += (feet.x - look.x) * a;
      look.y += (feet.y - look.y) * ay;
      look.z += (feet.z - look.z) * a;
    }
    const u = kc.total > 0 ? Math.min(1, Math.max(0, 1 - kc.remaining / kc.total)) : 0;
    const e = u * u * (3 - 2 * u);
    const yaw = this.killcamBaseYaw + KILLCAM_ARC * (e - 0.5);
    const dist = KILLCAM_DIST_FROM + (KILLCAM_DIST_TO - KILLCAM_DIST_FROM) * e;
    // Ray from the focus point (their chest) out to the wanted lens position,
    // clamped to the room the walls leave (sphere sweep, see killcamRoom).
    const fx = look.x;
    const fy = look.y + KILLCAM_FOCUS_Y;
    const fz = look.z;
    const allowed = this.killcamRoom(fx, fy, fz, yaw, dist);
    this.killcamReach = allowed < this.killcamReach
      ? allowed
      : this.killcamReach + (allowed - this.killcamReach) * (1 - Math.exp(-4 * dt));
    const dir = this.killcamDir;
    const r = this.killcamReach;
    this.camera.position.set(fx + dir.x * r, fy + dir.y * r, fz + dir.z * r);
    this.tmpV3b.set(fx, fy, fz);
    this.camera.lookAt(this.tmpV3b);
    // Keep the frame on the killer: other players are left out of the shot.
    this.hideOthersForKillcam(killer?.group ?? killerBot?.group ?? null);
  }

  // How far the killcam lens can sit from the focus point (fx,fy,fz) along the
  // arc direction `yaw` (dropping to KILLCAM_CAM_Y) before a wall, up to `dist`.
  // Sphere sweep: every wall box inflated by the margin, so the lens can't graze
  // a corner or slip through a crack. Leaves the unit direction in killcamDir.
  private killcamRoom(fx: number, fy: number, fz: number, yaw: number, dist: number): number {
    const d = this.killcamDir;
    d.x = Math.sin(yaw) * dist;
    d.y = KILLCAM_CAM_Y - KILLCAM_FOCUS_Y;
    d.z = Math.cos(yaw) * dist;
    const len = Math.hypot(d.x, d.y, d.z);
    d.x /= len;
    d.y /= len;
    d.z /= len;
    const o = this.killcamOrigin;
    o.x = fx;
    o.y = fy;
    o.z = fz;
    const M = KILLCAM_WALL_MARGIN;
    const box = this.tmpBox;
    let room = len;
    for (const b of this.map.boxes) {
      box.min.x = b.min.x - M; box.min.y = b.min.y - M; box.min.z = b.min.z - M;
      box.max.x = b.max.x + M; box.max.y = b.max.y + M; box.max.z = b.max.z + M;
      const t = rayAabb(o, d, box);
      if (t !== null && t < room) room = Math.max(0, t);
    }
    return room;
  }

  private hideOthersForKillcam(keep: ENG.Object3D | null) {
    const hide = (g: ENG.Object3D) => {
      if (g === keep || !g.visible) return;
      g.visible = false;
      this.replayHidden.push(g);
    };
    for (const rp of this.remotePlayers.values()) hide(rp.group);
    if (this.bots) for (const b of this.bots.bots) hide(b.group);
  }

  // FAIRNESS: the taunt camera must never reveal anything the first-person eye
  // couldn't see. Any opponent with no clear line from the EYE to head, chest or
  // feet is hidden for this frame (restored right after the draw), so the orbit
  // can't scout around corners or through gaps.
  private hideUnseenFromEye(ex: number, ey: number, ez: number) {
    const check = (g: ENG.Object3D) => {
      if (!g.visible) return;
      const p = g.position;
      for (const dy of [0.25, 1.0, 1.7]) {
        const dx = p.x - ex;
        const dyy = p.y + dy - ey;
        const dz = p.z - ez;
        const dist = Math.hypot(dx, dyy, dz);
        if (dist < 1e-3) return;
        const dir = { x: dx / dist, y: dyy / dist, z: dz / dist };
        let blocked = false;
        for (const b of this.map.boxes) {
          const t = rayAabb({ x: ex, y: ey, z: ez }, dir, b);
          if (t !== null && t > 0 && t < dist - 0.05) { blocked = true; break; }
        }
        if (!blocked) return; // seen from the eye
      }
      g.visible = false;
      this.tauntHidden.push(g);
    };
    for (const rp of this.remotePlayers.values()) check(rp.group);
    if (this.bots) for (const b of this.bots.bots) check(b.group);
  }

  // Someone else taunted: play their emote clip on their body (+ aura).
  private handleNetTaunt(id: string, look: Look | undefined) {
    if (id === this.net?.clientId) return; // ours already plays locally
    const rp = this.remotePlayers.get(id);
    if (!rp) return;
    const l = look ?? this.net?.remotes.get(id)?.looks?.emote;
    const kind = emoteKindOfLook(l);
    rp.playTaunt(kind, l, emoteClip(kind).duration);
    this.recorder.logTaunt(id, l);
  }

  // Equipped railgun finish (gun skin) — recolors the local viewmodel and is
  // echoed so the 3rd-person gun on this player uses the same skin for others.
  setRailgunFinish(id: string) {
    const next = isRailgunFinish(id) ? id : DEFAULT_RAILGUN_FINISH;
    this.net?.setLocalRailgunFinish(next);
    if (next === this.localRailgunFinish) return;
    this.localRailgunFinish = next;
    if (!this.viewmodelFinishOverride) this.buildViewmodel();
  }

  // Equipped hat — worn on the local player's model (seen by others online + in
  // the killcam). Stored here; the net layer broadcasts it so remotes render it.
  setHat(id: string) {
    this.localHat = isHat(id) ? id : DEFAULT_HAT;
    this.net?.setLocalHat(this.localHat);
  }

  // Equipped unusual particle effect — broadcast so remotes render it on your hat.
  setUnusual(id: string) {
    this.localUnusual = isUnusual(id) ? id : DEFAULT_UNUSUAL;
    this.net?.setLocalUnusual(this.localUnusual);
  }

  // Equipped podium emote — broadcast so remotes show it on the results podium.
  setEmote(id: string) {
    this.localEmote = isEmote(id) ? id : DEFAULT_EMOTE;
    this.net?.setLocalEmote(this.localEmote);
  }

  // Equipped nameplate color — broadcast so other players see your tinted name.
  setNameColor(id: string) {
    this.localNameColor = isNameColor(id) ? id : DEFAULT_NAME_COLOR;
    this.net?.setLocalNameColor(this.localNameColor);
  }

  // Equipped spawn-in effect — broadcast so others see your materialize style,
  // and used locally for your own + bots' respawns.
  setSpawnEffect(id: string) {
    this.localSpawnEffect = isSpawnEffect(id) ? id : DEFAULT_SPAWN_EFFECT;
    this.net?.setLocalSpawnEffect(this.localSpawnEffect);
  }

  // Equipped title flair — broadcast so others see it under your name on the
  // nameplate + scoreboard (and on your killcard).
  setTitle(id: string) {
    this.localTitle = isTitle(id) ? id : DEFAULT_TITLE;
    this.net?.setLocalTitle(this.localTitle);
  }

  // Your playercard (built client-side from your profile + card settings).
  // Broadcast so the victim's killcam shows it when you frag them.
  setCardPayload(card: CardPayload) {
    this.localCard = card;
    this.net?.setLocalCard(card);
  }

  // Accessibility: when on, suppress camera shake + full-screen kill flash and
  // swap the 3D kill burst for a small spark (WCAG vestibular / flashing). The
  // hit marker, kill-confirm text, killfeed, and SFX still fire (informational).
  setReducedEffects(v: boolean) {
    this.reducedEffects = v;
    setCharacterFxQuality({ reducedEffects: v }); // fewer gib chunks, no bounce
    setRailgunReducedEffects(v); // animated finishes + coil shimmer hold still
    setRailBeamsReduced(v); // muted white-hot flash, no helix sparkle
  }

  private applyEnemyStyle() {
    if (this.bots) for (const b of this.bots.bots) b.setHighlight(this.enemyColor);
    // Remotes may be team-colored (TDM) — recolor through the team-aware path so
    // the enemy-color setting doesn't clobber team identification.
    this.recolorRemotes();
  }

  // CTF flags: a slim pole with a team-coloured cloth, one per team. The server
  // owns where they are; this only renders them (and hides them in other modes).
  private buildFlagMarkers() {
    if (this.flagGroup) {
      this.scene.remove(this.flagGroup);
      disposeGroup(this.flagGroup);
      this.flagGroup = null;
      this.flagPoles = [];
    }
    const spawns = this.map.spawns;
    if (spawns.length < 2) return;
    let west = spawns[0];
    let east = spawns[0];
    for (const sp of spawns) {
      if (sp.x < west.x) west = sp;
      if (sp.x > east.x) east = sp;
    }
    const group = new ENG.Group();
    group.name = 'ctf-flags';
    this.flagPoles = [0, 1].map((team) => {
      const g = new ENG.Group();
      const color = new ENG.Color(TEAM_COLORS[team]);
      const pole = new ENG.Mesh(
        new ENG.CylinderGeometry(0.06, 0.06, 2.9, 8),
        new ENG.MeshBasicMaterial({ color: 0xdfe8f4 }),
      );
      pole.position.y = 1.45;
      const cloth = new ENG.Mesh(
        new ENG.PlaneGeometry(1.05, 0.62),
        new ENG.MeshBasicMaterial({ color, side: ENG.DoubleSide }),
      );
      cloth.position.set(0.52, 2.5, 0);
      const ring = new ENG.Mesh(
        new ENG.RingGeometry(0.9, 1.15, 28),
        new ENG.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: ENG.DoubleSide }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.03;
      g.add(pole, cloth, ring);
      g.userData.team = team;
      const base = team === 0 ? west : east;
      g.position.set(base.x, base.y, base.z);
      group.add(g);
      return { team, group: g };
    });
    group.visible = this.netMode === 'ctf';
    this.flagGroup = group;
    this.scene.add(group);
  }

  // Place the flags from the server's mode-state: a carried flag rides its
  // carrier's live (interpolated) position, otherwise it sits where it was.
  private updateFlagMarkers() {
    const group = this.flagGroup;
    if (!group) return;
    const ctf = this.net?.modeState?.ctf;
    group.visible = !!ctf;
    if (!ctf) return;
    for (const flag of this.flagPoles) {
      const f = ctf.flags.find((x) => x.team === flag.team);
      if (!f) continue;
      let x = f.x;
      let y = f.y;
      let z = f.z;
      if (f.state === 'carried' && f.carrierId) {
        if (f.carrierId === this.net?.clientId) {
          x = this.player.pos.x;
          y = this.player.pos.y;
          z = this.player.pos.z;
        } else {
          const rp = this.remotePlayers.get(f.carrierId);
          if (rp) {
            x = rp.group.position.x;
            y = rp.group.position.y;
            z = rp.group.position.z;
          }
        }
        y += 1.6; // carried high on the back, readable across the arena
      }
      flag.group.position.set(x, y, z);
    }
  }

  // Swap the arena in place (keeps the renderer/canvas — a second WebGL context
  // can't be created on the same canvas, so we rebuild scene contents instead).
  setMap(map: ArenaMap) {
    if (map === this.map) return;
    this.map = map;
    this.clearTraps(); // mines belong to the old geometry
    this.scene.remove(this.mapMesh);
    disposeGroup(this.mapMesh);
    this.mapMesh = buildMapMesh(map);
    applyMapShadowFlags(this.mapMesh, map);
    this.scene.add(this.mapMesh);
    this.buildFlagMarkers();
    this.buildBombMarkers();
    this.applyWorldStyle(); // re-tint the freshly-built materials
    // Room reverb + floor surface + ambience bed (crossfades if running).
    this.audio.setMap(mapIdOf(map));
    this.motionSfx.clear();
    this.footfallSeen.clear();
    // Reset the local player onto the new spawn.
    this.player.pos = { ...map.spawn };
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;
    // Clear transient visuals tied to the old geometry (keep the FX pools +
    // lights — see EffectsManager.clear).
    this.weapon.disposeAll(this.scene);
    this.effects.clear(this.scene);
    this.killcam = null;
    // Rebuild bots for the new layout.
    if (this.bots) {
      this.bots.dispose(this.scene);
      this.bots = new BotManager(
        this.scene,
        this.map,
        this.botCount,
        this.map.spawn,
        this.botModel,
        this.botDifficulty,
      );
      this.botDeathCounts.clear();
      this.botFrags.clear();
      this.botShotsFired.clear();
      this.botShotsHit.clear();
      for (const b of this.bots.bots) {
        this.botDeathCounts.set(b.state.id, 0);
        this.botFrags.set(b.state.id, 0);
        this.botHp.set(b.state.id, PLAYER_MAX_HP);
      }
      this.applyEnemyStyle();
    }
    this.emitHud();
  }

  setMultiplayer(opts: { enabled: boolean; url: string; roomId?: string; spectate?: boolean }) {
    this.wantMultiplayer = opts.enabled;
    this.multiplayerUrl = opts.url;
    this.multiplayerRoomId = opts.roomId ?? '';
    this.spectator = opts.enabled && !!opts.spectate;
    if (this.spectator) {
      this.matchOver = false;
      this.killcam = null;
    } else {
      this.spectatedId = null;
      this.freecam = false;
      this.viewmodelFinishOverride = null;
    }
    this.applyMultiplayerState();
  }

  // ── Spectator controls (no-ops outside spectator mode) ──────────────────
  isSpectator(): boolean {
    return this.spectator;
  }

  // The ordered list of players a spectator can watch (stable: by id), built from
  // the authoritative meta roster so a player hidden mid-killcam keeps their slot.
  private spectateList(): { id: string; name: string }[] {
    if (!this.net) return [];
    return this.net
      .roster()
      .map((r) => ({ id: r.id, name: r.name }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  // Switch the watched player by a signed step (next/prev), wrapping around.
  private cycleSpectated(dir: number) {
    const list = this.spectateList();
    if (list.length === 0) { this.setSpectated(null); return; }
    const cur = list.findIndex((p) => p.id === this.spectatedId);
    const next = cur < 0 ? 0 : (cur + dir + list.length) % list.length;
    this.setSpectated(list[next].id);
  }

  spectateNext() { this.cycleSpectated(1); }
  spectatePrev() { this.cycleSpectated(-1); }

  // Jump to the Nth watchable player (0-based); ignored if out of range.
  spectateByIndex(i: number) {
    const list = this.spectateList();
    if (i >= 0 && i < list.length) this.setSpectated(list[i].id);
  }

  // ── Freecam (spectators only) ───────────────────────────────────────────
  // A detached camera: look with the mouse, fly with WASD, Space/Ctrl for
  // up/down, Shift for speed. It never touches the watched player, scoring or
  // input, so it is a view and not an advantage.
  isFreecam(): boolean {
    return this.freecam;
  }

  toggleFreecam() {
    this.setFreecam(!this.freecam);
  }

  setFreecam(on: boolean) {
    if (!this.spectator || on === this.freecam) return;
    this.freecam = on;
    this.freecamVel.set(0, 0, 0);
    if (on) {
      // Start at the current camera so turning freecam on never cuts the view.
      const snap = this.spectatedId ? this.net?.remotes.get(this.spectatedId) : null;
      if (snap) {
        this.freecamPos.set(snap.pos.x, snap.pos.y + EYE_HEIGHT, snap.pos.z);
        this.player.yaw = snap.yaw;
        this.player.pitch = snap.pitch;
      } else {
        this.freecamPos.copy(this.camera.position);
      }
      // Mouse look needs the pointer; the key press is the user gesture.
      this.requestLock();
    }
    this.emitHud();
  }

  // Freecam flight, eased so a tap glides instead of snapping. Frame-rate
  // independent (exp smoothing). No collision: the arena box plus a margin is
  // the limit, and the camera can never leave the map.
  private stepFreecam(dt: number) {
    const input = this.input.consume();
    const yaw = this.player.yaw;
    const pitch = this.player.pitch;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const fwd = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    const side = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const up = (input.jump ? 1 : 0) - (input.crouch ? 1 : 0);
    let tx = -sy * cp * fwd + cy * side;
    let ty = sp * fwd + up;
    let tz = -cy * cp * fwd - sy * side;
    const len = Math.hypot(tx, ty, tz);
    const speed = FREECAM_SPEED * (input.dash ? FREECAM_BOOST : 1);
    if (len > 1e-4) {
      tx = (tx / len) * speed;
      ty = (ty / len) * speed;
      tz = (tz / len) * speed;
    } else {
      tx = ty = tz = 0;
    }
    const k = 1 - Math.exp(-12 * dt);
    const vel = this.freecamVel;
    vel.x += (tx - vel.x) * k;
    vel.y += (ty - vel.y) * k;
    vel.z += (tz - vel.z) * k;
    const pos = this.freecamPos;
    pos.addScaledVector(vel, dt);
    const b = this.map.bounds;
    pos.x = Math.min(b.max.x + FREECAM_MARGIN, Math.max(b.min.x - FREECAM_MARGIN, pos.x));
    pos.y = Math.min(b.max.y + FREECAM_MARGIN, Math.max(b.min.y + 0.4, pos.y));
    pos.z = Math.min(b.max.z + FREECAM_MARGIN, Math.max(b.min.z - FREECAM_MARGIN, pos.z));
  }

  // Adopt a new watched player: remember it + rebuild the viewmodel with their
  // railgun finish so the first-person gun matches who you're watching.
  private setSpectated(id: string | null) {
    if (id === this.spectatedId) return;
    this.spectatedId = id;
    const finish = id ? this.net?.cosmeticsOf(id)?.railgunFinish ?? null : null;
    if (finish !== this.viewmodelFinishOverride) {
      this.viewmodelFinishOverride = finish;
      this.buildViewmodel();
    }
    this.emitHud();
  }

  // Keep the watched player valid: auto-pick the first one when none is selected
  // or the current target left the match. Also re-sync the viewmodel finish if
  // the watched player swapped their gun skin mid-match.
  private updateSpectatedTarget() {
    const list = this.spectateList();
    if (list.length === 0) {
      if (this.spectatedId !== null) this.setSpectated(null);
      return;
    }
    if (!this.spectatedId || !list.some((p) => p.id === this.spectatedId)) {
      this.setSpectated(list[0].id);
      return;
    }
    // Same target, but their finish may have changed (Locker equip mid-match).
    const finish = this.net?.cosmeticsOf(this.spectatedId)?.railgunFinish ?? null;
    if (finish !== this.viewmodelFinishOverride) {
      this.viewmodelFinishOverride = finish;
      this.buildViewmodel();
    }
  }

  // Surface multiplayer lifecycle events (join failure, map change) to the
  // client orchestrator so it can navigate / toast.
  setNetEventListener(fn: NetMatchListener) {
    this.onNetEvent = fn;
  }

  async start() {
    if (this.photoMode) this.input.forceLocked();
    if (this.disposed) return;
    this.lastTime = performance.now();
    this.runLoop();
    this.audio.startAmbience(); // per-map room tone, fades in with the match
    let model: BotModel | null = null;
    try {
      model = await loadBotModel(); // the code-built combatant (no download)
    } catch {
      model = null;
    }
    if (this.disposed) return;
    this.botModel = model;
    this.applyBotsState();
    this.applyMultiplayerState();
    // Training mode: a target-practice range (no bots, no return fire).
    if (this.training && !this.net && !this.trainingRange) {
      this.trainingRange = new TrainingRange(this.scene, this.map, TRAINING_LAYOUT);
      this.trainingTeleport({ pos: TRAINING_LAYOUT.hub.spawn, yaw: TRAINING_LAYOUT.hub.yaw });
    }
    this.emitHud();
  }

  dispose() {
    this.disposed = true;
    setGibFloorProbe(null);
    if (this.rafHandle !== null) cancelAnimationFrame(this.rafHandle);
    this.rafHandle = null;
    if (this.frameTimeout !== null) clearTimeout(this.frameTimeout);
    this.frameTimeout = null;
    if (this.fpsChannel) {
      this.fpsChannel.port1.onmessage = null;
      this.fpsChannel.port1.close();
      this.fpsChannel.port2.close();
      this.fpsChannel = null;
    }
    this.tickFn = null;
    this.input.detach();
    window.removeEventListener('resize', this.resizeHandler);
    window.removeEventListener('keydown', this.tauntKeyHandler);
    window.removeEventListener('keydown', this.weaponKeyHandler);
    this.tauntBody?.dispose(this.scene);
    this.tauntBody = null;
    this.clearEnemyOutlines();
    this.outlineStyle?.dispose();
    this.outlineStyle = null;
    this.clearTraps();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.replay?.dispose();
    this.replay = null;
    // (After the replay above hands its bodies back.) Parked bodies are off
    // the scene graph, so disposeScene() below would miss them.
    for (const a of this.replayActorPool.values()) a.dispose(this.scene);
    this.replayActorPool.clear();
    this.replaySegments = [];
    this.replaySegIdx = 0;
    this.pom = null;
    this.pomOnDone = null;
    this.recorder.reset();
    this.weapon.disposeAll(this.scene);
    this.effects.dispose(this.scene);
    this.trainingRange?.dispose(this.scene);
    this.trainingRange = null;
    this.storyRun?.dispose(this.scene);
    this.storyRun = null;
    if (this.bombProps) {
      this.scene.remove(this.bombProps);
      disposeGroup(this.bombProps);
      this.bombProps = null;
      this.bombSpikeMesh = null;
      this.bombRingMats = [];
    }
    if (this.bots) this.bots.dispose(this.scene);
    for (const rp of this.remotePlayers.values()) rp.dispose(this.scene);
    this.remotePlayers.clear();
    if (this.net) this.net.dispose();
    this.voice.dispose();
    this.audio.dispose();
    // The PMREM IBL render target lives on scene.environment and isn't a scene
    // child, so disposeScene() misses it — free it explicitly so each match
    // remount (Play Again / new match) doesn't leak a cube render target (#26i).
    (this.scene.environment as ENG.Texture | null)?.dispose();
    this.scene.environment = null;
    this.disposeScene();
    this.postFx.dispose();
    this.viewmodelRail?.dispose();
    for (const spare of this.vmSpares.values()) spare.dispose();
    this.vmSpares.clear();
    if (this.itemViewmodel) {
      this.postFx.viewmodel.camera.remove(this.itemViewmodel.group);
      this.itemViewmodel.dispose();
      this.itemViewmodel = null;
    }
    for (const g of this.grenades) this.scene.remove(g.mesh);
    this.grenades.length = 0;
    for (const f of this.burningFlares) this.scene.remove(f.stick, f.lamp);
    this.burningFlares.length = 0;
    for (const s of this.smokeClouds) {
      this.scene.remove(s.group);
      for (const g of s.geos) g.dispose();
      for (const m of s.mats) m.dispose();
    }
    this.smokeClouds.length = 0;
    this.shieldProp?.traverse((o) => {
      const mesh = o as ENG.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) m.dispose();
    });
    this.shieldProp = null;
    this.grenadeGeo?.dispose();
    this.grenadeGeo = null;
    this.grenadeMat?.dispose();
    this.grenadeMat = null;
    this.flareStickGeo?.dispose();
    this.flareStickGeo = null;
    this.flareStickMat?.dispose();
    this.flareStickMat = null;
    for (const r of this.rockets) this.scene.remove(r.mesh);
    this.rockets.length = 0;
    this.rocketGeo?.dispose();
    this.rocketGeo = null;
    this.rocketMat?.dispose();
    this.rocketMat = null;
    // Drop the viewmodel muzzle link (fx/rail-state.ts) so the module-level
    // ref can't keep this disposed Game's scene alive in the menu.
    localRail.muzzle = null;
    this.renderer.dispose();
    // Release the context now: session-cached textures (theme sets, lightmaps)
    // hold a dispose listener per renderer that otherwise keeps every remounted
    // match's context + its GPU copies alive. Production only: each match
    // mounts a fresh canvas there, but a dev Fast Refresh re-runs the effect on
    // the SAME canvas, and a force-lost context can't be re-acquired.
    if (import.meta.env.PROD) this.renderer.forceContextLoss();
  }

  private applyBotsState() {
    if (!this.botModel && this.wantBots) {
      // Model not loaded yet — applyBotsState() will be called again from start()
      return;
    }
    if (this.wantBots && !this.bots) {
      this.bots = new BotManager(
        this.scene,
        this.map,
        this.botCount,
        this.map.spawn,
        this.botModel,
        this.botDifficulty,
      );
      for (const b of this.bots.bots) {
        this.botDeathCounts.set(b.state.id, 0);
        this.botFrags.set(b.state.id, 0);
        this.botHp.set(b.state.id, PLAYER_MAX_HP);
      }
      this.applyEnemyStyle();
      this.applyBotTeams(); // re-apply TDM/bomb teams after a (re)build
      // A real (non-training) offline match opens with a short warmup: a
      // countdown during which neither side can frag, plus first-spawn grace so
      // the cold open isn't a free kill for whoever the bots target first.
      // Bomb Defusal replaces it with its own round freeze + round state.
      if (!this.training && !this.net && !this.storyRun) {
        if (this.botMode === 'bomb') this.beginBombMatch();
        else this.beginLocalWarmup();
      }
    } else if (!this.wantBots && this.bots) {
      this.bots.dispose(this.scene);
      this.bots = null;
      this.botDeathCounts.clear();
      this.botFrags.clear();
      this.botShotsFired.clear();
      this.botShotsHit.clear();
    }
  }

  private beginLocalWarmup() {
    this.localWarmupArmed = true; // the match has opened — recording may start at gun-go
    this.localWarmupUntil = performance.now() + LOCAL_WARMUP_SEC * 1000;
    // Invuln spans the warmup AND a beat past it (ticks down each frame), so the
    // first live moment still has the normal respawn grace.
    this.localRespawnInvuln = LOCAL_WARMUP_SEC + LOCAL_RESPAWN_INVULN_SEC;
  }

  // Offline: the UI calls this when the loading screen clears, so the 3-2-1
  // starts at "3" in view instead of having ticked down behind the loading
  // screen. Only while the warmup is still running (never re-freezes a live match).
  restartLocalWarmup() {
    if (this.net || this.training) return;
    if (this.botMode === 'bomb') {
      if (this.bombPhase === 'freeze') this.bombFreezeUntil = performance.now() + BOMB_FREEZE_TIME * 1000;
      return;
    }
    if (!this.localWarmupArmed) return;
    if (this.localWarmupUntil - performance.now() <= 0) return;
    this.beginLocalWarmup();
  }

  // The 3-2-1 pre-match countdown — offline (localWarmupUntil) OR online
  // (server resumeAt). During it nobody can move OR fire; bots stay put too.
  private get inCountdown(): boolean {
    if (this.storyRun) return false; // a mission starts on its first frame
    if (this.botMode === 'bomb') return this.bombPhase === 'freeze' || this.bombPhase === 'roundOver';
    return this.warmupMsLeft() > 0;
  }

  private warmupMsLeft(): number {
    return this.net ? this.net.warmupMsLeft : Math.max(0, this.localWarmupUntil - performance.now());
  }

  private applyMultiplayerState() {
    if (this.wantMultiplayer && !this.net) {
      if (!this.multiplayerUrl) {
        console.warn('[lined] multiplayer enabled but no serverUrl set');
        return;
      }
      console.info(`[lined] connecting to ${this.multiplayerUrl} room=${this.multiplayerRoomId}`);
      this.net = new NetClient({
        url: this.multiplayerUrl,
        name: this.playerName,
        roomId: this.multiplayerRoomId,
        spectate: this.spectator,
        events: {
          onKill: (ev) => this.handleNetKill(ev),
          onJoined: (info) => this.handleNetJoined(info),
          onJoinFailed: (reason) => this.onNetEvent({ type: 'join-failed', reason }),
          onSpectating: (info) => this.handleNetSpectating(info),
          onSpectateEnded: () => this.onNetEvent({ type: 'spectate-ended' }),
          onRespawn: (pos) => this.handleNetRespawn(pos),
          onVoteStart: (v) => this.handleVoteStart(v),
          onVoteUpdate: (counts) => this.handleVoteUpdate(counts),
          onVoteResult: (r) => this.handleVoteResult(r),
          onRankedResult: (r) => this.handleNetRankedResult(r),
          onProgression: (p) => this.onNetEvent({ type: 'progression', progression: p }),
          onChat: (m) => this.handleNetChat(m),
          onBeam: (b) => this.handleNetBeam(b),
          onGrenade: (g) => this.handleNetGrenade(g),
          onRocket: (r) => this.handleNetRocket(r),
          onDamage: (d) => {
            this.localHp = Math.max(0, Math.min(PLAYER_MAX_HP, d.hp));
            if (!this.reducedEffects) this.damageFlash = Math.max(this.damageFlash, Math.min(1, d.amount / 40));
            this.emitHud();
          },
          onHit: (h) => {
            if (h.blocked) {
              // Your shot hit the server's guard (katana parry / shield).
              this.blockedFlash += 1;
              this.audio.play('reload-ready', 0.4);
              this.emitHud();
              return;
            }
            // Show the server-authoritative damage taken off the victim on
            // every hit, including the killing hit (whose feedback otherwise
            // comes from the kill broadcast). Newer servers also send the
            // victim id + world hit point so the counter sits on the enemy.
            const at =
              h.x !== undefined && h.y !== undefined && h.z !== undefined
                ? { x: h.x, y: h.y, z: h.z }
                : null;
            this.showHitDamage(h.damage, h.headshot, h.killed, h.target ?? null, at);
            if (h.killed) {
              this.emitHud();
              return; // the authoritative kill broadcast owns the kill feedback
            }
            this.hitMarker = {
              id: this.nextEventId++,
              kind: h.headshot ? 'headshot' : 'hit',
              remaining: HIT_MARKER_KILL_DURATION_SEC,
              total: HIT_MARKER_KILL_DURATION_SEC,
            };
            this.audio.hitConfirm(h.headshot, 0.5);
            this.emitHud();
          },
          // Our raised guard stopped an incoming hit: the same flash, sound and
          // shake the offline check gives, so a block reads on the defender's
          // screen too.
          onBlocked: () => this.onBlocked(),
          // Our own shield took a hit / broke (server-authoritative durability).
          onShield: (s) => {
            this.shieldHits = Math.max(0, Math.min(SHIELD_BREAK_HITS, s.hits));
            this.emitHud();
          },
          // The medkit landed: the server's HP is the real one.
          onHeal: (hp) => {
            this.localHp = Math.max(0, Math.min(PLAYER_MAX_HP, hp));
            this.emitHud();
          },
          onTaunt: (id, look) => this.handleNetTaunt(id, look),
          onCloak: (id, ms) => this.handleNetCloak(id, ms),
          onTrap: (t) => this.handleNetTrap(t),
          onTrapBoom: (b) => this.handleNetTrapBoom(b),
          onTrapGone: (id) => this.dropNetTrap(id),
          onVoiceRoster: (peers) => this.voice.setRoster(peers),
          onVoicePeer: (p) => this.voice.peerState(p.clientId, p.name, p.on),
          onVoiceSignal: (from, data) => void this.voice.signal(from, data),
        },
      });
      if (this.localUidsKey) this.net.setLocalLoadout(this.localTokens);
      // The server resolves the slot-3 guard and the shield break from the melee
      // pick. The loadout is applied before the socket exists, and setLoadout
      // returns early when nothing changed, so prime the kit here — otherwise the
      // server keeps its 'blade' default and no katana parry or shield block ever
      // lands online. NetClient re-sends it on every welcome.
      this.net.setLocalKit({ melee: this.localLoadout.melee, utility: this.localLoadout.utility });
      this.net.connect();
    } else if (!this.wantMultiplayer && this.net) {
      // Leaving online play also closes the mic + the voice mesh.
      this.voice.disable();
      this.net.dispose();
      this.net = null;
      this.clearTraps(); // server-owned mines are gone with the connection
      this.vote = null;
      this.netMode = 'ffa';
      this.ranked = false;
      this.localTeam = null;
      for (const rp of this.remotePlayers.values()) rp.dispose(this.scene);
      this.remotePlayers.clear();
    }
  }

  // Server confirmed our room join → adopt the room's authoritative map and
  // drop onto the server-assigned spawn.
  private handleNetJoined(info: {
    mapId: string;
    spawn: { x: number; y: number; z: number };
    state: 'active' | 'voting';
    mode: GameMode;
    ranked: boolean;
    team: number | null;
  }) {
    this.netMode = info.mode;
    this.ranked = info.ranked;
    this.localTeam = info.team;
    const desired = mapById(info.mapId);
    if (desired !== this.map) this.setMap(desired);
    this.player.pos = { x: info.spawn.x, y: info.spawn.y, z: info.spawn.z };
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;
    this.killcam = null;
    this.localHp = PLAYER_MAX_HP;
    this.resetMags();
    this.resetLifeKit();
    this.matchSubmitted = false;
    this.wonLastMatch = false;
    // Recolor any already-present remotes for the new mode (team colors in TDM).
    this.recolorRemotes();
    if (info.state !== 'voting') this.vote = null;
    this.netJoined = true;
    // The room is live: open the voice mesh if the player has it enabled.
    this.syncVoice();
    // "Now playing: <map>" so a server map adoption on join isn't silent (#26g).
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: desired.name,
      subtitle: 'Now playing',
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    this.emitHud();
  }

  // Server confirmed we're WATCHING a room → adopt its map/mode. No spawn, team,
  // or score: a spectator never plays. The POV camera rides a chosen remote.
  private handleNetSpectating(info: { mapId: string; mode: GameMode; state: 'active' | 'voting' }) {
    this.netMode = info.mode;
    this.localTeam = null;
    const desired = mapById(info.mapId);
    if (desired !== this.map) this.setMap(desired);
    this.killcam = null;
    this.matchOver = false;
    this.recolorRemotes();
    if (info.state !== 'voting') this.vote = null;
    this.netJoined = true;
    // Observers have no voice mesh (they are not in the room's player list).
    this.net?.sendVoice(false);
    this.voice.disable();
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: desired.name,
      subtitle: 'Spectating',
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    this.emitHud();
  }

  // Server forced a respawn (we fell out of the world) — snap to the new spot.
  private handleNetRespawn(pos: { x: number; y: number; z: number }) {
    this.player.pos = { x: pos.x, y: pos.y, z: pos.z };
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;
    this.localHp = PLAYER_MAX_HP;
    this.resetMags();
    this.resetLifeKit();
    this.emitHud();
  }

  // Another player's rail beam (server-broadcast on every shot): draw the trail
  // in the SHOOTER's equipped rail color (from the meta roster), and play the
  // fire SFX, attenuated by distance so you hear who's shooting near you.
  private handleNetBeam(b: { id?: string; ox: number; oy: number; oz: number; ex: number; ey: number; ez: number }) {
    const origin = new ENG.Vector3(b.ox, b.oy, b.oz);
    const end = new ENG.Vector3(b.ex, b.ey, b.ez);
    const railId = b.id ? this.net?.cosmeticsOf(b.id)?.railColor : undefined;
    const rc = railColorById(railId && isRailColor(railId) ? railId : DEFAULT_RAIL_COLOR);
    const c = rc.data;
    this.weapon.spawnBeam(origin, end, this.scene, c.core, c.helix, this.map, rc.mode);
    // Recorded so replays (killcam from this shooter's eyes, Play of the Match)
    // redraw other players' rails too, not just yours and the bots'.
    if (b.id && !this.spectator) {
      this.recorder.logShot({
        origin: { x: b.ox, y: b.oy, z: b.oz },
        end: { x: b.ex, y: b.ey, z: b.ez },
        killerId: this.replayId(b.id),
      });
    }
    if (b.id) this.remotePlayers.get(b.id)?.notifyFire(c.helix); // their 3rd-person gun flashes + recharges
    // Their discharge flash at the muzzle, in their rail colour.
    if (!b.id || !this.remotePlayers.get(b.id)) this.effects.spawnMuzzleFlash(this.scene, origin, c.core, end.clone().sub(origin));
    if (this.spectator && b.id === this.spectatedId) {
      this.spectatedShotMs = performance.now();
      this.viewmodelRail?.notifyFire();
    }
    // Spatialized fire SFX at the shot's origin — HRTF-panned + distance-faded by
    // the audio listener, so you can hear which direction a shot came from.
    this.audio.playAt('fire', b.ox, b.oy, b.oz, 0.5);
  }

  private handleVoteStart(v: { options: string[]; endsAtClient: number; durationMs: number; winnerId: string | null; winnerTeam: number | null }) {
    this.audio.stopAmbience(); // the match is over: room tone fades under the podium/vote
    // Spectators don't vote, submit stats, or run the local Play-of-the-Match
    // cinematic (no recorded POV) — they keep watching live through the breather
    // and adopt the new map when the vote resolves.
    if (this.spectator) {
      this.banner = {
        id: this.nextEventId++,
        tier: 'special',
        title: 'Match over',
        subtitle: 'Voting on next map',
        remaining: BANNER_DURATION_SEC,
        total: BANNER_DURATION_SEC,
      };
      this.emitHud();
      return;
    }
    // The vote opening IS the end of the online match — this is the moment to
    // latch win/loss and submit stats exactly once, BEFORE handleVoteResult
    // resets the counters for the next map (#4). In TDM the winner is a team.
    this.wonLastMatch =
      v.winnerTeam != null
        ? this.localTeam != null && v.winnerTeam === this.localTeam
        : v.winnerId != null && v.winnerId === this.net?.clientId;
    if (this.net && !this.matchSubmitted) {
      this.matchSubmitted = true;
      this.onMatchEnd(this.collectStats(this.wonLastMatch));
    }
    const counts: Record<string, number> = {};
    for (const o of v.options) counts[o] = 0;
    this.vote = {
      options: v.options,
      endsAtClient: v.endsAtClient,
      durationMs: v.durationMs,
      counts,
      myVote: null,
    };
    // Release the cursor so the player can click a map; freeze sim via vote.
    if (typeof document !== 'undefined' && document.pointerLockElement) {
      document.exitPointerLock();
    }
    // The end cinematic (slow-mo → VICTORY/DEFEAT → Play of the Match) plays over
    // the now-running vote countdown; the results + vote UI are gated behind
    // hud.pom in React until it ends. The reveal is a no-op here — those overlays
    // are React-state driven and simply un-gate when finishPlayOfMatch clears
    // hud.pom (which also speaks the verdict via the freeze beat).
    this.startPlayOfMatch(() => {}, this.wonLastMatch);
    this.emitHud();
  }

  private handleVoteUpdate(counts: Record<string, number>) {
    if (this.vote) {
      this.vote = { ...this.vote, counts };
      this.emitHud();
    }
  }

  private handleVoteResult(r: { mapId: string; resumeAtClient: number; spawn?: { x: number; y: number; z: number } }) {
    this.vote = null;
    this.audio.startAmbience(); // next match: the (new) map's bed fades back in
    // Spectators just follow the new map — no local respawn, stat reset, or lock.
    if (this.spectator) {
      const desiredSpec = mapById(r.mapId);
      if (desiredSpec !== this.map) this.setMap(desiredSpec);
      this.mapSwitchId = this.nextEventId; // the banner below takes this id
      this.banner = {
        id: this.nextEventId++,
        tier: 'special',
        title: desiredSpec.name,
        subtitle: 'Next map',
        remaining: BANNER_DURATION_SEC,
        total: BANNER_DURATION_SEC,
      };
      this.emitHud();
      return;
    }
    // The clip is normally done by the time the vote resolves; finish it
    // defensively (no-op if not playing) so a fresh match starts clean.
    this.finishPlayOfMatch();
    this.recorder.reset();
    // New match on the winning map: reset local medal/streak + per-run stats
    // (server resets the authoritative scoreboard; HUD reads it from snapshots).
    // Done AFTER handleVoteStart already submitted the finished match's stats.
    this.medals = new MedalTracker();
    this.streaks.clear();
    this.playerFrags = 0;
    this.playerDeaths = 0;
    if (this.net) {
      // Zero the authoritative counters too, so the scoreboard shows 0 the moment
      // the new match starts rather than the old total from a stale snapshot.
      this.net.localFrags = 0;
      this.net.localDeaths = 0;
    }
    this.playerHeadshots = 0;
    this.playerShotsFired = 0;
    this.playerShotsHit = 0;
    this.matchSubmitted = false;
    this.wonLastMatch = false;
    this.resetMatchDrama();
    const desired = mapById(r.mapId);
    if (desired !== this.map) this.setMap(desired);
    // Use the server-assigned spawn (distributed per player) so everyone doesn't
    // land on the same default spot. Fall back to a local pick only if the server
    // didn't send one (e.g. an older server).
    this.player.pos = r.spawn
      ? { x: r.spawn.x, y: r.spawn.y, z: r.spawn.z }
      : { ...pickFreeSpot(this.map, null, PLAYER_RADIUS) };
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;
    this.localRespawnInvuln = LOCAL_RESPAWN_INVULN_SEC;
    this.mapSwitchId = this.nextEventId; // the banner below takes this id
    this.banner = {
      id: this.nextEventId++,
      tier: 'special',
      title: desired.name,
      subtitle: 'Next map',
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
    // Best-effort re-lock so the player isn't dropped to a generic Click-to-Play
    // after every map cycle (#8). Works when the vote resolved right after the
    // local player clicked an option (transient activation); otherwise the
    // ClickToPlay overlay is the fallback.
    this.input.requestLock();
    this.emitHud();
  }

  // Duel: the server ended a round and reset the scoreboard. Mirror the reset
  // locally — also zero the NetClient's authoritative counters so the very next
  // emitHud doesn't momentarily re-show the pre-reset total from a stale snapshot
  // (subsequent snapshots are already 0). Then update the round tally + banner.
  // Ranked Duel resolved (frag limit reached, or a forfeit). The match is over:
  // latch win/loss, submit career stats once (tagged 'ranked' via getMatchModeTag),
  // release the cursor, and hand the rating deltas to React for the result overlay.
  private handleNetRankedResult(r: RankedResult) {
    // A spectator just bows out — the room dissolves and they'd get spectate-ended
    // anyway; route them straight back to the lobby with the result they saw.
    if (this.spectator) {
      this.onNetEvent({ type: 'spectate-ended' });
      return;
    }
    this.wonLastMatch = r.won;
    if (this.net && !this.matchSubmitted) {
      this.matchSubmitted = true;
      this.onMatchEnd(this.collectStats(this.wonLastMatch));
    }
    if (typeof document !== 'undefined' && document.pointerLockElement) {
      document.exitPointerLock();
    }
    this.onNetEvent({ type: 'ranked-result', result: r, won: r.won });
    this.emitHud();
  }

  // TDM team highlight: friendlies green, foes wear their team color. Returns
  // null in non-TDM modes so the caller falls back to the enemy-highlight color.
  private teamColorHex(team: number | null): string | null {
    const teamMode = this.netMode === 'tdm' || this.botMode === 'bomb';
    if (!teamMode || this.localTeam == null || team == null) {
      return null;
    }
    return team === this.localTeam
      ? TDM_FRIEND_COLOR
      : TEAM_COLORS[team] ?? TEAM_COLORS[0];
  }

  private applyRemoteColor(rp: RemotePlayer) {
    const hex = this.teamColorHex(rp.team);
    if (hex) {
      rp.setHighlight(new ENG.Color(hex));
      rp.setTeamColor(hex); // team override > the player's name-color cosmetic
    } else {
      rp.setHighlight(this.enemyColor);
      rp.setTeamColor(null); // fall back to the cosmetic name color
    }
  }

  private recolorRemotes() {
    for (const rp of this.remotePlayers.values()) this.applyRemoteColor(rp);
  }

  // Submit a map vote (called from the client overlay via the Game wrapper).
  voteForMap(mapId: string) {
    if (!this.net || !this.vote) return;
    if (!this.vote.options.includes(mapId)) return;
    this.vote = { ...this.vote, myVote: mapId };
    this.net.sendVote(mapId);
    this.emitHud();
  }

  // Frame-rate limit. 0 = VSync (display refresh), a positive number caps to
  // that fps, a negative value uncaps (renders as fast as the machine allows,
  // beyond vsync). Applied on the next scheduled frame.
  // Dev harness: aim the first-person view directly (photo mode has no mouse).
  setPlayerView(yaw: number, pitch: number, pos?: { x: number; y: number; z: number }) {
    this.player.yaw = yaw;
    this.player.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
    if (pos) {
      this.player.pos.x = pos.x;
      this.player.pos.y = pos.y;
      this.player.pos.z = pos.z;
      this.player.vel.x = this.player.vel.y = this.player.vel.z = 0;
    }
  }

  setFpsLimit(n: number) {
    this.fpsLimit = Number.isFinite(n) ? Math.trunc(n) : 0;
  }

  private runLoop() {
    this.tickFn = (now: number) => {
      if (this.disposed) return;
      // One bad frame (a throw anywhere in sim / render / audio) must not stop
      // the loop for good: log it (rate-limited) and keep scheduling frames.
      try {
        this.frame(now);
      } catch (err) {
        if (now - this.lastFrameErrorMs > 5000) {
          this.lastFrameErrorMs = now;
          console.error('[game] frame error', err);
        }
      }
      this.scheduleFrame();
    };
    this.scheduleFrame();
  }

  private lastFrameErrorMs = -Infinity;
  private onContextLost: (e: Event) => void = () => {};
  private onContextRestored: () => void = () => {};

  private frame(now: number) {
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    // Apply mouse look once per RENDERED frame, before stepping the sim, so
    // aim is as smooth as the display refresh (not quantized to the 64Hz sim)
    // and this frame's movement reads the freshly-updated yaw.
    this.applyLook();
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= TICK_DT && steps < 5) {
      // Snapshot the pre-step position so render() can interpolate toward the
      // post-step one by the leftover accumulator fraction (smooth on any refresh).
      this.simPrevPos.x = this.player.pos.x;
      this.simPrevPos.y = this.player.pos.y;
      this.simPrevPos.z = this.player.pos.z;
      this.simStep(TICK_DT);
      this.accumulator -= TICK_DT;
      steps += 1;
    }
    if (steps === 5) this.accumulator = 0;
    if (this.practiceBots && this.net && (this.net.otherPeers() > 0 || this.vote || this.net.status !== 'open')) {
      this.endPracticeBots(this.net.otherPeers() > 0);
    }
    this.tickHudTimers(dt);
    this.tickFps(dt);
    // Voice: push-to-talk only while actually playing (never while typing, in a
    // menu overlay, or spectating); sample remote streams for the talking dot.
    this.voice.setTransmitting(this.locked && !this.chatOpen && !this.spectator && this.input.voiceHeld);
    this.voice.update(performance.now());
    this.frameDt = dt;
    if (this.replay) {
      // Play-of-the-Match clip is playing: drive the replay and age its
      // beams + bursts here, since the sim (which normally steps them) is
      // frozen at match end. The camera is owned by the ReplayPlayer.
      this.replay.update(dt);
      this.weapon.step(dt, this.scene);
      this.effects.step(dt, this.scene);
      if (this.replay.done) this.advanceReplay();
    } else {
      this.syncRemotePlayers(dt);
      // Record the match for Play of the Match + the weekly-challenge replay
      // (downsampled; live play only). Skip the pre-match countdown so the
      // recorder clock starts at the gun-go — that makes it the authoritative
      // run time for the speedrun challenge and keeps warmup out of the replay.
      // Offline also requires the warmup to be ARMED (beginLocalWarmup has run):
      // before that, during the async bot-model load, inCountdown is false but
      // bots don't exist yet — recording then would capture glitchy bot-less
      // frames and start the run clock early. Spectators never record.
      if (
        !this.spectator &&
        !this.matchOver &&
        !this.vote &&
        !this.training &&
        !this.inCountdown &&
        (this.net || this.localWarmupArmed)
      ) {
        this.recorder.tick(dt, () => this.sampleReplayFrame());
        if (!this.killcam) this.warmReplayActors(dt);
      }
    }
    // Skip GL work while the WebGL context is lost (GPU reset / driver hiccup)
    // — rendering to a dead context spams errors and freezes black. The sim
    // keeps ticking so we resume cleanly once the context is restored.
    if (!this.contextLost) this.render();
    // Throttle HUD delivery to ~20Hz so React isn't re-rendering ~14 overlay
    // components every animation frame (the 3D render stays full-rate). Event
    // sites (kills, respawn, vote, lock change) still call emitHud() directly
    // for instant feedback. (#24)
    this.hudAccumMs += dt * 1000;
    if (this.hudAccumMs >= 50) {
      this.hudAccumMs = 0;
      this.emitHud();
    }
  }

  // Schedule the next frame according to the FPS-limit mode. Exactly one frame
  // is queued per tick, so switching modes at runtime is seamless (no overlap).
  private scheduleFrame() {
    const fn = this.tickFn;
    if (this.disposed || !fn) return;
    let limit = this.fpsLimit;
    if (this.photoMode && typeof document !== 'undefined' && document.hidden) limit = -1;
    if (limit < 0) {
      // Uncapped: re-run ASAP via a MessageChannel — beats setTimeout's ~4ms
      // clamp, so it can render well past the display refresh.
      if (!this.fpsChannel) {
        this.fpsChannel = new MessageChannel();
        this.fpsChannel.port1.onmessage = () => {
          if (!this.disposed) fn(performance.now());
        };
      }
      this.fpsChannel.port2.postMessage(null);
    } else if (limit > 0) {
      // Cap: aim for the target interval, discounting time already spent this
      // frame so the cap holds under load.
      const target = 1000 / limit;
      const spent = performance.now() - this.lastTime;
      this.frameTimeout = setTimeout(() => fn(performance.now()), Math.max(0, target - spent));
    } else {
      // VSync (default): one render per display refresh.
      this.rafHandle = requestAnimationFrame(fn);
    }
  }

  private tickFps(dt: number) {
    this.fpsAccumMs += dt * 1000;
    this.fpsFrames += 1;
    if (this.fpsAccumMs >= 500) {
      this.fps = Math.round((this.fpsFrames * 1000) / this.fpsAccumMs);
      this.fpsFrames = 0;
      this.fpsAccumMs = 0;
    }
  }

  // A combatant within arm's reach fills the screen with armour. Fade their
  // body mesh as they close on the camera, easing back to opaque as they step
  // away (Character.setProximityFade is dt-eased). Visual only: hitboxes, aim
  // and the scripts read the state, never the material.
  private updateNearbyFade() {
    const eye = this.camera.position;
    const fade = (body: Character | null, feet: { x: number; y: number; z: number }) => {
      if (!body) return;
      let target = 1;
      if (!this.replay) {
        const dx = feet.x - eye.x;
        const dz = feet.z - eye.z;
        // Vertical gap to the body's [feet, head] span (bodies on a ledge above
        // or below shouldn't fade just because their XZ is close).
        const top = feet.y + BOT_HEIGHT;
        const dy = eye.y < feet.y ? feet.y - eye.y : eye.y > top ? eye.y - top : 0;
        const d = Math.hypot(dx, dy, dz);
        const u = Math.min(1, Math.max(0, (d - NEAR_FADE_INNER_M) / (NEAR_FADE_OUTER_M - NEAR_FADE_INNER_M)));
        target = NEAR_FADE_MIN_ALPHA + (1 - NEAR_FADE_MIN_ALPHA) * u * u * (3 - 2 * u);
      }
      body.setProximityFade(target, this.frameDt);
    };
    for (const rp of this.remotePlayers.values()) fade(rp.body, rp.group.position);
    if (this.bots) for (const b of this.bots.bots) fade(b.body, b.state.pos);
  }

  private syncRemotePlayers(dt: number) {
    if (!this.net) return;
    // Refresh the interpolated view of remote players (render-delayed so we
    // always interpolate between two snapshots — see NetClient.interpolate).
    this.net.interpolate(dt);
    // Remove disconnected
    for (const [id, rp] of this.remotePlayers) {
      if (!this.net.remotes.has(id)) {
        rp.dispose(this.scene);
        this.remotePlayers.delete(id);
        this.motionSfx.forget(id);
        this.footfallSeen.delete(id);
      }
    }
    const nowSec = performance.now() / 1000;
    // Add new + tick existing
    for (const [id, snap] of this.net.remotes) {
      let rp = this.remotePlayers.get(id);
      // Upgrade a fallback "pill" to the real model once the GLB is ready — the
      // socket can connect (setMultiplayer) before start()'s awaited model load
      // finishes, so early remotes are created modelless. Recreate them in place.
      if (rp && this.botModel && !rp.hasModel()) {
        const px = rp.group.position.x;
        const py = rp.group.position.y;
        const pz = rp.group.position.z;
        rp.dispose(this.scene);
        rp = new RemotePlayer(id, snap.name, this.scene, this.botModel);
        rp.group.position.set(px, py, pz);
        rp.team = snap.team;
        this.applyRemoteColor(rp);
        this.remotePlayers.set(id, rp);
      }
      if (!rp) {
        rp = new RemotePlayer(id, snap.name, this.scene, this.botModel);
        rp.group.position.set(snap.pos.x, snap.pos.y, snap.pos.z);
        rp.team = snap.team;
        this.applyRemoteColor(rp);
        this.remotePlayers.set(id, rp);
      } else if (rp.team !== snap.team) {
        rp.team = snap.team;
        this.applyRemoteColor(rp);
      }
      const respawned = rp.apply(snap, dt);
      if (respawned && !this.reducedEffects) {
        // This remote just materialized at its new spawn — play its effect.
        this.effects.spawnInBurst(
          this.scene,
          rp.group.position,
          spawnEffectById(rp.equippedSpawnEffect).style,
          // Watched in first person, or materialising on top of us: no column
          // around the camera.
          (this.spectator && id === this.spectatedId) || this.nearCamera(rp.group.position),
        );
      }
      rp.setInvuln(snap.invulnMs);
      rp.setStreak(this.streaks.get(id) ?? 0);
      // Their footsteps / jumps / landings, heard where they are.
      this.motionSfx.sample(id, snap.pos.x, snap.pos.y, snap.pos.z, nowSec, true);
      this.heardFootfalls(id, rp.footfalls, snap.pos.x, snap.pos.y, snap.pos.z);
      // First-person spectating: hide the watched player's own avatar so we're
      // not inside our own mesh. Composes with the death-hide (see RemotePlayer).
      rp.setFirstPersonHidden(this.spectator && id === this.spectatedId);
    }
  }

  // Map a network client id to the replay actor id: the local player is always
  // recorded as 'you' (so offline + online kill logs line up with the sampler),
  // every other id passes through unchanged.
  private replayId(netId: string): string {
    return this.net && netId === this.net.clientId ? 'you' : netId;
  }

  // What the killer was holding, for the killcam card: their gun (with Killstreak /
  // Festive / Professional qualities) and finisher, from their equipped Looks.
  private killerKitOf(killerId: string): { weapon: string; finisher: string } | undefined {
    const looks = this.net?.remotes.get(killerId)?.looks ?? this.bots?.bots.find((b) => b.state.id === killerId)?.loadout;
    if (!looks) return undefined;
    const fin = this.replayFinisher(killerId);
    return { weapon: kitInfo(looks).weapon, finisher: fin === DEFAULT_KILL_EFFECT ? '' : killEffectById(fin).name };
  }

  // The finisher a replayed kill plays: yours, a bot's stable one, or the one
  // the server stamped on that player's last live kill.
  private replayFinisher(killerId: string): KillEffectStyle {
    if (killerId === 'you') return this.killEffectStyle;
    const seen = this.finisherSeen.get(killerId);
    if (seen) return seen;
    return this.bots ? this.botFinisher(killerId) : DEFAULT_KILL_EFFECT;
  }

  // One downsampled frame for the match recorder: the pose of every entity the
  // client can see (local player, remotes, bots), keyed by replay actor id.
  // Also lazily captures each entity's static profile (name + cosmetics).
  private sampleReplayFrame(): Record<string, ReplayPose> {
    const poses: Record<string, ReplayPose> = {};

    // Local player — first-person, but recorded as a body so the replay can
    // show "you" in third person.
    this.recorder.ensureProfile({
      id: 'you',
      name: this.playerName,
      kind: 'local',
      hat: this.localHat,
      unusual: this.localUnusual,
      nameColor: this.localNameColor,
      team: this.localTeam,
      looks: this.localLooks,
    });
    poses['you'] = {
      x: this.player.pos.x,
      y: this.player.pos.y,
      z: this.player.pos.z,
      yaw: this.player.yaw,
      pitch: this.player.pitch,
      visible: this.killcam === null, // hidden while you're dead (killcam)
    };

    // Remote players (online). Cosmetics/yaw come from the latest net snapshot.
    for (const [id, rp] of this.remotePlayers) {
      const snap = this.net?.remotes.get(id);
      this.recorder.ensureProfile({
        id,
        name: rp.name,
        kind: 'remote',
        hat: snap?.hat ?? 'hat.none',
        unusual: snap?.unusual ?? 'unusual.none',
        nameColor: snap?.nameColor ?? 'name.default',
        team: rp.team,
        looks: snap?.looks,
      });
      poses[id] = {
        x: rp.group.position.x,
        y: rp.group.position.y,
        z: rp.group.position.z,
        yaw: snap?.yaw ?? 0,
        pitch: snap?.pitch ?? 0,
        visible: rp.group.visible,
      };
    }

    // Bots (offline). Their facing uses a +π model offset vs. the player/remote
    // convention, so convert it here for a faithful replay orientation.
    if (this.bots) {
      for (const b of this.bots.bots) {
        const id = b.state.id;
        this.recorder.ensureProfile({
          id,
          name: b.state.name,
          kind: 'bot',
          hat: 'hat.none',
          unusual: 'unusual.none',
          nameColor: 'name.default',
          team: null,
          looks: b.loadout,
        });
        poses[id] = {
          x: b.state.pos.x,
          y: b.state.pos.y,
          z: b.state.pos.z,
          yaw: b.getFacing() + Math.PI,
          pitch: b.getAimPitch(), // aim pitch while engaged (a killcam rides these eyes)
          visible: b.state.alive,
        };
      }
    }

    return poses;
  }

  private addShake(amount: number) {
    if (this.reducedEffects) return; // accessibility: no camera shake
    this.shake = Math.min(SHAKE_MAX, this.shake + amount);
  }

  // Local movement audio, driven by the Player's per-step events — called right
  // after player.step(), so a countdown-frozen player (no events, no speed) and
  // a dead one (not stepped) stay silent. Footsteps: one per FOOTSTEP_STRIDE of
  // ground travel (cadence follows speed); none mid-dash (the whoosh covers it).
  private movementSfx(dt: number) {
    const p = this.player;
    const e = p.events;
    if (e.boosted) this.audio.localMove('boost');
    else if (e.wallJumped) this.audio.localMove('walljump');
    else if (e.airJumped) this.audio.localMove('airjump');
    else if (e.jumped) this.audio.localMove('jump');
    if (e.dashed) {
      // Lateral component of the dash dir in view space (+ = right) → whoosh pan.
      this.audio.localMove('dash', e.dashX * Math.cos(p.yaw) - e.dashZ * Math.sin(p.yaw));
    }
    // A slide reuses the dash whoosh (centred), and its footstep trail is muted
    // below so the scrape reads instead of a run cadence over the top of it.
    if (e.slid) this.audio.localMove('dash', 0);
    if (e.landed) {
      this.audio.localMove('land', e.impactSpeed);
      this.stepDist = FOOTSTEP_STRIDE * 0.5;
    }
    const hs = Math.hypot(p.vel.x, p.vel.z);
    if (p.onGround && p.dashTimer <= 0 && p.slideTimer <= 0 && hs > 1.5) {
      this.stepDist += hs * dt;
      if (this.stepDist >= FOOTSTEP_STRIDE) {
        this.stepDist -= FOOTSTEP_STRIDE;
        this.audio.localMove('step', hs);
      }
    } else if (!p.onGround) {
      this.stepDist = FOOTSTEP_STRIDE * 0.5;
    }
  }

  // A remote/bot's animated foot planted since we last looked → a step sound.
  private heardFootfalls(id: string, count: number, x: number, y: number, z: number) {
    const prev = this.footfallSeen.get(id);
    this.footfallSeen.set(id, count);
    if (prev !== undefined && count > prev) this.motionSfx.footfall(id, x, y, z);
  }

  // Spawn the kill burst at `at`, honoring the reduced-effects setting: the full
  // 3D explosion is replaced by a small, non-flashing spark.
  private spawnKillEffect(at: ENG.Vector3, headshot: boolean, style: KillEffectStyle) {
    if (this.reducedEffects) {
      this.effects.spawnHitFlash(this.scene, at, headshot ? 0xffd27a : 0x9be8ff);
      return;
    }
    this.effects.spawnKillBurst(this.scene, at, headshot, style);
  }

  // Punchy feedback when YOU land a kill: a crisp shake, a full-screen edge
  // flash, and a glow pop on the viewmodel — on top of the hit marker, kill
  // confirm text, SFX, and 3D burst handled at the call sites.
  private fireKillFeedback(headshot: boolean) {
    this.addShake(SHAKE_KILL);
    if (!this.reducedEffects) {
      this.killFlash = {
        id: this.nextEventId++,
        headshot,
        remaining: KILL_FLASH_DURATION_SEC,
        total: KILL_FLASH_DURATION_SEC,
      };
    }
    if (this.viewmodelGlow) this.viewmodelGlow.emissiveIntensity = 5.5;
  }

  // Mouse look, applied once per rendered frame (see the tick loop). Decoupled
  // from the fixed 64Hz sim so flick aim is as smooth as the monitor on 144Hz+.
  private applyLook() {
    // Always drain the accumulator so a held-but-not-applied delta (dead/paused/
    // match over) can't pile up and snap the view when control resumes.
    const look = this.input.consumeLook();
    if (!this.locked || this.matchOver || this.killcam !== null || this.replay || (this.taunt && !this.taunt.cancelled)) return;
    this.player.yaw -= look.yawDelta;
    this.player.pitch -= look.pitchDelta;
    if (this.player.pitch < -PITCH_LIMIT) this.player.pitch = -PITCH_LIMIT;
    else if (this.player.pitch > PITCH_LIMIT) this.player.pitch = PITCH_LIMIT;
  }

  private simStep(dt: number) {
    const nowTickMs = performance.now();
    if (this.simEpochMs < 0) this.simEpochMs = nowTickMs;
    this.simTick += 1;
    const wallTick = Math.floor((nowTickMs - this.simEpochMs) / (TICK_DT * 1000));
    if (wallTick - this.simTick > 2) this.simTick = wallTick;
    // Spectators have no local player and never pointer-lock: just age the
    // weapon beams + effects so the watched match's visuals decay normally, and
    // keep the watched-player selection valid.
    if (this.spectator) {
      this.elapsed += dt;
      this.weapon.step(dt, this.scene);
      this.effects.step(dt, this.scene);
      if (this.freecam) this.stepFreecam(dt);
      this.updateSpectatedTarget();
      this.viewmodelRail?.setCharge(Math.min(1, (performance.now() - this.spectatedShotMs) / (RAIL_COOLDOWN * 1000)));
      return;
    }
    if (!this.locked || this.matchOver) return;
    this.elapsed += dt;
    // Ability timers tick whether you are alive or not; an open window closes
    // on its own.
    if (this.abilityCooldownLeft > 0) this.abilityCooldownLeft = Math.max(0, this.abilityCooldownLeft - dt);
    if (this.abilityActiveLeft > 0) this.abilityActiveLeft = Math.max(0, this.abilityActiveLeft - dt);

    let input = this.input.consume();
    // Taunting: movement + fire are locked for the clip (gravity still applies);
    // jump cancels it and hands the controls straight back.
    const tauntLock = this.taunt !== null && !this.taunt.cancelled && this.taunt.t < this.taunt.dur;
    if (tauntLock) {
      if (input.jumpPressed) this.cancelTaunt();
      else {
        input = {
          ...input, forward: false, back: false, left: false, right: false, jump: false, jumpPressed: false,
          dash: false, dashPressed: false, boost: false, boostPressed: false,
          ability: false, abilityPressed: false, fire: false, firePressed: false, zoom: false,
          crouch: false, crouchPressed: false,
        };
      }
    }
    this.wantZoom = input.zoom;
    if (input.chatPressed) this.openChat(); // open the composer (guards inside)
    const dead = this.killcam !== null || (this.botMode === 'bomb' && this.bombLocalDead);

    // While dead, movement is frozen — the camera is owned by the killcam in
    // render(). (Look is drained every frame in applyLook(), so it can't pile up
    // and snap the view on respawn.)
    if (!dead) {
      // Snapshot pre-step state so the viewmodel motion can react to the edges
      // this tick produces: touchdown (dip ∝ impact speed), take-off (ground /
      // air jump / boost), and dash start (inertia shove toward view space).
      const wasGround = this.player.onGround;
      const preVy = this.player.vel.y;
      const wasDashing = this.player.dashTimer > 0;
      // A training challenge's 3-2-1 holds you on the start mark too.
      this.player.step(input, dt, this.map, this.inCountdown || !!this.trainingRange?.frozen);
      const v = this.player.vel;
      if (!wasGround && this.player.onGround) {
        this.viewmodelMotion.onLand(-preVy);
      } else if (
        (wasGround && !this.player.onGround && v.y > 0) ||
        (!wasGround && v.y - preVy > 4)
      ) {
        this.viewmodelMotion.onJump();
      }
      if (!wasDashing && this.player.dashTimer > 0) {
        const yaw = this.player.yaw;
        const sp = Math.hypot(v.x, v.z) || 1;
        this.viewmodelMotion.onDash(
          (-v.x * Math.sin(yaw) - v.z * Math.cos(yaw)) / sp, // forward component
          (v.x * Math.cos(yaw) - v.z * Math.sin(yaw)) / sp, // lateral (+ = right)
        );
      }
      this.movementSfx(dt);
    }

    // Self-heal the local sim: a NaN (degenerate collision) or falling out of
    // the world (boosted through a seam) would otherwise be unrecoverable
    // offline — online the server force-respawns us, but offline nothing does.
    if (!dead) {
      const p = this.player.pos;
      const b = this.map.bounds;
      const finite = Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
      const voided =
        p.y < b.min.y - 6 ||
        p.x < b.min.x - 4 || p.x > b.max.x + 4 ||
        p.z < b.min.z - 4 || p.z > b.max.z + 4;
      if (!finite || voided) {
        this.player.pos = { ...pickFreeSpot(this.map, null, PLAYER_RADIUS) };
        this.player.vel = { x: 0, y: 0, z: 0 };
        this.player.onGround = false;
        this.localRespawnInvuln = LOCAL_RESPAWN_INVULN_SEC;
      }
    }

    // Boost-jump feedback: a cyan spark at the surface the player kicked off.
    if (this.player.didBoost) {
      this.player.didBoost = false;
      const c = this.player.boostContact;
      this.effects.spawnHitFlash(this.scene, new ENG.Vector3(c.x, c.y, c.z), 0x9be8ff);
    }

    this.stepWeaponCooldowns(dt);
    this.effects.step(dt, this.scene);
    if (this.trainingRange) {
      const tp = this.trainingRange.update(dt, { pos: this.player.pos, onGround: this.player.onGround });
      if (tp) this.trainingTeleport(tp);
    }
    if (this.storyRun) {
      this.storyRun.update(dt, {
        pos: this.player.pos,
        onGround: this.player.onGround,
        kills: this.playerFrags,
        deaths: this.playerDeaths,
        active: this.locked,
      });
    }
    if (this.localRespawnInvuln > 0) {
      this.localRespawnInvuln = Math.max(0, this.localRespawnInvuln - dt);
    }
    if (this.bots) {
      // Targetable entities: the local player (only while alive) + all live
      // bots. Each bot skips itself. Resolve any shots they decide to take.
      const enemies: BotTarget[] = [];
      // `invuln`: bots see your spawn protection and hold fire (they still track).
      // Cloaked: the bots lose you completely while the window is open.
      if (!dead && !this.cloaked()) enemies.push({ id: 'player', pos: this.player.pos, team: this.localTeam, invuln: this.localRespawnInvuln > 0 });
      for (const b of this.bots.bots) {
        // A spawn-shielded bot is visible but not shootable, so the others hold
        // their fire the way they do at a protected player's spawn.
        if (b.state.alive) enemies.push({ id: b.state.id, pos: b.state.pos, team: b.getTeam(), invuln: b.isInvulnerable() });
      }
      if (this.botMode === 'bomb') this.updateBomb(dt);
      const intents = this.bots.step(dt, this.map, enemies, this.inCountdown || this.bombPhase === 'roundOver');
      // Bots' footsteps / jumps / landings (3D), from their sim motion.
      for (const b of this.bots.bots) {
        const p = b.state.pos;
        this.motionSfx.sample(b.state.id, p.x, p.y, p.z, this.elapsed, b.state.alive);
        this.heardFootfalls(b.state.id, b.footfalls, p.x, p.y, p.z);
        b.setStreak(this.streaks.get(b.state.id) ?? 0);
      }
      // During the countdown bots are frozen (no intents); afterwards they frag.
      if (!this.inCountdown) for (const intent of intents) this.handleBotShot(intent);
      // Spawn-in effect when a bot materializes (dead→alive), so solo play shows
      // the effect too. A stable per-bot style gives variety without netcode.
      if (!this.reducedEffects) {
        for (const b of this.bots.bots) {
          const was = this.botAlive.get(b.state.id);
          if (b.state.alive && was === false) {
            this.botHp.set(b.state.id, PLAYER_MAX_HP);
            const style = SPAWN_EFFECTS[hashStr(b.state.id) % SPAWN_EFFECTS.length].style;
            this.effects.spawnInBurst(
              this.scene,
              new ENG.Vector3(b.state.pos.x, b.state.pos.y, b.state.pos.z),
              style,
              this.nearCamera(b.state.pos), // a bot spawning on top of us: no column around the camera
            );
          }
          this.botAlive.set(b.state.id, b.state.alive);
        }
      }
    }

    // Cooldown-to-ready transition → reload-ready ping. Fires once per shot —
    // not for Flick's fast rail, where every ~0.3 s it would just be noise.
    const readyWeapon = this.effectiveWeapon();
    const ready = this.cooldownLeft(readyWeapon) === 0;
    if (ready && !this.weaponWasReady && !dead && this.cooldownTotalFor(readyWeapon) >= RAIL_COOLDOWN) {
      this.audio.play('reload-ready', 0.6);
    }
    this.weaponWasReady = ready;

    // RMB is ALWAYS the character ability. The slot-3 guard rides its own held
    // key (Settings → Controls, Q by default), so a katana or shield pick never
    // takes the ability away.
    const guardSlot = this.activeSlot === 'melee' && this.localLoadout.melee !== 'blade';
    this.setGuard(guardSlot && input.guard && !dead && !this.inCountdown);
    if (input.abilityPressed && !dead && !this.inCountdown && !(this.taunt && !this.taunt.cancelled)) {
      this.useAbility();
    }
    // A cancelled taunt (jump) hands aim and fire back at once, while the camera glides home.
    // The Pulse Rifle is automatic: hold fire and the weapon's own cooldown paces it.
    const autoWeapon = this.effectiveWeapon();
    const autoFire = !!WEAPONS[autoWeapon].auto && input.fireHeld && this.cooldownLeft(autoWeapon) <= 0;
    if ((input.firePressed || autoFire) && !dead && !this.inCountdown && (this.trainingRange?.canFire() ?? true) && !(this.taunt && !this.taunt.cancelled)) this.handleFire();

    // Position broadcast at the sim-tick rate, with idle dedup. Sending fresher
    // samples (vs the old 32Hz) reduces the snapshot-aliasing jitter remote
    // viewers see (see POS_SEND_HZ); the dedup keeps an idle player near-silent.
    if (this.net) {
      this.posSendAccumMs += dt * 1000;
      const intervalMs = 1000 / POS_SEND_HZ;
      if (this.posSendAccumMs >= intervalMs) {
        this.posSendAccumMs = 0;
        const p = this.player.pos;
        const moved =
          Math.abs(p.x - this.lastSentPos.x) > POS_EPSILON ||
          Math.abs(p.y - this.lastSentPos.y) > POS_EPSILON ||
          Math.abs(p.z - this.lastSentPos.z) > POS_EPSILON ||
          Math.abs(this.player.yaw - this.lastSentYaw) > YAW_EPSILON ||
          Math.abs(this.player.pitch - this.lastSentPitch) > YAW_EPSILON;
        const nowMs = performance.now();
        if (moved || this.lastSentMoved || nowMs - this.lastPosSentMs >= POS_HEARTBEAT_MS) {
          this.lastSentMoved = moved;
          // HOLD: the ticks since the last upload were skipped because nothing
          // changed (dedup / paused / frozen sim), so the server holds the
          // previous pose across the gap instead of gliding through it.
          const flags = this.lastSentTick >= 0 && this.simTick - this.lastSentTick > 1 ? POS_FLAG_HOLD : 0;
          this.net.sendPosition(p.x, p.y, p.z, this.player.yaw, this.player.pitch, this.simTick, flags);
          this.lastSentTick = this.simTick;
          this.lastSentPos.x = p.x;
          this.lastSentPos.y = p.y;
          this.lastSentPos.z = p.z;
          this.lastSentYaw = this.player.yaw;
          this.lastSentPitch = this.player.pitch;
          this.lastPosSentMs = nowMs;
        }
      }
    }
  }

  // Local prediction of whether a shot hit a remote player, mirroring the
  // server's lag-comp raycast: same hitbox dims (PLAYER_RADIUS × PLAYER_HEIGHT),
  // same headshot fraction, same skip rules (spawn-invuln, friendly fire in TDM,
  // dead/hidden), capped at the wall distance. Cast against the RENDERED
  // (interpolated, delayed) positions — exactly what the server rewinds to — so
  // the prediction agrees with the authoritative result the vast majority of the
  // time. Used only to show instant hit feedback; never touches score.
  private predictRemoteHit(
    origin: ENG.Vector3,
    dir: ENG.Vector3,
    maxDist: number,
  ): { hit: boolean; headshot: boolean; t: number } {
    if (!this.net) return { hit: false, headshot: false, t: maxDist };
    const tdm = this.net.mode === 'tdm';
    const localTeam = this.net.localTeam;
    let bestT = maxDist;
    let hit = false;
    let headshot = false;
    // Raycast the freshly-interpolated snapshot positions (net.remotes) — the
    // exact positions the server rewinds to at our renderTime. Players hidden
    // during their killcam / dropped are absent from net.remotes, so skipped.
    for (const [, snap] of this.net.remotes) {
      if (snap.invulnMs > 0) continue; // protected — server won't count it
      if (tdm && localTeam != null && snap.team === localTeam) continue; // friendly fire off
      const px = snap.pos.x;
      const py = snap.pos.y;
      const pz = snap.pos.z;
      this.tmpAabb.min.x = px - PLAYER_RADIUS;
      this.tmpAabb.min.y = py;
      this.tmpAabb.min.z = pz - PLAYER_RADIUS;
      this.tmpAabb.max.x = px + PLAYER_RADIUS;
      this.tmpAabb.max.y = py + PLAYER_HEIGHT;
      this.tmpAabb.max.z = pz + PLAYER_RADIUS;
      const t = rayAabb(origin, dir, this.tmpAabb);
      if (t == null || t <= 0 || t >= bestT) continue;
      bestT = t;
      hit = true;
      const hitY = origin.y + dir.y * t;
      headshot = hitY >= py + PLAYER_HEIGHT * BOT_HEADSHOT_THRESHOLD;
    }
    return { hit, headshot, t: bestT };
  }

  // Training range: put the player on a challenge's start mark (or back at the
  // hub), standing still, facing down the course / range.
  private trainingTeleport(tp: TrainingTeleport) {
    this.player.pos = { ...tp.pos };
    this.player.resetMotion();
    this.player.yaw = tp.yaw;
    this.player.pitch = 0;
    this.emitHud();
  }

  // Dev / QA hook (window.__ig): start a training challenge without the pad.
  startTrainingChallenge(id: 'flick' | 'strafers' | 'course' | 'gauntlet') {
    if (this.trainingRange) this.trainingTeleport(this.trainingRange.begin(id));
  }

  private tryTrainingRestart() {
    if (!this.trainingRange || this.chatOpen || !this.locked) return;
    this.trainingTeleport(this.trainingRange.restart());
  }

  // The four slots the menu picked. Gun Game still overrides the guns with its
  // tier weapon; 1 / 2 / 3 / 4 stay live swaps.
  setLoadout(loadout: GunLoadout) {
    const next = normalizeLoadout(loadout.primary, loadout.secondary, loadout.melee, loadout.utility);
    const same =
      next.primary === this.localLoadout.primary &&
      next.secondary === this.localLoadout.secondary &&
      next.melee === this.localLoadout.melee &&
      next.utility === this.localLoadout.utility;
    if (same) return;
    const meleeChanged = next.melee !== this.localLoadout.melee || next.utility !== this.localLoadout.utility;
    this.localLoadout = next;
    // Online the server must know the melee/utility (it resolves the guard and
    // the shield break). Re-sent on every join by NetClient.
    this.net?.setLocalKit({ melee: next.melee, utility: next.utility });
    if (meleeChanged) this.resetLifeKit();
    this.emitHud();
  }

  // A fresh life: the shield is whole, the guard is down and a flash wears off.
  private resetLifeKit() {
    this.shieldHits = SHIELD_BREAK_HITS;
    this.guardOn = false;
    this.katanaReadyAt = 0;
    this.blindUntil = 0;
    this.net?.sendGuard(false);
  }

  // ── Slot 3 guard ─────────────────────────────────────────────────────────
  // Hold the guard key with the katana or the riot shield out. The blade has no
  // guard, and RMB stays the character ability on every slot.
  private setGuard(on: boolean) {
    if (on === this.guardOn) return;
    this.guardOn = on;
    this.net?.sendGuard(on);
    this.emitHud();
  }

  // Did the guard stop this shot? Only the front cone counts, and only a shot
  // (the frag blast never asks). Online the server runs the same check with the
  // same numbers; this is the offline path and the instant feedback.
  private guardBlocks(shooterPos: { x: number; y: number; z: number }, now = performance.now()): boolean {
    if (!this.guardOn) return false;
    const melee = this.localLoadout.melee;
    if (melee === 'blade') return false;
    this.tmpEuler.set(0, this.player.yaw, 0, 'YXZ');
    this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
    const dx = shooterPos.x - this.player.pos.x;
    const dz = shooterPos.z - this.player.pos.z;
    const dl = Math.hypot(dx, dz);
    if (dl > 1e-4) {
      const dot = (this.tmpForward.x * dx + this.tmpForward.z * dz) / dl;
      if (dot < Math.cos((GUARD_CONE_DEG * Math.PI) / 180)) return false;
    }
    if (melee === 'shield') {
      if (this.shieldHits <= 0) return false; // broken for this life
      this.shieldHits -= 1;
    } else {
      // The parry stays live for as long as the key is held: a deflect only
      // costs the short recovery, so holding the guard is what a player expects.
      if (now < this.katanaReadyAt) return false;
      this.katanaReadyAt = now + KATANA_PARRY_GAP_MS;
    }
    this.onBlocked();
    return true;
  }

  private onBlocked() {
    this.blockedFlash += 1;
    this.meleeSwing = Math.max(this.meleeSwing, 0.55);
    this.addShake(SHAKE_FIRE * 0.5);
    this.audio.play('reload-ready', 0.45);
    const p = this.player.pos;
    this.effects.spawnHitFlash(
      this.scene,
      new ENG.Vector3(p.x, p.y + EYE_HEIGHT * 0.9, p.z),
      0x9ff4ff,
    );
    this.emitHud();
  }

  // 0..1 white-out from the last flashbang (the HUD draws it).
  private blindLevel(now: number): number {
    if (this.blindUntil <= now) return 0;
    return Math.max(0, Math.min(1, (this.blindUntil - now) / Math.max(1, this.blindTotal)));
  }

  // Legacy single-gun entry point (old callers): it sets the primary.
  setStartingWeapon(id: unknown) {
    this.setLoadout({ ...this.localLoadout, primary: normalizeLoadout(id, this.localLoadout.secondary).primary });
  }

  // The menu's character pick: the RMB ability changes with it. Most abilities
  // are purely local; a Trip Mine is planted by the server (see placeTrap).
  setCharacter(id: unknown) {
    const next = characterById(id);
    if (next === this.character) return;
    this.character = next;
    this.player.boostEnabled = characterDef(next).ability === 'boost';
    this.abilityActiveLeft = 0;
    this.abilityCooldownLeft = 0;
    this.clearTraps();
    this.emitHud();
  }

  // RMB edge. Vanguard's Boost Jump belongs to the player (it needs the surface
  // probe); 8 Eyes and Cloak are timed windows this class owns; a Trip Mine is
  // an instant placement (online the server does the planting).
  private useAbility() {
    const def = characterDef(this.character);
    if (def.ability === 'boost' || this.abilityCooldownLeft > 0) return;
    this.abilityActiveLeft = def.duration;
    this.abilityCooldownLeft = def.cooldown;
    this.abilityUseId += 1;
    if (def.ability === 'trap') this.placeTrap();
    // Cloak is the one ability other players must be told about: their clients
    // draw our body, so the server relays the window (and clamps it).
    else if (def.ability === 'cloak') this.net?.sendCloak(def.duration * 1000);
    this.audio.play('reload-ready', 0.5); // a short charge blip (no new clip)
  }

  private abilityHud(): AbilityHud {
    const def = characterDef(this.character);
    if (def.ability === 'boost') {
      // Vanguard's pip mirrors the player's own boost cooldown.
      return {
        id: def.ability,
        name: def.abilityName,
        short: def.short,
        accent: def.accent,
        cooldown: this.player.boostCooldown,
        cooldownTotal: def.cooldown,
        active: false,
        ready: this.player.boostCooldown <= 0,
        useId: this.abilityUseId,
      };
    }
    return {
      id: def.ability,
      name: def.abilityName,
      short: def.short,
      accent: def.accent,
      cooldown: this.abilityCooldownLeft,
      cooldownTotal: def.cooldown,
      active: this.abilityActiveLeft > 0,
      ready: this.abilityCooldownLeft <= 0,
      useId: this.abilityUseId,
    };
  }

  setActiveSlot(slot: LoadoutSlot) {
    if (slot === this.activeSlot) return;
    this.activeSlot = slot;
    // Point the shared Railgun clock at the newly held weapon, so its own
    // recharge (not the previous slot's) is what the viewmodel + HUD show.
    const weapon = this.effectiveWeapon();
    this.weapon.cooldown = this.cooldownLeft(weapon);
    this.weapon.cooldownTotal = this.cooldownTotalFor(weapon);
    // Don't let a swap into an already-charged gun fire the "reload ready" cue.
    this.weaponWasReady = this.weapon.cooldown === 0;
    this.emitHud();
  }

  // ── Per-weapon cooldowns ────────────────────────────────────────────────
  // Every weapon (primary, secondary, blade) cools down on its own clock. The
  // Railgun instance only mirrors the ACTIVE weapon's remaining time because it
  // owns the shared recharge/coil state the viewmodel and HUD read.

  private cooldownLeft(weapon: WeaponId): number {
    return this.weaponCooldowns.get(weapon) ?? 0;
  }

  private cooldownTotalFor(weapon: WeaponId): number {
    return this.weaponCooldownTotals.get(weapon) ?? WEAPONS[weapon].cooldown;
  }

  private setWeaponCooldown(weapon: WeaponId, left: number, total: number) {
    this.weaponCooldowns.set(weapon, Math.max(0, left));
    this.weaponCooldownTotals.set(weapon, Math.max(0.01, total));
    this.weapon.cooldown = this.cooldownLeft(weapon);
    this.weapon.cooldownTotal = this.cooldownTotalFor(weapon);
  }

  private resetWeaponCooldowns() {
    this.weaponCooldowns.clear();
    this.weaponCooldownTotals.clear();
    this.weapon.cooldown = 0;
    this.weapon.cooldownTotal = this.cooldownTotalFor(this.effectiveWeapon());
  }

  private stepWeaponCooldowns(dt: number) {
    const active = this.effectiveWeapon();
    for (const [weapon, left] of this.weaponCooldowns) {
      if (weapon === active || left <= 0) continue;
      this.weaponCooldowns.set(weapon, Math.max(0, left - dt));
    }
    // Let Railgun.step own the active clock (it also publishes the coil charge).
    this.weapon.cooldown = this.cooldownLeft(active);
    this.weapon.cooldownTotal = this.cooldownTotalFor(active);
    this.weapon.step(dt, this.scene);
    this.weaponCooldowns.set(active, this.weapon.cooldown);
  }

  // ── Voice chat ──────────────────────────────────────────────────────────
  // Open or close the mic/mesh to match the setting + room state. Safe to call
  // repeatedly (settings change, join, reconnect, leave).
  setVoiceEnabled(on: boolean) {
    if (this.voiceEnabled === on) return;
    this.voiceEnabled = on;
    this.syncVoice();
    this.emitHud();
  }

  toggleVoiceMute() {
    if (!this.voice.isEnabled()) return;
    this.voice.toggleMute();
    this.emitHud();
  }

  private syncVoice() {
    const id = this.net?.clientId ?? '';
    const live = this.voiceEnabled && !!this.net && !this.spectator && this.net.status === 'open' && !!id;
    if (!live) {
      if (!this.voiceEnabled || !this.net || this.spectator || this.net.status !== 'open') {
        this.net?.sendVoice(false);
        this.voice.disable();
      }
      return;
    }
    if (this.voice.isEnabled()) {
      // Reconnect: adopts the (possibly new) local id without dropping the mic.
      void this.voice.enable(id);
      this.net?.sendVoice(true);
      return;
    }
    void this.voice.enable(id).then(() => {
      if (!this.voiceEnabled || !this.net) {
        this.voice.disable();
        return;
      }
      // A denied/blocked mic must not announce us as a voice peer.
      this.net.sendVoice(this.voice.isEnabled());
      this.emitHud();
    });
  }

  private buildVoiceHud(): VoiceHud {
    const snap = this.voice.snapshot();
    return {
      enabled: snap.enabled,
      supported: snap.supported,
      talking: snap.talking,
      muted: snap.muted,
      error: snap.error,
      peers: snap.peers.map((p) => ({
        id: p.id,
        name: this.net?.nameOf(p.id) || 'Player',
        speaking: p.speaking,
        connected: p.connected,
      })),
    };
  }

  // ── Ammo & reload ──────────────────────────────────────────────────────
  // Each gun has a magazine and a reload. The cooldown still paces individual
  // shots; the mag is the reason to break off. The client paces the reload and
  // draws the HUD bar, while the server owns online ammo (see handleShoot /
  // handleReload) so a modified client can't skip the pause.
  private roundsOf(gun: GunId): number {
    const have = this.mags.get(gun);
    if (have !== undefined) return have;
    const full = WEAPONS[gun].mag;
    this.mags.set(gun, full);
    return full;
  }

  private isReloading(gun: GunId): boolean {
    return this.reloadGun === gun && this.reloadUntil > performance.now();
  }

  // One reload at a time: starting another gun's reload before this one lands
  // would strand the first magazine empty.
  private get reloadBusy(): boolean {
    return this.reloadGun !== null && this.reloadUntil > performance.now();
  }

  private resetMags() {
    this.mags.clear();
    this.reloadUntil = 0;
    this.reloadGun = null;
  }

  // Spend a round for a shot that is about to happen; false means "don't fire".
  // An empty magazine starts the reload, so a click at slide-lock is never a
  // dead input.
  private spendRound(gun: GunId): boolean {
    if (this.isReloading(gun)) return false;
    const left = this.roundsOf(gun);
    if (left <= 0) {
      this.tryReload();
      return false;
    }
    this.mags.set(gun, left - 1);
    return true;
  }

  private tryReload() {
    if (!this.locked || this.spectator || this.killcam || this.matchOver || this.replay) return;
    if (this.activeSlot !== 'primary' && this.activeSlot !== 'secondary') return;
    const gun = this.effectiveWeapon();
    if (isMeleeWeapon(gun)) return;
    if (this.reloadBusy) return;
    if (this.roundsOf(gun) >= WEAPONS[gun].mag) return;
    this.reloadStartedAt = performance.now();
    this.reloadUntil = this.reloadStartedAt + WEAPONS[gun].reload * 1000;
    this.reloadGun = gun;
    this.emitHud();
    // Online the server refills its copy on the same timer.
    this.net?.sendReload(gun);
  }

  // Finish a reload once its window closes (stepped every frame).
  private updateReload(nowMs: number) {
    if (this.reloadUntil <= 0 || nowMs < this.reloadUntil) return;
    const gun = this.reloadGun;
    if (gun) this.mags.set(gun, WEAPONS[gun].mag);
    this.reloadUntil = 0;
    this.reloadGun = null;
    if (gun && !this.killcam && !this.matchOver) this.audio.play('reload-ready', 0.4);
    this.emitHud();
  }

  // The weapon actually fired: Gun Game forces the ladder gun for the two gun
  // slots; the blade is the blade whatever the mode.
  private effectiveWeapon(): WeaponId {
    if (this.activeSlot === 'melee') return this.localLoadout.melee;
    if (this.netMode === 'gungame' && this.net?.clientId) {
      return gunGameWeapon(this.net.modeState?.gungame?.tiers[this.net.clientId] ?? 0);
    }
    if (this.activeSlot === 'utility') return this.localLoadout.primary; // display only
    return loadoutSlotWeapon(this.localLoadout, this.activeSlot);
  }

  // ── Utility (slot 4) ───────────────────────────────────────────────────
  // The throw is validated by the server exactly like a shot; both ends then
  // run game/grenade.ts from the same inputs, so the landing point is the same
  // for everyone. A frag damages local bots here (remote players are the
  // server's job); flash and smoke only affect perception.
  private useUtility() {
    if (this.spectator || this.killcam || this.matchOver || this.replay || !this.locked) return;
    if (this.fragCharges <= 0) return;
    const kind = this.localLoadout.utility;
    if (kind === 'medkit') {
      this.useMedkit();
      return;
    }
    this.tmpEuler.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
    this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
    const origin = new ENG.Vector3(
      this.player.pos.x + this.tmpForward.x * 0.35,
      this.player.pos.y + EYE_HEIGHT + this.tmpForward.y * 0.35,
      this.player.pos.z + this.tmpForward.z * 0.35,
    );
    this.grenadeId += 1;
    const dir = { x: this.tmpForward.x, y: this.tmpForward.y, z: this.tmpForward.z };
    const fuse = kind === 'flash' ? FLASH_FUSE_S : kind === 'smoke' ? SMOKE_FUSE_S : FRAG_FUSE_S;
    const path = grenadePath(origin, grenadeVelocity(dir), fuse, this.map.boxes);
    this.spawnGrenade(path, performance.now(), fuse * 1000, kind);
    this.fragCharges = 0;
    this.utilityRechargeMs = FRAG_RECHARGE_S * 1000;
    this.fragRechargeAt = performance.now() + this.utilityRechargeMs;
    this.throwPose = 1;
    this.audio.play('fire', 0.45);
    this.net?.sendThrow(origin, dir, kind);
    this.emitHud();
  }

  // The med kit heals on the spot. Online the server owns HP, so it applies the
  // heal and echoes the authoritative value back (`onHeal`).
  private useMedkit() {
    // No charge burned at full health (the server refuses the heal; the HUD
    // should not lose the kit for it).
    if (this.localHp >= PLAYER_MAX_HP) return;
    this.fragCharges = 0;
    this.utilityRechargeMs = MEDKIT_RECHARGE_S * 1000;
    this.fragRechargeAt = performance.now() + this.utilityRechargeMs;
    this.localHp = Math.min(PLAYER_MAX_HP, this.localHp + MEDKIT_HEAL);
    this.throwPose = 1; // the held case lifts toward the view for the heal
    this.audio.play('reload-ready', 0.65);
    this.net?.sendHeal();
    this.emitHud();
  }

  private spawnGrenade(
    path: GrenadeVec[],
    startMs: number,
    fuseMs: number,
    kind: 'frag' | 'flash' | 'smoke' | 'gl' | 'flare' = 'frag',
  ) {
    if (!this.grenadeGeo) {
      this.grenadeGeo = new ENG.SphereGeometry(GRENADE_RADIUS, 10, 8);
      this.grenadeMat = new ENG.MeshStandardMaterial({
        color: 0x2b3a2f,
        roughness: 0.5,
        metalness: 0.4,
        emissive: 0xffb347,
        emissiveIntensity: 0.4,
      });
    }
    const mesh = new ENG.Mesh(this.grenadeGeo, this.grenadeMat as ENG.Material);
    mesh.position.set(path[0].x, path[0].y, path[0].z);
    this.scene.add(mesh);
    // A flash reads brighter in flight, a smoke canister cooler, the 40 mm
    // round olive with a lit tracer, and the flare a hot ember that burns as it
    // flies.
    if (kind !== 'frag') {
      const tint =
        kind === 'flash' ? 0xf2f6ff : kind === 'gl' ? 0x9bb35a : kind === 'flare' ? 0xff6a24 : 0x9aa6b2;
      mesh.material = new ENG.MeshStandardMaterial({
        color: tint,
        roughness: 0.5,
        metalness: 0.35,
        emissive: tint,
        emissiveIntensity: kind === 'flare' ? 2.4 : 0.35,
      });
    }
    // A flare is a light as well as a round: its lamp rides with the mesh, so it
    // is freed with it and lights the walls it passes.
    let lamp: ENG.PointLight | null = null;
    if (kind === 'flare') {
      lamp = new ENG.PointLight(0xff7a2a, 8, 12, 2);
      mesh.add(lamp);
    }
    this.grenades.push({
      mesh, path, startMs, fuseMs: Math.max(80, fuseMs), kind,
      lamp, nextStarMs: startMs, nextSmokeMs: startMs,
    });
  }

  // The flare that stays behind: a short stick on the floor with a lit tip and
  // a lamp, feeding the same star and smoke the flight used. Purely visual —
  // the damage is the burst.
  private spawnBurningFlare(pos: GrenadeVec) {
    if (!this.flareStickGeo) {
      this.flareStickGeo = new ENG.CylinderGeometry(0.022, 0.022, 0.26, 6, 1);
      this.flareStickMat = new ENG.MeshStandardMaterial({
        color: 0x2c2b2d,
        roughness: 0.8,
        metalness: 0.2,
        emissive: 0xff5a1e,
        emissiveIntensity: 0.8,
      });
    }
    const stick = new ENG.Mesh(this.flareStickGeo, this.flareStickMat as ENG.Material);
    stick.rotation.set(0.34, Math.random() * Math.PI * 2, 0.26); // landed on its side
    stick.position.set(pos.x, pos.y + 0.06, pos.z);
    const lamp = new ENG.PointLight(0xff7a2a, 10, 13, 2);
    lamp.position.set(pos.x, pos.y + 0.22, pos.z);
    this.scene.add(stick, lamp);
    const now = performance.now();
    this.burningFlares.push({
      stick, lamp, tip: { x: pos.x, y: pos.y + 0.26, z: pos.z },
      untilMs: now + FLARE_BURN_S * 1000,
      nextStarMs: now, nextSmokeMs: now,
    });
  }

  private updateBurningFlares(nowMs: number) {
    for (let i = this.burningFlares.length - 1; i >= 0; i--) {
      const f = this.burningFlares[i];
      const left = f.untilMs - nowMs;
      if (left <= 0) {
        this.scene.remove(f.stick, f.lamp);
        this.burningFlares.splice(i, 1);
        continue;
      }
      // It dies down over the last 1.5 s instead of blinking off.
      const fade = Math.min(1, left / 1500);
      this.tmpFlareAt.set(f.tip.x, f.tip.y, f.tip.z);
      if (nowMs >= f.nextStarMs) {
        f.nextStarMs = nowMs + 45;
        this.effects.spawnFlareStar(this.scene, this.tmpFlareAt, 0xff8a34, 0.5 * (0.35 + 0.65 * fade), 0.12);
      }
      if (nowMs >= f.nextSmokeMs) {
        f.nextSmokeMs = nowMs + 130;
        this.effects.spawnFlareSmoke(this.scene, this.tmpFlareAt);
        this.effects.spawnFlareSparks(this.scene, this.tmpFlareAt, 0xffb066, 0.3 * fade);
      }
      const s = nowMs * 0.001;
      f.lamp.intensity = 10 * fade * (0.78 + 0.22 * Math.sin(s * 41) * Math.sin(s * 9.3));
    }
  }

  private updateGrenades(nowMs: number) {
    // One charge, refilled on a timer after each use (frag 14 s, med kit 22 s).
    if (this.fragCharges <= 0 && nowMs >= this.fragRechargeAt) {
      this.fragCharges = 1;
      this.emitHud();
    }
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      const t = Math.min(1, (nowMs - g.startMs) / g.fuseMs);
      const idx = Math.min(g.path.length - 1, Math.round(t * (g.path.length - 1)));
      const p = g.path[idx];
      g.mesh.position.set(p.x, p.y, p.z);
      // A flare burns the whole way: a hot star on its head, a slow smoke line
      // behind it and a lamp that never holds steady. Star and smoke go out on
      // their own beats — one sprite per frame would flood the shared pool.
      if (g.kind === 'flare') {
        this.tmpFlareAt.set(p.x, p.y, p.z);
        if (nowMs >= g.nextStarMs) {
          g.nextStarMs = nowMs + 33;
          this.effects.spawnFlareStar(this.scene, this.tmpFlareAt);
        }
        if (nowMs >= g.nextSmokeMs) {
          g.nextSmokeMs = nowMs + 90;
          this.effects.spawnFlareSmoke(this.scene, this.tmpFlareAt);
        }
        if (g.lamp) {
          const s = nowMs * 0.001;
          g.lamp.intensity = 7 + 1.6 * Math.sin(s * 37) * Math.sin(s * 13.7);
        }
      }
      if (t < 1) continue;
      this.scene.remove(g.mesh);
      // The per-kind tint was a one-off material: give it back.
      const m = g.mesh.material as ENG.Material;
      if (g.kind !== 'frag' && m !== this.grenadeMat) m.dispose();
      this.grenades.splice(i, 1);
      this.explodeGrenade(p, g.kind);
    }
  }

  private explodeGrenade(pos: GrenadeVec, kind: 'frag' | 'flash' | 'smoke' | 'gl' | 'flare' = 'frag') {
    if (kind === 'smoke') {
      this.spawnSmoke(pos);
      this.audio.play('reload-ready', 0.35);
      return;
    }
    if (kind === 'flash') {
      this.blindAt(pos);
      this.effects.spawnHitFlash(this.scene, new ENG.Vector3(pos.x, pos.y, pos.z), 0xffffff);
      this.audio.play('kill', 0.3);
      this.addShake(SHAKE_KILL * 0.25);
      return;
    }
    const at = new ENG.Vector3(pos.x, pos.y, pos.z);
    // A flare bursts as a hot, small pop: a bright flash and a little damage,
    // not the dirt-and-fire of a grenade.
    if (kind === 'flare') {
      this.effects.spawnHitFlash(this.scene, at, 0xffa451);
      this.effects.spawnFlareStar(this.scene, at, 0xffa451, 1.5, 0.2);
      this.effects.spawnFlareSparks(this.scene, at);
      this.audio.play('fire', 0.4);
      this.blastBots(pos, FLARE_RADIUS, FLARE_MAX_DAMAGE, FLARE_MIN_DAMAGE);
      this.spawnBurningFlare(pos);
      return;
    }
    this.spawnKillEffect(at, false, this.killEffectStyle);
    this.audio.play('kill', 0.45);
    this.addShake(SHAKE_KILL * 0.7);
    // A launcher round bursts wider and harder than a hand-thrown frag.
    if (kind === 'gl') this.blastBots(pos, GL_RADIUS, GL_MAX_DAMAGE, GL_MIN_DAMAGE);
    else this.blastBots(pos);
  }

  // Flashbang: within FLASH_RADIUS, a target looking at the pop is whitened for
  // FLASH_BLIND_S (shorter at the rim). Every client blinds its own player; the
  // same pop also takes the offline bots' aim away.
  private blindAt(pos: GrenadeVec) {
    const now = performance.now();
    const px = this.player.pos.x;
    const py = this.player.pos.y + EYE_HEIGHT;
    const pz = this.player.pos.z;
    const dx = pos.x - px;
    const dy = pos.y - py;
    const dz = pos.z - pz;
    const dist = Math.hypot(dx, dy, dz);
    if (!this.spectator && dist <= FLASH_RADIUS) {
      this.tmpEuler.set(0, this.player.yaw, 0, 'YXZ');
      this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
      const hl = Math.max(1e-4, Math.hypot(dx, dz));
      const facing = (this.tmpForward.x * dx + this.tmpForward.z * dz) / hl;
      // Turn away and the pop only clips you: -0.25 is a hard turn, 1 is facing it.
      // Turn away and the pop still clips you (a flash lands on you either way);
      // facing it is the full effect. The floor is high enough that a flash in
      // your space always reads as a blind, not a flicker.
      const turn = Math.max(0, Math.min(1, (facing + 0.25) / 1.25));
      const falloff = 1 - 0.4 * Math.min(1, dist / FLASH_RADIUS);
      const ms = FLASH_BLIND_S * 1000 * falloff * (0.45 + 0.55 * turn);
      if (ms > this.blindUntil - now) {
        this.blindUntil = now + ms;
        this.blindTotal = ms;
      }
      this.emitHud();
    }
    for (const b of this.bots?.bots ?? []) {
      if (!b.state.alive) continue;
      const bd = Math.hypot(b.state.pos.x - pos.x, b.state.pos.y + BOT_HEIGHT * 0.6 - pos.y, b.state.pos.z - pos.z);
      if (bd <= FLASH_RADIUS) this.botBlind.set(b.state.id, now + FLASH_BLIND_S * 1000);
    }
  }

  // Smoke: a soft, growing cloud that lives SMOKE_DURATION_S. It blocks sight
  // lines for the offline bots (smokeBlocks) and, of course, for the eye.
  private spawnSmoke(pos: GrenadeVec) {
    const group = new ENG.Group();
    const mats: ENG.Material[] = [];
    const geos: ENG.BufferGeometry[] = [];
    const puffs = this.reducedEffects ? 3 : 6;
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * Math.PI * 2;
      const r = SMOKE_RADIUS * (0.18 + 0.42 * ((i * 37) % 11) / 11);
      const geo = new ENG.IcosahedronGeometry(SMOKE_RADIUS * (0.5 + 0.12 * ((i * 53) % 7) / 7), 1);
      const mat = new ENG.MeshStandardMaterial({
        color: 0xb9c0c6,
        roughness: 1,
        metalness: 0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        flatShading: true,
      });
      const puff = new ENG.Mesh(geo, mat);
      puff.position.set(Math.cos(a) * r, 0.35 + 0.45 * ((i * 17) % 5) / 5, Math.sin(a) * r);
      group.add(puff);
      mats.push(mat);
      geos.push(geo);
    }
    group.position.set(pos.x, pos.y, pos.z);
    this.scene.add(group);
    this.smokeClouds.push({
      group,
      mats,
      geos,
      bornMs: performance.now(),
      untilMs: performance.now() + SMOKE_DURATION_S * 1000,
      pos,
    });
  }

  private updateSmoke(nowMs: number) {
    for (let i = this.smokeClouds.length - 1; i >= 0; i--) {
      const s = this.smokeClouds[i];
      const age = nowMs - s.bornMs;
      const left = s.untilMs - nowMs;
      if (left <= 0) {
        this.scene.remove(s.group);
        for (const g of s.geos) g.dispose();
        for (const m of s.mats) m.dispose();
        this.smokeClouds.splice(i, 1);
        continue;
      }
      // Eased both ways: the cloud blooms open, holds, then thins out. A linear
      // ramp pops at the start and stops dead at the end.
      const inRaw = Math.min(1, age / 900);
      const outRaw = Math.min(1, left / 1800);
      const grow = inRaw * inRaw * (3 - 2 * inRaw);
      const fadeOut = outRaw * outRaw * (3 - 2 * outRaw);
      if (inRaw >= 1 && fadeOut >= 1) continue; // settled cloud: nothing to animate
      const alpha = 0.66 * grow * fadeOut;
      for (const m of s.mats) (m as ENG.MeshStandardMaterial).opacity = alpha;
      s.group.scale.setScalar(0.55 + 0.45 * grow);
      s.group.position.y = s.pos.y + 0.12 * grow;
    }
  }

  // Does a live smoke cloud sit on the line between two points? (bot sight)
  private smokeBlocks(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean {
    if (this.smokeClouds.length === 0) return false;
    const ax = b.x - a.x;
    const ay = b.y - a.y;
    const az = b.z - a.z;
    const len2 = ax * ax + ay * ay + az * az;
    if (len2 < 1e-6) return false;
    for (const s of this.smokeClouds) {
      const t = Math.max(0, Math.min(1, ((s.pos.x - a.x) * ax + (s.pos.y - a.y) * ay + (s.pos.z - a.z) * az) / len2));
      const cx = a.x + ax * t;
      const cy = a.y + ay * t;
      const cz = a.z + az * t;
      if (Math.hypot(cx - s.pos.x, cy - s.pos.y, cz - s.pos.z) < SMOKE_RADIUS * 0.9) return true;
    }
    return false;
  }

  // Closest point on a bot's box to the blast, with a wall check: cover eats
  // the blast rather than letting it splash through geometry.
  // Damage every enemy bot within `radius`, with a wall check. Defaults are the
  // frag's blast; a Trip Mine passes a tight, lethal radius of its own.
  private blastBots(
    pos: GrenadeVec,
    radius = FRAG_RADIUS,
    maxDamage = FRAG_MAX_DAMAGE,
    minDamage = FRAG_MIN_DAMAGE,
  ) {
    const bots = this.bots?.bots ?? [];
    let anyKill = false;
    let totalDamage = 0;
    let hitCount = 0;
    let hitTargetId: string | null = null;
    let hitPos: { x: number; y: number; z: number } | null = null;
    for (const bot of bots) {
      if (!bot.state.alive) continue;
      if (bot.isInvulnerable()) continue; // spawn-protected: the blast doesn't land
      if (this.localTeam != null && bot.getTeam() === this.localTeam) continue;
      const b = bot.bounds();
      const cx = Math.max(b.min.x, Math.min(b.max.x, pos.x));
      const cy = Math.max(b.min.y, Math.min(b.max.y, pos.y));
      const cz = Math.max(b.min.z, Math.min(b.max.z, pos.z));
      const dist = Math.hypot(cx - pos.x, cy - pos.y, cz - pos.z);
      if (dist > radius) continue;
      const dx = cx - pos.x;
      const dy = cy - pos.y;
      const dz = cz - pos.z;
      const len = Math.hypot(dx, dy, dz);
      let blocked = false;
      if (len > 0.05) {
        const d = { x: dx / len, y: dy / len, z: dz / len };
        for (const wall of this.map.boxes) {
          const t = rayAabb(pos, d, wall);
          if (t !== null && t > 0.05 && t < len - 0.05) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) continue;
      const falloff = 1 - dist / radius;
      const damage = minDamage + (maxDamage - minDamage) * falloff;
      this.effects.spawnHitFlash(this.scene, new ENG.Vector3(cx, cy, cz), 0xffc27a);
      const hpBefore = this.botHp.get(bot.state.id) ?? PLAYER_MAX_HP;
      const hpLeft = Math.max(0, hpBefore - damage);
      this.botHp.set(bot.state.id, hpLeft);
      const dealt = hpBefore - hpLeft;
      if (dealt > 0) {
        totalDamage += dealt;
        hitCount += 1;
        if (hitCount === 1) {
          hitTargetId = bot.state.id;
          hitPos = { x: cx, y: cy + 0.25, z: cz };
        } else {
          hitTargetId = null; // several victims: keep the summed popup unstacked
        }
      }
      if (hpLeft > 0) continue;
      anyKill = true;
      this.spawnKillEffect(
        new ENG.Vector3(bot.state.pos.x, bot.centerY(), bot.state.pos.z),
        false,
        this.killEffectStyle,
      );
      bot.kill(this.killEffectStyle);
      if (this.botMode === 'bomb' && this.bombCarrier === bot.state.id) this.dropBomb();
      this.streaks.delete(bot.state.id);
      this.recorder.logKill({
        killerId: 'you',
        victimId: bot.state.id,
        headshot: false,
        killerName: this.playerName,
        victimName: bot.state.name,
      });
      this.botDeathCounts.set(bot.state.id, (this.botDeathCounts.get(bot.state.id) ?? 0) + 1);
      this.playerFrags += 1;
      this.audio.killConfirm(false, 0.7);
      this.pushKillfeed({ killer: this.playerName, killerLocal: true, victim: bot.state.name, weapon: 'rail', special: null });
      const medals = this.medals.onKill(this.elapsed, {
        midAir: !this.player.onGround,
        headshot: false,
        firstBlood: this.claimFirstBlood(),
      });
      this.awardMedals(medals);
    }
    // Blast damage shows its counter even when it only chipped a bot.
    if (totalDamage > 0) this.showHitDamage(totalDamage, false, anyKill, hitTargetId, hitPos);
    if (!anyKill) {
      if (totalDamage > 0) this.emitHud();
      return;
    }
    this.hitMarker = {
      id: this.nextEventId++,
      kind: 'kill',
      remaining: HIT_MARKER_KILL_DURATION_SEC,
      total: HIT_MARKER_KILL_DURATION_SEC,
    };
    this.killConfirm = {
      id: this.nextEventId++,
      victimName: '',
      headshot: false,
      remaining: KILL_CONFIRM_DURATION_SEC,
      total: KILL_CONFIRM_DURATION_SEC,
    };
    this.fireKillFeedback(false);
    this.checkMatchEnd();
    this.emitHud();
  }

  private handleNetGrenade(g: {
    ox: number; oy: number; oz: number;
    vx: number; vy: number; vz: number;
    fuseMs: number;
    kind: 'frag' | 'flash' | 'smoke' | 'gl' | 'flare';
  }) {
    if (this.replay || this.disposed) return;
    const fuseS = Math.max(0.05, g.fuseMs / 1000);
    const path = grenadePath({ x: g.ox, y: g.oy, z: g.oz }, { x: g.vx, y: g.vy, z: g.vz }, fuseS, this.map.boxes);
    this.spawnGrenade(path, performance.now(), g.fuseMs, g.kind);
  }

  // ── RPG rocket ─────────────────────────────────────────────────────────
  // The rocket flies straight along the aim ray and explodes where it lands.
  // The client's ray decides the LOCAL blast (bots / training) and draws the
  // flight; remote players are resolved by the server from the same shot
  // message, so a blast point never comes from the client's opinion of them.
  private fireRocket() {
    if (!this.locked || this.spectator || this.killcam || this.matchOver || this.replay) return;
    if (this.cooldownLeft('rpg') > 0) return;
    if (!this.spendRound('rpg')) return;
    const stats = WEAPONS.rpg;
    this.tmpEuler.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
    this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
    const eye = new ENG.Vector3(
      this.player.pos.x,
      this.player.pos.y + EYE_HEIGHT,
      this.player.pos.z,
    );
    const muzzle = eye.addScaledVector(this.tmpForward, 0.4);
    const o: Vec3 = { x: muzzle.x, y: muzzle.y, z: muzzle.z };
    const d: Vec3 = { x: this.tmpForward.x, y: this.tmpForward.y, z: this.tmpForward.z };
    // Impact: the nearest wall, or a bot in the way (the rocket stops just
    // short of the body so the blast does its work).
    let dist = stats.range;
    for (const box of this.map.boxes) {
      const t = rayAabb(o, d, box);
      if (t !== null && t > 0 && t < dist) dist = t;
    }
    for (const b of this.bots?.bots ?? []) {
      if (!b.state.alive) continue;
      if (this.localTeam != null && b.getTeam() === this.localTeam) continue;
      const t = rayAabb(o, d, b.bounds());
      if (t !== null && t > 0 && t < dist) dist = Math.max(0.3, t - 0.3);
    }
    // Online the bodies on screen aren't bots: clamp on the remote players too,
    // so the rocket stops on the body it hit instead of flying to the wall behind
    // (the server resolves the same stop and owns the damage).
    if (this.net) {
      this.net.interpolate(0);
      const pred = this.predictRemoteHit(muzzle, this.tmpForward, dist);
      if (pred.hit) dist = Math.max(0.3, pred.t - 0.3);
    }
    const end: Vec3 = { x: o.x + d.x * dist, y: o.y + d.y * dist, z: o.z + d.z * dist };

    this.weapon.cooldown = stats.cooldown;
    this.weapon.cooldownTotal = stats.cooldown;
    this.setWeaponCooldown('rpg', this.weapon.cooldown, this.weapon.cooldownTotal);
    this.localRespawnInvuln = 0; // firing ends your spawn grace, like any shot
    this.playerShotsFired += 1;
    this.fireWasAirborne = !this.player.onGround;
    this.viewmodelMotion.onFire();
    this.viewKick = this.reducedEffects ? 0 : 0.03;
    this.addShake(SHAKE_FIRE * 1.3);
    this.audio.play('fire', 0.6);
    this.audio.chargeStart(this.weapon.cooldown);
    this.effects.spawnMuzzleFlash(this.scene, muzzle, 0xffc27a, this.tmpForward, true);
    this.recorder.logShot({ origin: o, end, killerId: 'you' });
    this.bots?.hearShot(o, end, 'player', this.localTeam);
    this.spawnRocket(o, end, (dist / ROCKET_SPEED) * 1000);
    this.net?.sendShot({ x: muzzle.x, y: muzzle.y, z: muzzle.z }, d, dist, 'rpg');
    this.emitHud();
  }

  // ── Lobbed guns (grenade launcher / flare gun) ───────────────────────────
  // Both fire a round that flies the shared frag arc (game/grenade.ts) and
  // bursts where the arc ends, so it clears cover and lands behind it. Only the
  // flight numbers differ (lobbedSpec in constants.ts): the launcher lobs a
  // heavy 40 mm round, the flare gun a smaller, faster one. The local blast
  // resolves against bots / training; online the server runs the same curve from
  // the validated shot and owns the damage, so the client never names the point.
  private fireLobbed(weapon: 'gl' | 'flare') {
    const spec = lobbedSpec(weapon);
    if (!spec) return;
    if (!this.locked || this.spectator || this.killcam || this.matchOver || this.replay) return;
    if (this.cooldownLeft(weapon) > 0) return;
    if (!this.spendRound(weapon)) return;
    const stats = WEAPONS[weapon];
    this.tmpEuler.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
    this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
    const muzzle = new ENG.Vector3(
      this.player.pos.x,
      this.player.pos.y + EYE_HEIGHT,
      this.player.pos.z,
    ).addScaledVector(this.tmpForward, 0.4);
    const o: Vec3 = { x: muzzle.x, y: muzzle.y, z: muzzle.z };
    const d: Vec3 = { x: this.tmpForward.x, y: this.tmpForward.y, z: this.tmpForward.z };
    const vel = grenadeVelocity(d, spec.speed);
    const path = grenadePath(o, vel, spec.fuseS, this.map.boxes);
    const end = path[path.length - 1];

    this.weapon.cooldown = stats.cooldown;
    this.weapon.cooldownTotal = stats.cooldown;
    this.setWeaponCooldown(weapon, this.weapon.cooldown, this.weapon.cooldownTotal);
    this.localRespawnInvuln = 0; // firing ends your spawn grace, like any shot
    this.playerShotsFired += 1;
    this.fireWasAirborne = !this.player.onGround;
    this.viewmodelMotion.onFire();
    this.viewKick = this.reducedEffects ? 0 : 0.045;
    this.addShake(SHAKE_FIRE * 1.1);
    this.audio.play('fire', 0.55);
    this.audio.chargeStart(this.weapon.cooldown);
    this.effects.spawnMuzzleFlash(this.scene, muzzle, weapon === 'flare' ? 0xff8a3c : 0xffd27a, this.tmpForward, true);
    this.recorder.logShot({ origin: o, end, killerId: 'you' });
    this.bots?.hearShot(o, end, 'player', this.localTeam);
    this.spawnGrenade(path, performance.now(), spec.fuseS * 1000, weapon);
    this.net?.sendShot({ x: o.x, y: o.y, z: o.z }, d, stats.range, weapon);
    this.emitHud();
  }

  private spawnRocket(from: Vec3, to: Vec3, travelMs: number) {
    if (!this.rocketGeo) {
      this.rocketGeo = new ENG.SphereGeometry(0.09, 8, 6);
      this.rocketMat = new ENG.MeshBasicMaterial({ color: 0xffc27a, toneMapped: false });
    }
    const mesh = new ENG.Mesh(this.rocketGeo, this.rocketMat as ENG.Material);
    mesh.position.set(from.x, from.y, from.z);
    this.scene.add(mesh);
    this.rockets.push({ mesh, from, to, startMs: performance.now(), travelMs: Math.max(40, travelMs) });
  }

  private updateRockets(nowMs: number) {
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      const t = Math.min(1, (nowMs - r.startMs) / r.travelMs);
      r.mesh.position.set(
        r.from.x + (r.to.x - r.from.x) * t,
        r.from.y + (r.to.y - r.from.y) * t,
        r.from.z + (r.to.z - r.from.z) * t,
      );
      if (t < 1) continue;
      this.scene.remove(r.mesh);
      this.rockets.splice(i, 1);
      this.explodeRocket(r.to);
    }
  }

  private explodeRocket(pos: Vec3) {
    const at = new ENG.Vector3(pos.x, pos.y, pos.z);
    this.spawnKillEffect(at, false, this.killEffectStyle);
    this.audio.play('kill', 0.5);
    this.addShake(SHAKE_KILL * 0.8);
    this.blastBots(pos, ROCKET_RADIUS, ROCKET_MAX_DAMAGE, ROCKET_MIN_DAMAGE);
  }

  private handleNetRocket(r: {
    ox: number; oy: number; oz: number;
    ex: number; ey: number; ez: number;
    ms: number;
  }) {
    if (this.replay || this.disposed) return;
    this.spawnRocket(
      { x: r.ox, y: r.oy, z: r.oz },
      { x: r.ex, y: r.ey, z: r.ez },
      r.ms,
    );
  }

  // ── Item viewmodel (blade / frag in hand) ──────────────────────────────
  // The gun viewmodel hides on slots 3-4; these props take its place and get
  // the swing / throw pose. Cosmetic only — aim is always the player's yaw and
  // pitch, never this group.
  private updateItemViewmodel(dt: number) {
    const iv = this.itemViewmodel;
    if (!iv) return;
    const inFirstPerson =
      !this.freecam && !this.hideViewmodel && !this.killcam && !this.taunt &&
      (this.locked || !!this.replay || (this.spectator && !!this.spectatedId));
    const melee = this.activeSlot === 'melee';
    const utility = this.activeSlot === 'utility';
    const shieldOut = melee && this.localLoadout.melee === 'shield';
    iv.group.visible = inFirstPerson && (melee || utility);
    iv.blade.visible = melee && !shieldOut;
    // Slot 4 shows the item it will use: the frag shell for the throwables and
    // its own case for the med kit, which is used in place.
    const kitOut = utility && this.localLoadout.utility === 'medkit';
    iv.frag.visible = utility && !kitOut;
    iv.medkit.visible = kitOut;
    this.syncShieldProp(shieldOut, iv.group, dt);
    if (!iv.group.visible) return;
    iv.group.position.set(this.viewmodelOffset.x, this.viewmodelOffset.y, this.viewmodelOffset.z);
    this.meleeSwing *= Math.exp(-9 * dt);
    this.throwPose *= Math.exp(-7 * dt);
    const arc = Math.sin((1 - this.meleeSwing) * Math.PI) * this.meleeSwing;
    // Guarding raises the weapon across the view; the shield already fills it.
    const lift = this.guardOn ? 0.55 : 0;
    iv.blade.rotation.set(0.06 - arc * 1.2 + lift, -0.22 + arc * 0.9, -0.1 - arc * 0.5);
    iv.blade.position.set(0.22 - lift * 0.2, -0.17 + lift * 0.08, -0.48 + lift * 0.06);
    iv.frag.position.set(0.17, -0.17 + this.throwPose * 0.03, -0.45 - this.throwPose * 0.24);
    iv.frag.rotation.set(-0.2 - this.throwPose * 0.9, 0.5, 0.1);
    // The med kit lifts toward the view when used, instead of flying out.
    iv.medkit.position.set(0.17 - this.throwPose * 0.05, -0.17 + this.throwPose * 0.07, -0.45 + this.throwPose * 0.05);
    iv.medkit.rotation.set(-0.06 - this.throwPose * 0.25, -0.32 + this.throwPose * 0.18, 0.05 + this.throwPose * 0.12);
  }

  // The riot shield's first-person plate (built once, shared for the match).
  // A curved three-panel face with a viewport, a lit rim and bolts, so it reads
  // as equipment rather than a grey slab. Shown only with slot 3 + the shield
  // out; the raise eases so the plate slides into the view instead of popping.
  private syncShieldProp(shieldOut: boolean, parent: ENG.Object3D, dt: number) {
    const ease = (cur: number, target: number) => cur + (target - cur) * (1 - Math.exp(-14 * dt));
    this.shieldRaise = ease(this.shieldRaise, shieldOut ? 1 : 0);
    this.shieldGuard = ease(this.shieldGuard, this.guardOn ? 1 : 0);
    if (!shieldOut && this.shieldRaise < 0.01) {
      if (this.shieldProp) this.shieldProp.visible = false;
      return;
    }
    if (!this.shieldProp) {
      this.shieldProp = this.buildShieldProp();
      parent.add(this.shieldProp);
    }
    const s = this.shieldProp;
    s.visible = true;
    const slide = this.shieldRaise;
    const raise = this.shieldGuard;
    // Slide up from below the view, then lift across the body while guarding.
    s.position.set(
      0.24 - raise * 0.12,
      -0.24 - (1 - slide) * 0.5 + raise * 0.07,
      -0.46 + raise * 0.03,
    );
    s.rotation.set(-0.06 + raise * 0.02, -0.42 + raise * 0.12, 0.05);
    s.scale.setScalar(0.9);
  }

  private buildShieldProp(): ENG.Group {
    const group = new ENG.Group();
    const shell = new ENG.MeshStandardMaterial({
      color: 0x33404d,
      roughness: 0.48,
      metalness: 0.55,
      emissive: 0x0b1620,
      emissiveIntensity: 0.7,
    });
    const trim = new ENG.MeshStandardMaterial({ color: 0x171d24, roughness: 0.75, metalness: 0.4 });
    const glass = new ENG.MeshStandardMaterial({
      color: 0x9fd8ff,
      roughness: 0.08,
      metalness: 0.1,
      transparent: true,
      opacity: 0.3,
      emissive: 0x1d4a63,
      emissiveIntensity: 0.8,
      depthWrite: false,
    });
    const lit = new ENG.MeshBasicMaterial({ color: 0x9ff4ff, toneMapped: false });

    // Curved face: a flat centre panel with two side panels angled back.
    const centre = new ENG.Mesh(new ENG.BoxGeometry(0.26, 0.8, 0.045), shell);
    group.add(centre);
    for (const side of [-1, 1]) {
      const panel = new ENG.Mesh(new ENG.BoxGeometry(0.19, 0.78, 0.04), shell);
      panel.position.set(side * 0.215, 0, 0.035);
      panel.rotation.y = side * 0.38;
      group.add(panel);
    }
    // Dark rim rails top and bottom, and a lit strip just under the top one.
    for (const y of [0.41, -0.41]) {
      const rail = new ENG.Mesh(new ENG.BoxGeometry(0.62, 0.035, 0.06), trim);
      rail.position.set(0, y, 0.01);
      group.add(rail);
    }
    const strip = new ENG.Mesh(new ENG.BoxGeometry(0.44, 0.018, 0.012), lit);
    strip.position.set(0, 0.36, -0.028);
    group.add(strip);
    // Viewport slit at eye height, so the guard never reads as a blindfold.
    const window = new ENG.Mesh(new ENG.BoxGeometry(0.21, 0.11, 0.02), glass);
    window.position.set(0, 0.19, -0.03);
    group.add(window);
    // Bash plate and four bolts down the centre.
    const plate = new ENG.Mesh(new ENG.BoxGeometry(0.13, 0.17, 0.012), trim);
    plate.position.set(0, -0.1, -0.03);
    group.add(plate);
    for (const bx of [-0.075, 0.075]) {
      for (const by of [-0.02, 0.28]) {
        const bolt = new ENG.Mesh(new ENG.CylinderGeometry(0.011, 0.011, 0.012, 6), lit);
        bolt.rotation.x = Math.PI / 2;
        bolt.position.set(bx, by, -0.026);
        group.add(bolt);
      }
    }
    // A lit edge line down each side panel, the strong silhouette read.
    for (const side of [-1, 1]) {
      const edge = new ENG.Mesh(new ENG.BoxGeometry(0.012, 0.7, 0.01), lit);
      edge.position.set(side * 0.3, 0, 0.085);
      edge.rotation.y = side * 0.38;
      group.add(edge);
    }
    return group;
  }

  private handleFire() {
    // A raised guard owns the hands: no swing, no shot while it is up.
    if (this.guardOn) return;
    // Slot 4 is the utility: the trigger throws it (or uses the med kit).
    if (this.activeSlot === 'utility') {
      this.useUtility();
      return;
    }
    const fireWeapon = this.effectiveWeapon();
    // Point the shared Railgun clock at THIS weapon before firing. Each slot
    // keeps its own cooldown, so the sidearm is never gated by the primary's
    // recharge (or the blade by either gun's).
    this.weapon.cooldown = this.cooldownLeft(fireWeapon);
    this.weapon.cooldownTotal = this.cooldownTotalFor(fireWeapon);
    // The RPG launches a rocket instead of drawing a hitscan ray.
    if (fireWeapon === 'rpg') {
      this.fireRocket();
      return;
    }
    // The launcher and the flare gun lob their round on the shared frag arc.
    if (isLobbedGun(fireWeapon)) {
      this.fireLobbed(fireWeapon);
      return;
    }
    const isMelee = isMeleeWeapon(fireWeapon);
    // Every gun shot spends a round; an empty mag starts the reload instead of
    // firing. Melee has no magazine. The cooldown check comes first so a click
    // the recharge blocks never costs ammo.
    if (!isMeleeWeapon(fireWeapon)) {
      if (this.weapon.cooldown > 0) return;
      if (!this.spendRound(fireWeapon)) return;
    }
    this.tmpEuler.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
    this.tmpForward.set(0, 0, -1).applyEuler(this.tmpEuler);
    this.tmpRight.set(1, 0, 0).applyEuler(this.tmpEuler);
    this.tmpUp.set(0, 1, 0).applyEuler(this.tmpEuler);
    const eye = new ENG.Vector3(
      this.player.pos.x,
      this.player.pos.y + EYE_HEIGHT,
      this.player.pos.z,
    );
    const muzzle = eye.addScaledVector(this.tmpForward, 0.3);
    // The VISIBLE beam leaves the gun muzzle (lower-right of the eye, tracking
    // the viewmodel offset) instead of the crosshair, so it never blocks POV.
    // Hits + the server shot still use `muzzle` (eye) so aim stays exact.
    this.tmpBeamOrigin
      .set(this.player.pos.x, this.player.pos.y + EYE_HEIGHT, this.player.pos.z)
      .addScaledVector(this.tmpRight, 0.16 + this.viewmodelOffset.x)
      .addScaledVector(this.tmpUp, -0.16 + this.viewmodelOffset.y)
      .addScaledVector(this.tmpForward, 0.5);

    // Bots are resolved locally; remote players are resolved by the SERVER
    // (lag-compensated). So the local raycast only carries bots — the wall
    // distance (result.end) becomes the shot's range cap sent to the server.
    const targets: RailTarget[] = [];
    const bots = this.bots?.bots ?? [];
    for (const b of bots) {
      if (!b.state.alive) continue;
      // TDM: can't hit teammates (friendly fire off) — leave them off the raycast.
      if (this.localTeam != null && b.getTeam() === this.localTeam) continue;
      targets.push({
        kind: 'bot',
        id: b.state.id,
        name: b.state.name,
        bounds: b.bounds(),
        headshotY: b.state.pos.y + BOT_HEIGHT * BOT_HEADSHOT_THRESHOLD,
        centerY: b.centerY(),
      });
    }
    // Training-range targets are raycast just like bots (collateral allowed).
    if (this.trainingRange) targets.push(...this.trainingRange.targets());
    // Story targets: relay spines and the boss's exposed cores.
    if (this.storyRun) targets.push(...this.storyRun.targets());

    const fireStats = WEAPONS[fireWeapon];
    // The shotgun is a real spread: every pellet gets its own cast + beam. The
    // centre pellet is the aim ray, so its wall distance caps the server shot.
    const shotDirs =
      fireWeapon === 'shotgun'
        ? shotgunDirections(this.tmpForward).map((d) => new ENG.Vector3(d.x, d.y, d.z))
        : [this.tmpForward];
    // Flick runs a fast rail; everything else (matches included) the real one.
    // Only between shots: a click the cooldown blocks must not rescale it.
    const fastRail = this.trainingRange?.shotCooldown() ?? null;
    if (this.weapon.cooldown <= 0)
      this.weapon.cooldownTotal = (fireWeapon === 'rail' ? fastRail : null) ?? fireStats.cooldown;
    const result = this.weapon.fire(
      muzzle,
      this.tmpForward,
      this.scene,
      this.map.boxes,
      targets,
      this.tmpBeamOrigin,
      this.map,
      shotDirs,
      fireStats.range,
      !isMelee, // the blade never draws a rail trail
    );
    // Cooldown blocked the shot → no SFX, no side effects.
    if (!result) return;
    // Railgun.fire() stamped the shared clock; store it on THIS weapon's clock.
    this.setWeaponCooldown(fireWeapon, this.weapon.cooldown, this.weapon.cooldownTotal);

    // Firing ends your spawn grace (offline vs bots; the server does the same for
    // online play) — no shooting from behind protection.
    if (this.localRespawnInvuln > 0) this.localRespawnInvuln = 0;

    // Real shot: play fire SFX exactly once. The weapon already set cooldown.
    this.fireWasAirborne = !this.player.onGround;
    this.playerShotsFired += 1;
    if (!isMelee) {
      // Record the visible beam so the Play-of-the-Match replay can re-draw it.
      this.recorder.logShot({
        origin: { x: this.tmpBeamOrigin.x, y: this.tmpBeamOrigin.y, z: this.tmpBeamOrigin.z },
        end: { x: result.end.x, y: result.end.y, z: result.end.z },
        killerId: 'you',
      });
    }
    this.lastShotMs = performance.now();
    // Offline bots hear the shot (and flinch from one that passes close).
    this.bots?.hearShot(
      { x: this.tmpBeamOrigin.x, y: this.tmpBeamOrigin.y, z: this.tmpBeamOrigin.z },
      { x: result.end.x, y: result.end.y, z: result.end.z },
      'player',
      this.localTeam,
    );
    if (isMelee) {
      // A swing: the blade arcs across the view and the hit confirms land on
      // the same code path as a shot (bots now, the server for remotes).
      this.meleeSwing = 1;
      this.audio.play('fire', 0.3);
      this.addShake(SHAKE_FIRE * 0.35);
      this.viewKick = this.reducedEffects ? 0 : 0.012;
    } else {
      this.audio.play('fire', 0.55);
      this.audio.chargeStart(this.weapon.cooldown); // coils recharge hum
      this.addShake(SHAKE_FIRE);
      // Weapon feedback: two-stage gun kick + muzzle bloom (viewmodelMotion), punch
      // the view up, flash the muzzle, and spike the gun's energy glow (all decay
      // back over the next few frames).
      this.viewmodelMotion.onFire();
      this.viewKick = this.reducedEffects ? 0 : 0.03; // camera pitch-punch — gated for reduced motion
      if (this.viewmodelGlow) this.viewmodelGlow.emissiveIntensity = 4.5;
      this.effects.spawnMuzzleFlash(this.scene, this.tmpBeamOrigin, this.weapon.beamColors.core, this.tmpForward, true);
    }

    // Training range: count the shot, pop any targets the rail passed through,
    // and break the streak on a clean miss. A kill gets a frag's feedback —
    // hitmarker, confirm sounds, kill flash + shake. Live stats refresh to the HUD.
    if (this.trainingRange) {
      this.trainingRange.registerShot();
      // A spread can put several pellets into one target; each target takes one
      // combined hit, not one hit per pellet.
      const targetHits = new Map<string, boolean>();
      for (const hit of result.hits) {
        if (hit.target.kind !== 'target') continue;
        targetHits.set(hit.target.id, (targetHits.get(hit.target.id) ?? false) || hit.headshot);
      }
      let hitTarget = false;
      let headshot = false;
      for (const [id, targetHeadshot] of targetHits) {
        const kill = this.trainingRange.onHit(id, targetHeadshot, this.killEffectStyle);
        if (kill) {
          if (!hitTarget) headshot = kill.headshot;
          hitTarget = true;
          this.spawnKillEffect(kill.pos, kill.headshot, this.killEffectStyle);
        }
      }
      if (hitTarget) {
        this.audio.killConfirm(headshot, 0.6);
        this.audio.hitConfirm(headshot, 0.5);
        this.hitMarker = {
          id: this.nextEventId++,
          kind: headshot ? 'headshot' : 'kill',
          remaining: HIT_MARKER_KILL_DURATION_SEC,
          total: HIT_MARKER_KILL_DURATION_SEC,
        };
        this.fireKillFeedback(headshot);
      } else this.trainingRange.registerMiss();
      this.emitHud();
    }

    // Story mode: relays and boss cores resolve exactly like training targets
    // (a rail through two counts both), with the same kill feedback.
    if (this.storyRun) {
      let storyHit = false;
      for (const hit of result.hits) {
        if (hit.target.kind !== 'target') continue;
        const killed = this.storyRun.onHit(hit.target.id, hit.headshot);
        if (!killed) continue;
        storyHit = true;
        this.spawnKillEffect(killed.pos, killed.headshot, this.killEffectStyle);
      }
      if (storyHit) {
        this.audio.killConfirm(false, 0.6);
        this.audio.hitConfirm(false, 0.5);
        this.hitMarker = {
          id: this.nextEventId++,
          kind: 'kill',
          remaining: HIT_MARKER_KILL_DURATION_SEC,
          total: HIT_MARKER_KILL_DURATION_SEC,
        };
        this.fireKillFeedback(false);
        this.emitHud();
      }
    }

    // Hand the shot to the server for authoritative, lag-compensated hit
    // detection against remote players. maxDist = distance to the nearest wall.
    if (this.net) {
      const maxDist = muzzle.distanceTo(result.end);
      // Refresh remote positions to THIS instant before predicting + sending, so
      // the prediction raycast and the shot's renderTime agree with what the
      // server rewinds to. Without this the prediction used last frame's render
      // (~16ms stale), which flips edge hits on fast movers → ghost markers.
      this.net.interpolate(0);
      this.net.sendShot(
        { x: muzzle.x, y: muzzle.y, z: muzzle.z },
        { x: this.tmpForward.x, y: this.tmpForward.y, z: this.tmpForward.z },
        maxDist,
        fireWeapon,
      );
      // Predicted hit feedback. We render remotes at the same delayed positions
      // the server rewinds to, so a local raycast against them (with the server's
      // hitbox dims + the same invuln/team/wall rules) matches the authoritative
      // result almost always — so show the hitmarker + confirm tick NOW instead
      // of a full round-trip later. Purely cosmetic: the kill, killfeed, medals,
      // and score still come from the server's `kill` broadcast (handleNetKill),
      // which de-dupes the sound against this prediction.
      // Only predict when the buffer is healthy (we're interpolating, so the
      // rendered remotes match what the server will rewind to). If we're
      // extrapolating (underrun), the remotes are ahead of the server's truth,
      // so a local "hit" would likely ghost — wait for the server's kill.
      let predHit = false;
      let predHeadshot = false;
      if (!this.net.extrapolating) {
        for (const d of shotDirs) {
          const pred = this.predictRemoteHit(muzzle, d, maxDist);
          if (pred.hit) {
            predHit = true;
            predHeadshot = predHeadshot || pred.headshot;
          }
        }
      }
      if (predHit) {
        this.predictedHitMs = performance.now();
        this.hitMarker = {
          id: this.nextEventId++,
          kind: predHeadshot ? 'headshot' : 'kill',
          remaining: HIT_MARKER_KILL_DURATION_SEC,
          total: HIT_MARKER_KILL_DURATION_SEC,
        };
        this.audio.hitConfirm(predHeadshot, 0.5);
        this.emitHud();
      }
    }

    if (result.hits.length === 0) return; // missed every bot

    // Local bot damage resolves immediately. (Remote-player damage is decided by
    // the server via the shot above and arrives through damage/hit/kill.)
    // A shotgun pellet spread can hit one bot several times: sum the damage per
    // target so a blast produces one hit flash and at most one kill.
    const localHits = new Map<
      string,
      { bot: (typeof bots)[number]; damage: number; headshot: boolean; point: ENG.Vector3 }
    >();
    for (const hit of result.hits) {
      if (hit.target.kind !== 'bot') continue;
      const bot = bots.find((b) => b.state.id === hit.target.id);
      if (!bot) continue;
      if (bot.isInvulnerable()) continue; // spawn-protected: no damage, no hit marker
      const dmg = hit.headshot ? fireStats.headshotDamage : fireStats.damage;
      const prior = localHits.get(hit.target.id);
      if (prior) {
        prior.damage += dmg;
        prior.headshot = prior.headshot || hit.headshot;
      } else {
        localHits.set(hit.target.id, {
          bot,
          damage: dmg,
          headshot: hit.headshot,
          point: hit.point,
        });
      }
    }
    if (localHits.size === 0) return;

    let firstKillHeadshot = false;
    let firstKillName = '';
    let anyHitHeadshot = false;
    let anyKill = false;
    let totalDamage = 0;
    let hitCount = 0;
    let hitTargetId: string | null = null;
    let hitPos: { x: number; y: number; z: number } | null = null;

    for (const hit of localHits.values()) {
      const bot = hit.bot;
      anyHitHeadshot = anyHitHeadshot || hit.headshot;
      this.effects.spawnHitFlash(this.scene, hit.point, 0xffd1d8);
      const hpBefore = this.botHp.get(bot.state.id) ?? PLAYER_MAX_HP;
      const hpLeft = Math.max(0, hpBefore - hit.damage);
      this.botHp.set(bot.state.id, hpLeft);
      const dealt = hpBefore - hpLeft;
      if (dealt > 0) {
        totalDamage += dealt;
        hitCount += 1;
        if (hitCount === 1) {
          hitTargetId = bot.state.id;
          hitPos = { x: hit.point.x, y: hit.point.y, z: hit.point.z };
        } else {
          hitTargetId = null; // several victims: keep the summed popup unstacked
        }
      }
      if (hpLeft > 0) {
        // Chip damage: hit flash + marker, no frag.
        this.audio.hitConfirm(hit.headshot, 0.45);
        continue;
      }
      anyKill = true;
      if (!firstKillName) {
        firstKillName = bot.state.name;
        firstKillHeadshot = hit.headshot;
      }
      const midAir = this.fireWasAirborne;
      const special = hit.headshot ? 'headshot' : midAir ? 'mid-air' : null;
      this.spawnKillEffect(
        new ENG.Vector3(bot.state.pos.x, bot.centerY(), bot.state.pos.z),
        hit.headshot,
        this.killEffectStyle,
      );
      bot.kill(this.killEffectStyle);
      if (this.botMode === 'bomb' && this.bombCarrier === bot.state.id) this.dropBomb();
      this.streaks.delete(bot.state.id);
      this.recorder.logKill({
        killerId: 'you',
        victimId: bot.state.id,
        headshot: hit.headshot,
        killerName: this.playerName,
        victimName: bot.state.name,
      });
      this.botDeathCounts.set(
        bot.state.id,
        (this.botDeathCounts.get(bot.state.id) ?? 0) + 1,
      );
      this.playerFrags += 1;
      if (hit.headshot) this.playerHeadshots += 1;
      this.audio.killConfirm(hit.headshot, 0.7);
      this.audio.hitConfirm(hit.headshot, 0.5);
      this.pushKillfeed({
        killer: this.playerName,
        killerLocal: true,
        victim: bot.state.name,
        weapon: 'rail',
        special,
      });
      const medals = this.medals.onKill(this.elapsed, {
        midAir,
        headshot: hit.headshot,
        firstBlood: this.claimFirstBlood(),
      });
      this.awardMedals(medals);
    }

    this.playerShotsHit += 1;
    this.showHitDamage(totalDamage, anyHitHeadshot, anyKill, hitTargetId, hitPos);
    this.hitMarker = {
      id: this.nextEventId++,
      kind: anyHitHeadshot ? 'headshot' : anyKill ? 'kill' : 'hit',
      remaining: HIT_MARKER_KILL_DURATION_SEC,
      total: HIT_MARKER_KILL_DURATION_SEC,
    };
    if (!anyKill) {
      this.emitHud();
      return;
    }
    // Prominent kill confirmation on EVERY frag (offline path — the online
    // path sets this in handleNetKill).
    this.killConfirm = {
      id: this.nextEventId++,
      victimName: firstKillName,
      headshot: firstKillHeadshot,
      remaining: KILL_CONFIRM_DURATION_SEC,
      total: KILL_CONFIRM_DURATION_SEC,
    };
    this.fireKillFeedback(firstKillHeadshot);
    this.checkMatchEnd();
  }

  // ── Bot combat: resolve a bot's fired shot against the world ──────────────
  private handleBotShot(intent: BotFireIntent) {
    // Every intent is one shot fired — count it for the bot's accuracy.
    this.botShotsFired.set(intent.botId, (this.botShotsFired.get(intent.botId) ?? 0) + 1);
    const origin = new ENG.Vector3(intent.origin.x, intent.origin.y, intent.origin.z);
    const dir = new ENG.Vector3(intent.dir.x, intent.dir.y, intent.dir.z).normalize();
    const o = intent.origin;
    const d = { x: dir.x, y: dir.y, z: dir.z };

    // Nearest wall caps the beam + the shot.
    let wallT = RAIL_RANGE;
    for (const b of this.map.boxes) {
      const t = rayAabb(o, d, b);
      if (t !== null && t > 0 && t < wallT) wallT = t;
    }

    // Nearest victim (player + other bots) closer than the wall.
    let victimKind: 'player' | 'bot' | null = null;
    let victimId = '';
    let victimName = '';
    let victimPos: { x: number; y: number; z: number } | null = null;
    let bestT = wallT;
    // TDM: a bot never hits its own team — skip the player (if same team) and any
    // same-team bot when resolving the shot (friendly fire is off).
    const playerIsTeammate = intent.team != null && this.localTeam === intent.team;
    if (this.killcam === null && this.localRespawnInvuln <= 0 && !playerIsTeammate) {
      const t = rayAabb(o, d, this.playerBounds());
      if (t !== null && t > 0 && t < bestT) {
        bestT = t;
        victimKind = 'player';
        victimId = 'player';
        victimName = this.playerName;
        victimPos = { ...this.player.pos };
      }
    }
    if (this.bots) {
      for (const b of this.bots.bots) {
        if (!b.state.alive || b.state.id === intent.botId) continue;
        if (b.isInvulnerable()) continue; // spawn-protected
        if (intent.team != null && b.getTeam() === intent.team) continue; // teammate — friendly fire off
        const t = rayAabb(o, d, b.bounds());
        if (t !== null && t > 0 && t < bestT) {
          bestT = t;
          victimKind = 'bot';
          victimId = b.state.id;
          victimName = b.state.name;
          victimPos = { ...b.state.pos };
        }
      }
    }

    // Visible beam to the impact point (enemy fire reveals positions).
    const end = origin.clone().addScaledVector(dir, victimPos ? bestT : wallT);
    // The VISIBLE beam + discharge leave the bot's gun muzzle (the hit ray
    // above stays on the eye line), so the flash sits on the claw it came from.
    const shooter = this.bots?.bots.find((b) => b.state.id === intent.botId);
    const visible = shooter?.gunMuzzle(this.tmpBotMuzzle) ?? origin;
    this.weapon.spawnBeam(visible, end, this.scene, undefined, undefined, this.map);
    // A bot holding a gun flashes its own muzzle claw; the world flash is only
    // the fallback (a gunless capsule).
    if (!shooter?.gunMuzzle(this.tmpBotMuzzle)) this.effects.spawnMuzzleFlash(this.scene, visible, undefined, dir);
    shooter?.notifyFire(RAIL_HELIX_COLOR);
    this.recorder.logShot({
      origin: { x: visible.x, y: visible.y, z: visible.z }, // the beam as drawn (gun muzzle)
      end: { x: end.x, y: end.y, z: end.z },
      killerId: intent.botId,
    });
    // Spatialized so you can hear which direction a bot is firing from.
    this.audio.playAt('fire', origin.x, origin.y, origin.z, 0.4);
    // …and the other bots hear it too.
    this.bots?.hearShot(intent.origin, { x: end.x, y: end.y, z: end.z }, intent.botId, intent.team);
    // A flashed bot fires wild — its shot passes the player by. A live smoke
    // cloud on the line also hides the player from it. (Both read as a miss.)
    if (victimKind === 'player') {
      const blindLeft = (this.botBlind.get(intent.botId) ?? 0) - performance.now();
      if (blindLeft > 0 || this.smokeBlocks(o, { x: this.player.pos.x, y: this.player.pos.y + EYE_HEIGHT * 0.75, z: this.player.pos.z })) {
        victimKind = null;
        victimPos = null;
      }
    }
    if (!victimKind || !victimPos) return;
    // A bot scoring the match's first kill consumes First Blood, so the local
    // player can't later claim it for what is really the second kill.
    this.claimFirstBlood();

    // Landed on someone (lined = every hit is a kill) → count for accuracy.
    this.botShotsHit.set(intent.botId, (this.botShotsHit.get(intent.botId) ?? 0) + 1);
    this.effects.spawnHitFlash(this.scene, end, 0xffd1d8);
    // A raised katana parry or riot shield stops the shot before the damage.
    if (victimKind === 'player' && this.guardBlocks(o)) return;
    // Hit for damage, not instant death. A rail body shot leaves 20 HP.
    const botDmg = WEAPONS.rail.damage;
    if (victimKind === 'player') {
      this.localHp = Math.max(0, this.localHp - botDmg);
      if (!this.reducedEffects) this.damageFlash = 1;
      this.audio.hitConfirm(false, 0.35);
      this.emitHud();
      if (this.localHp > 0) return; // survived — no frag, no killfeed
    } else {
      const left = Math.max(0, (this.botHp.get(victimId) ?? PLAYER_MAX_HP) - botDmg);
      this.botHp.set(victimId, left);
      if (left > 0) return;
    }
    this.recorder.logKill({
      killerId: intent.botId,
      victimId: victimKind === 'player' ? 'you' : victimId,
      headshot: false,
      killerName: intent.botName,
      victimName,
    });
    if (victimKind === 'player') {
      this.handleLocalDeath(intent.botName, intent.botId);
    } else {
      const victim = this.bots?.bots.find((b) => b.state.id === victimId);
      if (victim) {
        const finisher = this.botFinisher(intent.botId);
        this.spawnKillEffect(
          new ENG.Vector3(victim.state.pos.x, victim.centerY(), victim.state.pos.z),
          false,
          finisher,
        );
        victim.kill(finisher);
        if (this.botMode === 'bomb' && this.bombCarrier === victimId) this.dropBomb();
        this.botDeathCounts.set(victimId, (this.botDeathCounts.get(victimId) ?? 0) + 1);
        this.audio.gibAt(victim.state.pos.x, victim.centerY(), victim.state.pos.z, 0.6);
      }
      this.pushKillfeed({
        killer: intent.botName,
        killerLocal: false,
        victim: victimName,
        weapon: 'rail',
        special: null,
      });
    }
    this.botFrags.set(intent.botId, (this.botFrags.get(intent.botId) ?? 0) + 1);
    this.streaks.set(intent.botId, (this.streaks.get(intent.botId) ?? 0) + 1);
    this.streaks.delete(victimId);
    // Now and then a bot celebrates a frag with its emote (solo variety).
    // Purely visual (the bot keeps moving and shooting) and the roll is always taken,
    // so the sim — and the weekly challenge — never depends on reducedEffects.
    if (Math.random() < 0.07 && shooter?.taunt()) {
      this.recorder.logTaunt(intent.botId, shooter.loadout.emote);
    }
    this.checkMatchEnd();
  }

  private playerBounds(): AABB {
    const p = this.player.pos;
    return {
      min: { x: p.x - PLAYER_RADIUS, y: p.y, z: p.z - PLAYER_RADIUS },
      max: { x: p.x + PLAYER_RADIUS, y: p.y + PLAYER_HEIGHT, z: p.z + PLAYER_RADIUS },
    };
  }

  // Local (single-player vs bots) death + respawn. Mirrors the multiplayer
  // victim branch of handleNetKill but for a bot killer.
  private handleLocalDeath(killerName: string, killerId: string) {
    if (this.killcam) return;
    const deathPos = { ...this.player.pos };
    // Bomb Defusal: no respawn inside a round. Stay down at the death spot (a
    // free-look death cam after the killcam) until the next round revives you.
    if (this.botMode === 'bomb' && !this.net) {
      this.playerDeaths += 1;
      this.medals.onDeath();
      this.viewmodelMotion.cancelInspect(true);
      this.localHp = 0;
      this.bombLocalDead = true;
      this.bombPlantProgress = 0;
      this.bombDefuseProgress = 0;
      if (this.bombCarrier === 'player') this.dropBomb();
      this.localRespawnInvuln = 0;
      this.audio.death(0.6);
      this.addShake(SHAKE_DEATH);
      if (!this.reducedEffects) this.damageFlash = 1;
      this.killcam = {
        killerId,
        killerName,
        deathPos,
        remaining: KILLCAM_DURATION_SEC,
        total: KILLCAM_DURATION_SEC,
        killerKit: this.killerKitOf(killerId),
      };
      this.pushKillfeed({
        killer: killerName,
        killerLocal: false,
        victim: this.playerName,
        weapon: 'rail',
        special: null,
      });
      this.emitHud();
      return;
    }
    // Respawn away from where we died AND from every live bot (not just one).
    const avoid = [this.player.pos];
    if (this.bots) for (const b of this.bots.bots) if (b.state.alive) avoid.push(b.state.pos);
    const spot = pickSpawnPoint(this.map, avoid, PLAYER_RADIUS);
    this.player.pos = { x: spot.x, y: spot.y, z: spot.z };
    this.player.vel = { x: 0, y: 0, z: 0 };
    this.player.onGround = false;
    this.resetWeaponCooldowns();
    this.weaponWasReady = true;
    this.resetMags(); // a fresh spawn comes with loaded magazines
    this.audio.death(0.6); // (also cuts the recharge hum)
    this.addShake(SHAKE_DEATH);
    if (!this.reducedEffects) this.damageFlash = 1;
    this.medals.onDeath();
    this.viewmodelMotion.cancelInspect(true);
    this.playerDeaths += 1;
    this.localHp = PLAYER_MAX_HP; // respawn (the killcam hides the refresh)
    this.resetLifeKit();
    // Invuln spans the killcam plus a short grace once you respawn.
    this.localRespawnInvuln = KILLCAM_DURATION_SEC + LOCAL_RESPAWN_INVULN_SEC;
    this.killcam = {
      killerId,
      killerName,
      deathPos,
      remaining: KILLCAM_DURATION_SEC,
      total: KILLCAM_DURATION_SEC,
      killerKit: this.killerKitOf(killerId),
    };
    this.pushKillfeed({
      killer: killerName,
      killerLocal: false,
      victim: this.playerName,
      weapon: 'rail',
      special: null,
    });
  }

  // Offline TDM team frag totals [team0, team1] = each team's members' frags.
  private teamFragTotals(): [number, number] {
    const totals: [number, number] = [0, 0];
    if (this.localTeam === 0) totals[0] += this.playerFrags;
    else if (this.localTeam === 1) totals[1] += this.playerFrags;
    if (this.bots) {
      for (const b of this.bots.bots) {
        const t = b.getTeam();
        if (t === 0 || t === 1) totals[t] += this.botFrags.get(b.state.id) ?? 0;
      }
    }
    return totals;
  }

  private checkMatchEnd() {
    // Multiplayer match-end is server-authoritative (it triggers the map vote),
    // training is endless — only local/bot matches end client-side. Bomb rounds
    // own their own win condition (see updateBomb/endBombRound).
    if (this.matchOver || this.training || this.net || this.storyRun) return;
    if (this.botMode === 'bomb') return;
    // TDM: first TEAM to the team frag limit wins.
    if (this.botMode === 'tdm' && this.localTeam != null) {
      const [t0, t1] = this.teamFragTotals();
      if (Math.max(t0, t1) >= TDM_FRAG_LIMIT) {
        const mine = this.localTeam === 0 ? t0 : t1;
        const other = this.localTeam === 0 ? t1 : t0;
        this.endMatch(mine >= other);
      }
      return;
    }
    // FFA / Duel: first PLAYER to the frag limit wins (duel is a 1v1 race; the
    // weekly challenge is an FFA race to its own dedicated cap).
    const limit = this.botMode === 'duel'
      ? DUEL_FRAG_LIMIT
      : this.challenge
        ? WEEKLY_CHALLENGE_FRAG_LIMIT
        : MATCH_FRAG_LIMIT;
    const counts = [this.playerFrags];
    if (this.bots) {
      for (const b of this.bots.bots) counts.push(this.botFrags.get(b.state.id) ?? 0);
    }
    counts.sort((a, b) => b - a);
    const top = counts[0];
    if (top >= limit) {
      this.endMatch(this.playerFrags >= top); // you win iff you (co-)lead
    }
  }

  private endMatch(won: boolean) {
    if (this.matchOver) return;
    this.matchOver = true;
    this.matchWon = won;
    this.audio.stopAmbience(); // the room tone fades under the results screen
    // Release the cursor and freeze the sim; the client shows a results screen.
    if (typeof document !== 'undefined' && document.pointerLockElement) {
      document.exitPointerLock();
    }
    // Reveal the results — deferred until the whole cinematic finishes. The
    // VICTORY/DEFEAT callout fires earlier, on the slow-mo freeze (see tick).
    const reveal = () => this.onMatchEnd(this.collectStats(won));
    if (this.startPlayOfMatch(reveal, won)) {
      this.emitHud(); // surface the cinematic now; reveal() fires when it ends
    } else {
      this.audio.play(won ? 'victory' : 'defeat', 1); // pack clip, or TTS fallback
      reveal();
      this.emitHud();
    }
  }

  // ── Play of the Match ──────────────────────────────────────────────────────

  // Pick the best moment of the just-ended match and start its cinematic replay
  // in the live scene. Returns false when there's nothing worth showing (the
  // caller then jumps straight to results). `onDone` runs once the clip ends.
  private startPlayOfMatch(onDone: () => void, won: boolean): boolean {
    if (this.replay || this.replaySegments.length) return true; // already playing
    this.endWon = won;
    this.verdictSpoken = false;

    // The cinematic is up to two first-person segments: a slow-motion replay of
    // the match-ending blow (whose freeze frame is the VICTORY/DEFEAT beat), then
    // the Play of the Match. Either may be absent (a 0-kill match has neither).
    const segments: ReplaySegment[] = [];
    const finale = this.recorder.selectFinale();
    if (finale) {
      segments.push({
        kind: 'finale',
        clip: finale,
        // The freeze holds on the final blow's line (aimHoldAfter), not a turn after it.
        opts: { timeScale: FINALE_TIME_SCALE, freezeSec: FINALE_FREEZE_SEC, aimHoldAfter: finale.kills[0]?.t },
      });
    }
    const potg = this.recorder.selectHighlight('you');
    if (potg) segments.push({ kind: 'potg', clip: potg, opts: {} });
    if (segments.length === 0) return false;

    // Dying to the match-ending blow leaves a killcam running; the cinematic
    // replaces it (its gating hid the replay star's gun for the whole finale).
    if (this.killcam) {
      this.killcam = null;
      this.showcasePlate(null);
    }

    // Hide the live world — the replay renders its own actors on the real map.
    for (const rp of this.remotePlayers.values()) rp.group.visible = false;
    if (this.bots) for (const b of this.bots.bots) b.group.visible = false;
    if (this.viewmodel) this.viewmodel.visible = false;

    this.replaySegments = segments;
    this.replaySegIdx = 0;
    this.pomOnDone = onDone;
    this.startReplaySegment(0);
    return true;
  }

  // Spin up the ReplayPlayer for one cinematic segment and surface its overlay.
  private startReplaySegment(i: number) {
    const seg = this.replaySegments[i];
    const replay = this.makeReplayPlayer();
    replay.start(seg.clip, this.recorder, seg.opts);
    this.replay = replay;
    // Replay audio treatment (soft low-pass, slow-mo pitch, boundary fade) + the
    // star's gun in first person.
    this.audio.replayBegin(seg.opts.timeScale ?? 1, i === 0 ? 0.4 : 0.2);
    this.setReplayViewmodel(seg.clip.starId);
    const starLooks = seg.clip.starId === 'you' ? this.localLooks : this.recorder.profiles.get(seg.clip.starId)?.looks;
    this.pom = {
      phase: seg.kind,
      won: this.endWon,
      star: seg.clip.starName,
      label: seg.clip.label,
      subLabel: seg.clip.subLabel,
      remaining: replay.totalWall,
      total: replay.totalWall,
      hitId: 0,
      hitHeadshot: false,
      killTotal: seg.clip.kills.filter((k) => k.killerId === seg.clip.starId).length,
      crosshairCode: this.starCrosshair(seg.clip.starId),
      kit: this.starKit(seg.clip.starId, starLooks),
    };
  }

  // The Play of the Match title card's setup summary. The finisher comes from the
  // same source the replay's kills use (recorded Look → server-stamped → bot's).
  private starKit(starId: string, looks: Loadout | undefined) {
    const kit = kitInfo(looks, starId === 'you' ? this.currentStrangeKills() : null);
    const fin = starId === 'you' ? this.killEffectStyle : this.replayFinisher(starId);
    return { ...kit, finisher: fin === DEFAULT_KILL_EFFECT ? '' : killEffectById(fin).name };
  }

  // The star's first-person gun for a replay segment: their finish (model, sheen,
  // festive) instead of yours; your own gun when you're the star. Restored by
  // restoreReplayViewmodel() when the cinematic ends.
  private setReplayViewmodel(starId: string) {
    if (starId === 'you') {
      this.restoreReplayViewmodel();
      this.replayVmActive = true; // streak from the replay is driven per frame
      this.replayVmStreak = -1;
      return;
    }
    const looks = this.recorder.profiles.get(starId)?.looks;
    const id = looks?.finish?.d;
    const finishId = id && isRailgunFinish(id) ? id : DEFAULT_RAILGUN_FINISH;
    this.replayVmActive = true;
    if (finishId !== this.viewmodelFinishOverride) {
      this.viewmodelFinishOverride = finishId;
      this.buildViewmodel();
    }
    const vm = this.viewmodelRail;
    if (vm) {
      applyFinishLook(vm, looks?.finish);
      asV3(vm).setStrangeKills?.(null);
    }
    this.replayVmStreak = -1;
  }

  private restoreReplayViewmodel() {
    if (!this.replayVmActive) return;
    this.replayVmActive = false;
    if (this.viewmodelFinishOverride !== null) {
      this.viewmodelFinishOverride = null;
      this.buildViewmodel();
    }
    this.applyViewmodelV3(true);
  }

  // Current segment finished: advance to the next, or end the whole cinematic.
  private advanceReplay() {
    if (this.replay) {
      this.replay.dispose();
      this.replay = null;
    }
    this.replaySegIdx += 1;
    if (this.replaySegIdx < this.replaySegments.length) {
      this.startReplaySegment(this.replaySegIdx);
      this.emitHud(); // refresh the overlay for the new phase (e.g. PotG title)
    } else {
      this.finishPlayOfMatch();
    }
  }

  private makeReplayPlayer(): ReplayPlayer {
    return new ReplayPlayer({
      scene: this.scene,
      camera: this.camera,
      botModel: this.botModel,
      // Each shooter's rail in their colour; the star's leaves the barrel of the
      // first-person gun on screen (the recorded origin when it isn't drawn).
      spawnBeam: (o, e, shooterId, star) => {
        const c = this.railColorsOf(shooterId);
        const from = star && liveViewmodelMuzzle(this.tmpReplayMuzzle)
          ? this.tmpReplayMuzzle.clone()
          : new ENG.Vector3(o.x, o.y, o.z);
        this.weapon.spawnBeam(from, new ENG.Vector3(e.x, e.y, e.z), this.scene, c.core, c.helix, this.map, c.mode);
      },
      spawnMuzzleFlash: (at) =>
        this.effects.spawnMuzzleFlash(this.scene, new ENG.Vector3(at.x, at.y, at.z)),
      starViewmodel: true,
      plates: 'small',
      acquireActor: (id, name) => this.acquireReplayActor(id, name),
      releaseActor: (actor) => this.releaseReplayActor(actor),
      // The killer's recorded finisher (their Look) decides the burst.
      spawnKillEffect: (at, headshot, _killerId, finisher) => this.spawnKillEffect(at, headshot, finisher),
      finisherFor: (killerId) => this.replayFinisher(killerId),
      // A respawn in the clip plays that actor's own spawn-in effect.
      spawnIn: (at, id) => {
        if (!this.reducedEffects) this.effects.spawnInBurst(this.scene, at, spawnEffectById(id).style);
      },
      reducedEffects: () => this.reducedEffects,
      // Replay audio: shots, frags + finishers, movement (see replay-audio.ts).
      sfx: makeReplaySfx(this.audio),
      // The star's own body drives the first-person viewmodel: the two-stage fire
      // kick + muzzle bloom, the coils' discharge + glow pop, hop and landing dip.
      onStarEvent: (ev, strength) => {
        if (ev === 'fire') {
          this.viewmodelMotion.onFire();
          this.viewmodelRail?.notifyFire();
          if (this.viewmodelGlow) this.viewmodelGlow.emissiveIntensity = 4.5;
        } else if (ev === 'jump' || ev === 'airjump') this.viewmodelMotion.onJump();
        else if (ev === 'land') this.viewmodelMotion.onLand(strength);
      },
      // Each star kill in the clip flashes a crosshair hit-marker so it reads as
      // "they just fragged someone" (the sound is the replay sfx's).
      onStarKill: (headshot) => {
        if (this.pom) {
          this.pom.hitId += 1;
          this.pom.hitHeadshot = headshot;
        }
        this.emitHud();
      },
    });
  }

  // A replay shooter's rail colours: yours, or (online) the colour the server
  // echoes for that player — the same source their live beams use. Bots fire
  // the stock rail live, so they do here too.
  private railColorsOf(id: string): { core: number; helix: number; mode?: RailBeamMode } {
    if (id === 'you') return this.weapon.beamColors;
    const rid = this.net?.cosmeticsOf(id)?.railColor;
    const rc = railColorById(rid && isRailColor(rid) ? rid : DEFAULT_RAIL_COLOR);
    return { core: rc.data.core, helix: rc.data.helix, mode: rc.mode };
  }

  // A replay star's crosshair share-code: an online player's echoed reticle;
  // '' (the viewer's own) for you and for bots, which have none.
  private starCrosshair(id: string): string {
    return id === 'you' ? '' : this.net?.cosmeticsOf(id)?.crosshair ?? '';
  }

  // A parked replay body for `id` (same name, same model tier), back in the
  // scene — or null, and the replay builds one.
  private acquireReplayActor(id: string, name: string): RemotePlayer | null {
    const a = this.replayActorPool.get(id);
    if (!a) return null;
    this.replayActorPool.delete(id);
    if (a.name !== name || a.hasModel() !== !!this.botModel) {
      a.dispose(this.scene);
      return null;
    }
    this.scene.add(a.group);
    return a;
  }

  // Idle warm-up: every REPLAY_WARM_SEC of live play, dress one body for a
  // player the recorder has seen and park it — so even your first killcam of
  // the match finds everyone's body (and custom gun) already built instead of
  // building them all on the death frame.
  private warmReplayActors(dt: number) {
    this.replayWarmAccum += dt;
    if (this.replayWarmAccum < REPLAY_WARM_SEC) return;
    this.replayWarmAccum = 0;
    if (this.botModel && this.replayActorPool.size < REPLAY_ACTOR_POOL_MAX) {
      for (const [id, profile] of this.recorder.profiles) {
        if (this.replayActorPool.has(id)) continue;
        const actor = buildReplayActor(profile, this.scene, this.botModel);
        // Compile its programs now too, off-thread (compile walks visible
        // objects only), so its first replay frame doesn't block on them.
        actor.group.visible = true;
        void this.postFx.prewarm(actor.group, 'world').catch(() => undefined);
        this.releaseReplayActor(actor);
        return;
      }
    }
    // Then the first-person guns a replay star could hold: a custom-model finish
    // is a separate build (~8 ms) plus its own shaders, so build + compile it
    // here, not on the match-ending frame when the cinematic swaps to it.
    const curKey = gunModelKey(this.viewmodelRail?.modelKey);
    for (const profile of this.recorder.profiles.values()) {
      const fid = profile.looks?.finish?.d;
      if (!fid || !isRailgunFinish(fid)) continue;
      const finish = railgunFinishById(fid).data;
      const key = gunModelKey((finish as { model?: string }).model);
      if (!key || key === curKey || this.vmSpares.has(key) || this.vmSpares.size >= VM_SPARES_MAX) continue;
      const vm = buildRailgun(finish);
      vm.setLowSpec(this.lowSpec);
      void this.postFx.prewarm(vm.group, 'viewmodel').catch(() => undefined);
      this.stashViewmodel(vm);
      return;
    }
  }

  private releaseReplayActor(actor: RemotePlayer) {
    actor.group.visible = false;
    this.scene.remove(actor.group);
    const prev = this.replayActorPool.get(actor.id);
    if (prev && prev !== actor) prev.dispose(this.scene);
    this.replayActorPool.delete(actor.id);
    this.replayActorPool.set(actor.id, actor);
    while (this.replayActorPool.size > REPLAY_ACTOR_POOL_MAX) {
      const [oldId, old] = this.replayActorPool.entries().next().value as [string, RemotePlayer];
      old.dispose(this.scene);
      this.replayActorPool.delete(oldId);
    }
  }

  // While a replay draws its own actors, the live bodies (remotes, bots) must
  // not show through — hidden for this frame's draw, restored right after.
  private hideLiveBodiesForReplay() {
    const hide = (g: ENG.Object3D) => {
      if (!g.visible) return;
      g.visible = false;
      this.replayHidden.push(g);
    };
    for (const rp of this.remotePlayers.values()) hide(rp.group);
    if (this.bots) for (const b of this.bots.bots) hide(b.group);
  }

  // End the whole cinematic (finished or skipped): tear down the replay, restore
  // the live world, and run the deferred results reveal exactly once.
  private finishPlayOfMatch() {
    if (!this.replay && this.replaySegments.length === 0) return;
    if (this.replay) {
      this.replay.dispose();
      this.replay = null;
    }
    this.replaySegments = [];
    this.replaySegIdx = 0;
    this.pom = null;
    this.audio.replayEnd(0.5);
    this.restoreReplayViewmodel();
    for (const rp of this.remotePlayers.values()) rp.group.visible = true;
    if (this.bots) for (const b of this.bots.bots) b.group.visible = b.state.alive;
    const done = this.pomOnDone;
    this.pomOnDone = null;
    done?.();
    this.emitHud(); // push pom:null so the overlay clears and results show
  }

  private collectStats(won: boolean): MatchResult {
    return {
      won,
      kills: this.playerFrags,
      deaths: this.playerDeaths,
      bestStreak: this.medals.bestStreak,
      headshots: this.playerHeadshots,
      shotsFired: this.playerShotsFired,
      // Clamp: a single rail can pierce multiple remotes (collateral), so the
      // per-kill hit count can briefly exceed shots fired — keep accuracy ≤100%.
      shotsHit: Math.min(this.playerShotsHit, this.playerShotsFired),
    };
  }

  // Snapshot of the current run for the client to submit if the player leaves
  // before the frag limit is reached. Online, "won" is the server-authoritative
  // latch (the local match never sets matchOver); offline it's the frag limit.
  getStats(): MatchResult {
    const won = this.net
      ? this.wonLastMatch
      : this.matchOver && this.playerFrags >= MATCH_FRAG_LIMIT;
    return this.collectStats(won);
  }

  // True only when this run produced something worth recording — guards the
  // client from POSTing an all-zero match (enter→leave / dead-lobby bounce) that
  // would inflate totalGames and pollute win-rate / K-D-per-game (#4).
  hasRecordableStats(): boolean {
    return this.playerFrags > 0 || this.playerDeaths > 0 || this.playerShotsFired > 0;
  }

  // Weekly-challenge result for the client to submit: the score (won → run time;
  // lost → total kills) plus the WHOLE run encoded as a replay blob. The recorder
  // clock starts at the gun-go (warmup excluded), so it IS the run time. Returns
  // null unless this was a finished challenge run. Called once at match end.
  getChallengeRun(): { kills: number; won: boolean; timeMs: number; replay: Uint8Array } | null {
    if (!this.challenge || !this.matchOver) return null;
    const won = this.matchWon;
    const timeMs = Math.round(this.recorder.durationSec * 1000);
    const data = this.recorder.export('you', this.challengeMapId, won);
    return { kills: this.playerFrags, won, timeMs, replay: encodeReplay(data) };
  }

  // The finished match as a full replay, for the results screen's rewatch. It is
  // the same recording the Play of the Match and the weekly challenge already
  // use, exported through this player's eyes. Returns null for a spectator or a
  // match too short to have anything to show. Called once at match end.
  getMatchReplay(won: boolean): { mapId: string; replay: Uint8Array } | null {
    if (this.spectator || this.recorder.frames.length < 2 || this.recorder.durationSec < 1) return null;
    try {
      return { mapId: mapIdOf(this.map), replay: encodeReplay(this.recorder.export('you', mapIdOf(this.map), won)) };
    } catch {
      return null;
    }
  }

  // Live elapsed run time (ms) for the weekly-challenge HUD count-up timer. This is
  // the recorder clock, which starts at the gun-go (warmup excluded) and freezes at
  // match end — the exact value getChallengeRun() submits. 0 during the countdown.
  getChallengeElapsedMs(): number {
    return Math.round(this.recorder.durationSec * 1000);
  }

  // The active match's mode tag for the stats POST: 'ranked' for a ranked Duel,
  // else the joined room's game mode (offline is always 'ffa'). Powers the admin
  // dashboard's mode breakdown. Cosmetic metadata only.
  getMatchModeTag(): GameMode | 'ranked' {
    return this.ranked ? 'ranked' : this.netMode;
  }

  // Server `kill` broadcast — drives the same effect set as a local bot kill
  // but works for every client in the match (including the victim).
  private handleNetKill(ev: KillEvent) {
    const myId = this.net?.clientId ?? null;
    const iAmKiller = ev.killerId === myId;
    const iAmVictim = ev.victimId === myId;
    if (iAmVictim) {
      this.localHp = 0;
      this.emitHud();
    }

    // Visual effects at the victim's last-known position.
    const burstAt = new ENG.Vector3(
      ev.victimPos.x,
      ev.victimPos.y + 0.9,
      ev.victimPos.z,
    );
    // The KILLER's finisher decides how the victim dies — yours on your frags,
    // the server-stamped one (ownership-checked at equip) on everyone else's.
    const finisher: KillEffectStyle = iAmKiller
      ? this.killEffectStyle
      : ev.finisher && isKillEffectStyle(ev.finisher)
        ? ev.finisher
        : DEFAULT_KILL_EFFECT;
    if (!iAmKiller) this.finisherSeen.set(ev.killerId, finisher);
    // Killstreaks for the third-person sheen / eyes (yours is the medal tracker's).
    if (!iAmKiller) this.streaks.set(ev.killerId, (this.streaks.get(ev.killerId) ?? 0) + 1);
    this.streaks.delete(ev.victimId);
    this.spawnKillEffect(burstAt, ev.headshot, finisher);

    if (iAmKiller) {
      // Killer: trust the server-authoritative score (next snapshot will
      // confirm); play kill SFX + medal locally for immediate feedback.
      // If we already predicted this hit (handleFire), the confirm tick + ring
      // played instantly — don't replay the tick now (a full RTT later); the
      // 'kill' gib SFX still fires here as the authoritative confirmation.
      const wasPredicted = performance.now() - this.predictedHitMs < 1000;
      this.audio.killConfirm(ev.headshot, 0.7);
      if (!wasPredicted) this.audio.hitConfirm(ev.headshot, 0.5);
      this.fireKillFeedback(ev.headshot);
      // Crosshair hitmarker — refreshed here as the authoritative confirmation
      // (or shown for the first time if the hit wasn't predicted, e.g. the
      // server's rewind landed a shot our local raycast didn't).
      this.hitMarker = {
        id: this.nextEventId++,
        kind: ev.headshot ? 'headshot' : 'kill',
        remaining: HIT_MARKER_KILL_DURATION_SEC,
        total: HIT_MARKER_KILL_DURATION_SEC,
      };
      // Credit the confirmed hit so online accuracy/headshots aren't ~0 (#5).
      // (MP has no bots, so this is the only place these increment online — no
      // double-count with the local bot path.)
      this.playerShotsHit += 1;
      if (ev.headshot) this.playerHeadshots += 1;
      // "Gibbed <name>" / "Headshot <name>" floating text near crosshair.
      this.killConfirm = {
        id: this.nextEventId++,
        victimName: ev.victimName,
        headshot: ev.headshot,
        remaining: KILL_CONFIRM_DURATION_SEC,
        total: KILL_CONFIRM_DURATION_SEC,
      };
      // midAir is unreliable a full RTT after the shot (the server doesn't
      // report it), so don't award the Jump Shot medal on networked kills (#26a).
      const medals = this.medals.onKill(this.elapsed, {
        midAir: false,
        headshot: ev.headshot,
        firstBlood: ev.firstBlood,
      });
      this.awardMedals(medals);
    } else if (iAmVictim) {
      // Capture deathPos for the killcam BEFORE teleporting to respawn.
      const deathPos = { ...this.player.pos };
      // Snap the player data to the server-picked respawn. The camera
      // stays at deathPos during the killcam — see render().
      this.player.pos = {
        x: ev.respawnPos.x,
        y: ev.respawnPos.y,
        z: ev.respawnPos.z,
      };
      this.player.vel = { x: 0, y: 0, z: 0 };
      this.resetWeaponCooldowns();
      this.weaponWasReady = true;
      this.resetMags(); // dead → every magazine comes back full (the server clears its own)
      this.audio.death(0.6); // (also cuts the recharge hum)
      this.addShake(SHAKE_DEATH);
      if (!this.reducedEffects) this.damageFlash = 1;
      this.medals.onDeath();
      this.viewmodelMotion.cancelInspect(true);
      this.playerDeaths += 1;
      this.killcam = {
        killerId: ev.killerId,
        killerName: ev.killerName,
        deathPos,
        remaining: KILLCAM_DURATION_SEC,
        total: KILLCAM_DURATION_SEC,
        killerCard: ev.killerCard,
        killerKit: this.killerKitOf(ev.killerId),
      };
    } else {
      // Bystander — just hide the dead remote player briefly.
      const rp = this.remotePlayers.get(ev.victimId);
      if (rp) rp.markDead(finisher);
      this.audio.gibAt(burstAt.x, burstAt.y, burstAt.z, 0.6); // hear frags around you
    }

    // For non-victim clients that are local-rendering the victim, hide them.
    if (!iAmVictim) {
      const rp = this.remotePlayers.get(ev.victimId);
      if (rp) rp.markDead(finisher);
    }

    // Killfeed everywhere.
    this.pushKillfeed({
      killer: ev.killerName,
      killerLocal: iAmKiller,
      victim: ev.victimName,
      weapon: 'rail',
      special: ev.headshot ? 'headshot' : null,
    });

    // Record for Play of the Match (the local player is keyed as 'you').
    this.recorder.logKill({
      killerId: this.replayId(ev.killerId),
      victimId: this.replayId(ev.victimId),
      headshot: ev.headshot,
      killerName: ev.killerName,
      victimName: ev.victimName,
    });
  }

  private pushKillfeed(
    opts: Omit<KillfeedEntry, 'id' | 'remaining' | 'total'>,
  ) {
    this.killfeed.unshift({
      ...opts,
      id: this.nextEventId++,
      remaining: KILLFEED_DURATION_SEC,
      total: KILLFEED_DURATION_SEC,
    });
    if (this.killfeed.length > MAX_KILLFEED_ENTRIES) {
      this.killfeed.length = MAX_KILLFEED_ENTRIES;
    }
  }

  // Award all medals earned on one kill: every medal becomes a stacked toast, but
  // only the single most significant ("headline") drives the center banner AND the
  // announcer voice line. This stops headshot + double-kill + spree from blaring
  // over each other, and keeps the banner showing the same thing that's announced.
  private awardMedals(medals: Medal[]) {
    if (medals.length === 0) return;
    for (const m of medals) this.addMedalToast(m);

    let headline = medals[0];
    for (const m of medals) {
      if (MEDAL_PRIORITY[m] > MEDAL_PRIORITY[headline]) headline = m;
    }
    if (BANNER_MEDALS.has(headline)) this.showMedalBanner(headline);
    const voice = MEDAL_VOICE[headline];
    // Voice line (the audio layer enforces one-at-a-time). If it can't be voiced
    // (announcer off / no clip or TTS), a procedural sting stands in for it.
    if (!voice || !this.audio.play(voice, 1)) {
      const sting = medalSting(headline);
      this.audio.medalSting(sting.kind, sting.level);
    }
  }

  private addMedalToast(medal: Medal) {
    const meta = MEDAL_LABELS[medal];
    this.toasts.unshift({
      id: this.nextEventId++,
      medal,
      title: meta.title,
      subtitle: meta.subtitle,
      tier: meta.tier,
      remaining: TOAST_DURATION_SEC,
      total: TOAST_DURATION_SEC,
    });
    if (this.toasts.length > MAX_TOASTS) this.toasts.length = MAX_TOASTS;
  }

  private showMedalBanner(medal: Medal) {
    const meta = MEDAL_LABELS[medal];
    this.banner = {
      id: this.nextEventId++,
      tier: meta.tier,
      title: meta.title,
      subtitle: meta.subtitle,
      remaining: BANNER_DURATION_SEC,
      total: BANNER_DURATION_SEC,
    };
  }

  // Floating damage counter: how much HP YOUR hits took off an enemy. `amount`
  // is the damage actually applied (a spread or blast sums its targets). The
  // popup sits at the hit point on the enemy. Hits on the same target inside
  // HIT_DAMAGE_STACK_SEC add into one counter (10 → 20); each hit bumps the id
  // so the CSS pop replays with the new total.
  private showHitDamage(
    amount: number,
    headshot: boolean,
    kill: boolean,
    targetId: string | null = null,
    worldPos: { x: number; y: number; z: number } | null = null,
  ) {
    const rounded = Math.round(amount);
    if (rounded <= 0) return;
    const prev = this.hitDamage;
    const merge =
      prev !== null && !prev.kill && targetId !== null && prev.targetId === targetId
        ? prev
        : null;
    const at = worldPos ? this.projectToHud(worldPos) : { x: 0.5, y: 0.58 };
    this.hitDamage = {
      id: this.nextEventId++,
      amount: (merge?.amount ?? 0) + rounded,
      headshot: merge ? merge.headshot || headshot : headshot,
      kill: merge ? merge.kill || kill : kill,
      targetId,
      x: at.x,
      y: at.y,
      remaining: HIT_DAMAGE_STACK_SEC,
      total: HIT_DAMAGE_DURATION_SEC,
    };
  }

  // World point → HUD screen fraction (0..1), clamped inside the viewport.
  // Falls back to just under the crosshair when the point is behind the camera.
  private projectToHud(p: { x: number; y: number; z: number }): { x: number; y: number } {
    const v = this.tmpV3.set(p.x, p.y, p.z).project(this.camera);
    if (v.z < -1 || v.z > 1) return { x: 0.5, y: 0.58 };
    return {
      x: Math.min(0.96, Math.max(0.04, v.x * 0.5 + 0.5)),
      y: Math.min(0.94, Math.max(0.06, 0.5 - v.y * 0.5)),
    };
  }

  private tickHudTimers(dt: number) {
    for (let i = this.killfeed.length - 1; i >= 0; i--) {
      this.killfeed[i].remaining -= dt;
      if (this.killfeed[i].remaining <= 0) this.killfeed.splice(i, 1);
    }
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      this.toasts[i].remaining -= dt;
      if (this.toasts[i].remaining <= 0) this.toasts.splice(i, 1);
    }
    if (this.banner) {
      this.banner.remaining -= dt;
      if (this.banner.remaining <= 0) this.banner = null;
    }
    if (this.hitMarker) {
      this.hitMarker.remaining -= dt;
      if (this.hitMarker.remaining <= 0) this.hitMarker = null;
    }
    if (this.hitDamage) {
      this.hitDamage.remaining -= dt;
      if (this.hitDamage.remaining <= 0) this.hitDamage = null;
    }
    if (this.killConfirm) {
      this.killConfirm.remaining -= dt;
      if (this.killConfirm.remaining <= 0) this.killConfirm = null;
    }
    if (this.killFlash) {
      this.killFlash.remaining -= dt;
      if (this.killFlash.remaining <= 0) this.killFlash = null;
    }
    if (this.damageFlash > 0) this.damageFlash = Math.max(0, this.damageFlash - dt / 0.5);
    if (this.killcam) {
      this.killcam.remaining -= dt;
      if (this.killcam.remaining <= 0) {
        this.killcam = null;
        if (this.botMode === 'bomb' && this.bombLocalDead) {
          // Bomb rounds hold the dead: no respawn, the HUD shows ELIMINATED.
          this.showcasePlate(null);
          this.emitHud();
        } else {
                      this.localHp = PLAYER_MAX_HP; // fresh spawn, full health
            this.resetLifeKit();
          this.showcasePlate(null);
          this.playLocalSpawnEffect(); // you materialize at your new spawn
          this.maybeAnnounceSpawn(); // occasional deploy/encouragement line
          this.emitHud();
        }
      }
    }
    // Play-of-the-Match countdown mirrors the replay clock (single source of
    // truth, so Skip / completion stay consistent with the progress bar).
    if (this.pom && this.replay) {
      this.pom.remaining = this.replay.wallRemaining;
      // The finale freezes on the final-kill frame — that hold IS the VICTORY/
      // DEFEAT beat. Flip the overlay to the verdict card and call it out once.
      if (
        this.replaySegments[this.replaySegIdx]?.kind === 'finale' &&
        this.replay.isFrozen &&
        this.pom.phase !== 'verdict'
      ) {
        this.pom.phase = 'verdict';
        if (!this.verdictSpoken) {
          this.verdictSpoken = true;
          this.audio.play(this.endWon ? 'victory' : 'defeat', 1);
        }
        this.emitHud();
      }
    }
  }

  // Play the local player's spawn-in effect at their feet. Suppressed under
  // reduced-effects (it's a particle burst). Called when you (re)materialize.
  // Occasional deploy/encouragement announcer line on respawn — cooldown + chance
  // gated so it's flair, not spam (you respawn often in lined). Only packs that
  // define spawn lines voice it; the legacy pack stays silent.
  private maybeAnnounceSpawn() {
    if (this.matchOver) return;
    if (this.elapsed - this.lastSpawnLine < SPAWN_LINE_COOLDOWN_SEC) return;
    if (Math.random() > SPAWN_LINE_CHANCE) return;
    this.lastSpawnLine = this.elapsed;
    this.audio.play('spawn', 1);
  }

  // Within ~1.5 m (horizontally) of the local player — a spawn effect there
  // would engulf the first-person camera.
  private nearCamera(p: { x: number; z: number }): boolean {
    return Math.hypot(p.x - this.player.pos.x, p.z - this.player.pos.z) < 1.5;
  }

  private playLocalSpawnEffect() {
    if (this.reducedEffects) return;
    const p = this.player.pos;
    this.effects.spawnInBurst(
      this.scene,
      new ENG.Vector3(p.x, p.y, p.z),
      spawnEffectById(this.localSpawnEffect).style,
      true, // first person: no column around the camera
    );
  }

  // Net-debug overlay toggle (F3). Surfaces live netcode diagnostics so we can
  // SEE the cause of jitter in a real match (localhost can't reproduce it).
  toggleNetDebug() {
    this.netDebugOn = !this.netDebugOn;
    this.emitHud();
  }

  private emitHud() {
    const pct = (hit: number, fired: number): number | null =>
      fired > 0 ? (hit / fired) * 100 : null;
    const scores: PlayerScore[] = [
      {
        id: 'you',
        name: this.playerName,
        isLocal: true,
        frags: this.playerFrags,
        deaths: this.playerDeaths,
        bestStreak: this.medals.bestStreak,
        currentStreak: this.medals.currentStreak,
        accuracy: pct(this.playerShotsHit, this.playerShotsFired),
        team: this.localTeam,
        hat: this.localHat,
        emote: this.localEmote,
        title: titleById(this.localTitle).text,
        nameColor: this.localNameColor,
        headshots: this.playerHeadshots,
      },
    ];
    if (this.bots) {
      for (const b of this.bots.bots) {
        scores.push({
          id: b.state.id,
          name: b.state.name,
          isLocal: false,
          frags: this.botFrags.get(b.state.id) ?? 0,
          deaths: this.botDeathCounts.get(b.state.id) ?? 0,
          bestStreak: 0,
          currentStreak: 0,
          accuracy: pct(
            this.botShotsHit.get(b.state.id) ?? 0,
            this.botShotsFired.get(b.state.id) ?? 0,
          ),
          team: b.getTeam(), // TDM team (null in FFA/Duel) → drives team score + colors
        });
      }
    }
    if (this.net) {
      // The server is authoritative for the local player's frag/death (online
      // kills aren't predicted locally — they arrive via the kill broadcast +
      // snapshots). Track it in BOTH directions: a previous "only raise" left the
      // scoreboard stuck at the old total after a round/match reset (server →0)
      // because emitHud re-raised it from a stale snapshot value.
      // While practicing alone, the local bot frags are the only score.
      if (!this.practiceBots) {
        this.playerFrags = this.net.localFrags;
        this.playerDeaths = this.net.localDeaths;
        scores[0].frags = this.playerFrags;
        scores[0].deaths = this.playerDeaths;
      }
      // Online, the name is server-authoritative (your account username, or the
      // random guest handle the server assigned in this room) — show that, not the local
      // label, so your scoreboard row matches what everyone else sees.
      if (this.net.localName) scores[0].name = this.net.localName;
      scores[0].admin = this.net.localAdmin;
      scores[0].verified = this.net.localVerified;
      scores[0].guest = this.net.localGuest;
      // Server-resolved title flair (so a dynamic ranked title shows our live #N).
      scores[0].title = this.net.localTitleText || titleById(this.localTitle).text;
      // Local player's accuracy is tracked client-side from confirmed kills.
      scores[0].accuracy = pct(this.playerShotsHit, this.playerShotsFired);
      scores[0].ping = Math.round(this.net.rttMs);
      // Build from the meta roster, not `net.remotes`: a player hidden from
      // snapshots during their killcam is absent from `remotes`, so iterating it
      // would drop their scoreboard row for ~2.4s. roster() keeps every room
      // member with their last-known score.
      for (const r of this.net.roster()) {
        scores.push({
          id: r.id,
          name: r.name,
          isLocal: false,
          frags: r.frags,
          deaths: r.deaths,
          currentStreak: 0,
          team: r.team,
          hat: r.hat,
          emote: r.emote,
          title: r.titleText ?? titleById(r.title).text,
          nameColor: r.nameColor,
          ping: r.ping,
          bestStreak: r.bestStreak,
          accuracy: r.accuracy,
          headshots: r.headshots,
          admin: r.admin,
          verified: r.verified,
          guest: r.guest,
        });
      }
    }
    // A spectator isn't a player: drop the placeholder local ("you") row so the
    // scoreboard shows only the real combatants.
    const board = this.spectator ? scores.filter((s) => !s.isLocal) : scores;
    board.sort(
      (a, b) =>
        b.frags - a.frags ||
        a.deaths - b.deaths ||
        a.name.localeCompare(b.name),
    );

    // TDM team frag totals [red, blue] from the (authoritative) scoreboard;
    // CTF uses the server's capture scores instead.
    let teamScores: [number, number] | null = null;
    if (this.netMode === 'ctf' && this.net?.modeState?.ctf) {
      teamScores = [...this.net.modeState.ctf.scores] as [number, number];
    } else if (this.netMode === 'tdm') {
      const totals: [number, number] = [0, 0];
      for (const s of board) {
        if (s.team === 0) totals[0] += s.frags;
        else if (s.team === 1) totals[1] += s.frags;
      }
      teamScores = totals;
    }

    // Match-drama cues read the local player's standing — skip while spectating.
    if (!this.spectator && !this.practiceBots) this.updateMatchDrama(board, teamScores);
    this.updateFlagMarkers();

    // Spectator HUD: who's in view + the switch list + their crosshair share-code.
    let spectatorHud: SpectatorHud | null = null;
    if (this.spectator) {
      const list = this.spectateList();
      const idx = this.spectatedId ? list.findIndex((p) => p.id === this.spectatedId) : -1;
      const watched = idx >= 0 ? list[idx] : null;
      spectatorHud = {
        watchingId: watched?.id ?? null,
        watchingName: watched?.name ?? '',
        index: idx >= 0 ? idx + 1 : 0,
        count: list.length,
        players: list,
        crosshairCode: watched ? this.net?.cosmeticsOf(watched.id)?.crosshair ?? '' : '',
        freecam: this.freecam,
      };
    }

    // Ammo readout: the active gun's magazine + the reload bar (null for melee).
    const heldWeapon = this.effectiveWeapon();
    const activeGun = isMeleeWeapon(heldWeapon) ? null : (heldWeapon as GunId);
    const hudNow = performance.now();
    // The bar is for the gun in hand: a reload that finishes while it is
    // holstered is refilled silently (same as the server's copy).
    const hudReloading = activeGun !== null && this.reloadGun === activeGun && this.reloadUntil > hudNow;
    const reloadSpan = Math.max(1, this.reloadUntil - this.reloadStartedAt);
    this.onHud({
      frags: this.playerFrags,
      health: this.localHp,
      maxHealth: PLAYER_MAX_HP,
      weapon: this.effectiveWeapon(),
      slot: this.activeSlot,
      loadout: this.localLoadout,
      melee: this.localLoadout.melee,
      utility: this.localLoadout.utility,
      guardOn: this.guardOn,
      shieldHits: this.shieldHits,
      blind: this.blindLevel(hudNow),
      utilityCharges: this.fragCharges,
      utilityRecharge:
        this.fragCharges > 0
          ? 1
          : Math.max(0, Math.min(1, 1 - (this.fragRechargeAt - hudNow) / this.utilityRechargeMs)),
      blockedFlash: this.blockedFlash,
      // The scope belongs to the sniper in hand — not to the blade, the frag or
      // a holstered sniper (effectiveWeapon reports the primary for utility).
      zoom: this.scopeT,
      fragCharges: this.fragCharges,
      fragRecharge:
        this.fragCharges > 0
          ? 1
          : Math.max(0, Math.min(1, 1 - (this.fragRechargeAt - hudNow) / this.utilityRechargeMs)),
      railCooldown: this.cooldownLeft(heldWeapon),
      railCooldownTotal: this.cooldownTotalFor(heldWeapon),
      slotCooldowns: {
        primary: this.cooldownLeft(this.localLoadout.primary),
        secondary: this.cooldownLeft(this.localLoadout.secondary),
        melee: this.cooldownLeft(this.localLoadout.melee),
        utility: 0,
      },
      ammo: activeGun ? this.roundsOf(activeGun) : 0,
      magSize: activeGun ? WEAPONS[activeGun].mag : 0,
      reloading: hudReloading,
      reloadProgress: hudReloading
        ? Math.max(0, Math.min(1, 1 - (this.reloadUntil - hudNow) / reloadSpan))
        : 0,
      dashCooldown: this.player.dashCooldown,
      airJumpsLeft: this.player.airJumpsLeft,
      // Only Vanguard carries the boost, so the crosshair's range ring is a
      // Vanguard-only readout.
      boostReady: this.player.boostInRange && this.player.boostEnabled,
      character: this.character,
      ability: this.abilityHud(),
      locked: this.locked,
      currentStreak: this.medals.currentStreak,
      bestStreak: this.medals.bestStreak,
      fps: this.fps,
      scores: board,
      killfeed: this.killfeed.map((k) => ({ ...k })),
      toasts: this.toasts.map((t) => ({ ...t })),
      banner: this.banner ? { ...this.banner } : null,
      mapId: mapIdOf(this.map),
      netJoined: this.netJoined,
      mapSwitchId: this.mapSwitchId,
      hitMarker: this.hitMarker ? { ...this.hitMarker } : null,
      hitDamage: this.hitDamage ? { ...this.hitDamage } : null,
      killConfirm: this.killConfirm ? { ...this.killConfirm } : null,
      killFlash: this.killFlash ? { ...this.killFlash } : null,
      damageFlash: this.damageFlash,
      killcam: this.killcam ? { ...this.killcam } : null,
      taunting: this.taunt !== null,
      showScoreboard: this.input.scoreboardHeld,
      matchOver: this.matchOver ? { won: this.matchWon } : null,
      netStatus: this.net?.status ?? 'off',
      // Room membership (meta roster), NOT the interpolated `remotes` view: a
      // killed player is hidden from snapshots during their killcam, so
      // remotes.size briefly hits 0 in a 1v1 — keying "waiting for opponents"
      // off that falsely pauses the match. They're still in the room.
      netPeers: this.net ? this.net.otherPeers() : 0,
      practice: this.practiceBots,
      netRttMs: this.net ? Math.round(this.net.rttMs) : 0,
      warmupMsLeft: this.warmupMsLeft(),
      localInvulnMs: this.net?.localInvulnMs ?? 0,
      vote: this.vote ? { ...this.vote, counts: { ...this.vote.counts } } : null,
      mode: this.netMode,
      localTeam: this.localTeam,
      teamScores,
      modeState: this.net?.modeState ?? null,
      bomb: this.buildBombHud(),
      localGgTier:
        this.netMode === 'gungame' && this.net?.clientId
          ? this.net.modeState?.gungame?.tiers[this.net.clientId] ?? 0
          : 0,
      eliminated:
        this.netMode === 'lms' &&
        !this.spectator &&
        !!this.net?.modeState?.lms &&
        !!this.net.clientId &&
        !this.net.modeState.lms.aliveIds.includes(this.net.clientId),
      training: this.trainingRange ? this.trainingRange.hud() : null,
      story: this.storyRun ? this.storyRun.hud() : null,
      pom: this.pom ? { ...this.pom } : null,
      chat: { open: this.chatOpen, lines: this.chatLines.map((l) => ({ ...l })) },
      voice: this.buildVoiceHud(),
      netDebug: this.netDebugOn && this.net ? this.net.getDebugStats() : null,
      spectator: spectatorHud,
    });
  }

  private resetMatchDrama() {
    this.worstDeficit = 0;
    this.comebackAwarded = false;
    this.matchPointAnnounced = false;
    this.matchFirstBloodAwarded = false;
  }

  // First Blood = the first kill of the match (offline) or round (online, where
  // the server is authoritative and we mirror its per-room flag). Returns true
  // exactly once per reset; later kills get false.
  private claimFirstBlood(): boolean {
    if (this.matchFirstBloodAwarded) return false;
    this.matchFirstBloodAwarded = true;
    return true;
  }

  // Match "drama" cues derived from the live scoreboard (so they work the same
  // offline vs. online): a one-shot "MATCH POINT" call when the leader is a
  // single frag from winning, and the Comeback medal when you retake the lead
  // after trailing badly. Both fire at most once per match (reset on vote/round).
  private updateMatchDrama(scores: PlayerScore[], teamScores: [number, number] | null) {
    if (this.matchOver || this.vote || this.training) return;

    // My score, the best opponent's score, and the frags needed to win — all
    // mode-aware. TDM compares team totals; FFA/Duel compare individuals.
    let mine: number;
    let oppBest: number;
    let limit: number;
    if (this.netMode === 'tdm') {
      if (!teamScores || this.localTeam == null) return;
      const other = this.localTeam === 0 ? 1 : 0;
      mine = teamScores[this.localTeam];
      oppBest = teamScores[other];
      limit = TDM_FRAG_LIMIT;
    } else {
      mine = 0;
      oppBest = 0;
      for (const s of scores) {
        if (s.isLocal) mine = s.frags;
        else oppBest = Math.max(oppBest, s.frags);
      }
      limit =
        this.netMode === 'duel'
          ? this.ranked
            ? RANKED_DUEL_FRAG_LIMIT
            : DUEL_FRAG_LIMIT
          : MATCH_FRAG_LIMIT;
    }

    // "MATCH POINT": the leader (either side) needs exactly one more frag.
    if (!this.matchPointAnnounced && Math.max(mine, oppBest) === limit - 1) {
      this.matchPointAnnounced = true;
      const leadingMe = mine > oppBest;
      this.banner = {
        id: this.nextEventId++,
        tier: 'multi',
        title: 'MATCH POINT',
        subtitle: leadingMe ? 'one frag to win' : 'hold the line',
        remaining: BANNER_DURATION_SEC,
        total: BANNER_DURATION_SEC,
      };
      this.audio.play('match-point', 1);
    }

    // Comeback: track the worst hole you've been in, and award the medal the
    // moment you climb back into a clear lead from a meaningful deficit. The
    // threshold scales with the mode's frag limit (FFA 25→5, Duel 7→2, TDM 40→8).
    this.worstDeficit = Math.max(this.worstDeficit, oppBest - mine);
    const threshold = Math.max(2, Math.round(limit * 0.2));
    if (
      !this.comebackAwarded &&
      this.worstDeficit >= threshold &&
      mine > oppBest &&
      mine > 0
    ) {
      this.comebackAwarded = true;
      this.awardMedals(['comeback']);
    }
  }

  private render() {
    if (this.taunt && (this.killcam || this.matchOver || this.vote || this.replay || this.spectator)) this.abortTaunt();
    if (this.replay) {
      // Play of the Match: the ReplayPlayer owns the camera (positioned in its
      // update() earlier this frame), so leave it untouched here.
    } else if (this.spectator) {
      // First-person spectator: ride the watched player's eyes + aim. Their pose
      // comes from the interpolated remote snapshot (pitch is transmitted), so we
      // see exactly what they see — their viewmodel + crosshair sell the POV.
      // (The watched player's 3rd-person body is hidden in syncRemotePlayers so
      // we're not staring at the inside of our own mesh.)
      const snap = this.spectatedId ? this.net?.remotes.get(this.spectatedId) : null;
      if (this.freecam) {
        // Detached camera: its own position, the mouse's own aim.
        this.camera.position.copy(this.freecamPos);
        this.camera.rotation.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
      } else if (snap) {
        this.camera.position.set(snap.pos.x, snap.pos.y + EYE_HEIGHT, snap.pos.z);
        this.camera.rotation.set(snap.pitch, snap.yaw, 0, 'YXZ');
      }
    } else if (this.killcam) {
      this.placeKillcamCamera(this.killcam);
    } else {
      // Interpolate the camera between the last two 64Hz sim positions by the
      // leftover accumulator fraction, so motion is smooth at any refresh rate
      // instead of stepping at the sim rate. Snap across teleports. The shot
      // still fires from the authoritative sim pos (handleFire), so this ≤1-tick
      // visual blend never affects where bullets actually come from; aim
      // (rotation) is exact every frame.
      const p = this.player.pos;
      const moved =
        Math.abs(p.x - this.simPrevPos.x) +
        Math.abs(p.y - this.simPrevPos.y) +
        Math.abs(p.z - this.simPrevPos.z);
      let cx = p.x;
      let cy = p.y;
      let cz = p.z;
      if (moved <= LOCAL_RENDER_TELEPORT_M) {
        const a = Math.min(1, Math.max(0, this.accumulator / TICK_DT));
        cx = this.simPrevPos.x + (p.x - this.simPrevPos.x) * a;
        cy = this.simPrevPos.y + (p.y - this.simPrevPos.y) * a;
        cz = this.simPrevPos.z + (p.z - this.simPrevPos.z) * a;
      }
      // Slide: sink the eye toward the deck, eased both ways so the camera
      // never snaps in or out of it.
      const dipTarget = this.player.slideTimer > 0 ? SLIDE_EYE_DIP : 0;
      this.slideDip += (dipTarget - this.slideDip) * (1 - Math.exp(-14 * this.frameDt));
      this.camera.position.set(cx, cy + EYE_HEIGHT - this.slideDip, cz);
      // viewKick is a transient upward view-punch on fire — visual only, so it
      // never alters the authoritative aim (player.pitch).
      this.camera.rotation.set(this.player.pitch - this.viewKick, this.player.yaw, 0, 'YXZ');
      if (this.taunt) this.applyTauntCamera(cx, cy + EYE_HEIGHT, cz);
    }
    // Screen shake: jitter the camera position, decaying each frame. (Skipped
    // during the PoM replay — the ReplayPlayer owns the camera.)
    if (!this.replay && this.shake > 1e-4) {
      this.camera.position.x += (Math.random() * 2 - 1) * this.shake;
      this.camera.position.y += (Math.random() * 2 - 1) * this.shake;
      this.camera.position.z += (Math.random() * 2 - 1) * this.shake;
      this.shake *= Math.exp(-9.05 * this.frameDt); // ≈ 0.86/frame at 60fps, fps-independent
    }
    // Zoom: ease FOV toward the zoom target. The killcam tightens to KILLCAM_FOV
    // (a cinematic zoom onto your killer); otherwise it's the ADS zoom while held,
    // else the base FOV. The shared ease handles the smooth zoom-in and the
    // zoom-out back to gameplay when the killcam ends.
    const zooming =
      this.wantZoom && this.locked && !this.killcam && !this.matchOver && !this.vote && !this.replay;
    const targetFov = this.killcam ? KILLCAM_FOV : zooming ? this.zoomFov : this.baseFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-18 * this.frameDt));
      this.camera.updateProjectionMatrix();
    }
    // Scale look sensitivity with the current (lerping) FOV so zoomed aim stays
    // steady, then fold in the ADS multiplier — which eases in as you zoom (1×
    // at hipfire → zoomSensMul at full zoom) so hipfire feel is untouched.
    const fovRatio = this.baseFov > 0 ? this.camera.fov / this.baseFov : 1;
    const zoomT =
      this.baseFov > this.zoomFov
        ? Math.max(0, Math.min(1, (this.baseFov - this.camera.fov) / (this.baseFov - this.zoomFov)))
        : 0;
    // The HUD's scope overlay reads this: an eased out-and-back as the FOV
    // lerps, so the iris opens and closes with the zoom instead of snapping.
    this.zoomT = this.killcam || this.replay || this.spectator ? 0 : zoomT;
    // Scope blend: the sniper in hand (either gun slot, Gun Game tiers
    // included), and never the blade / the frag slot.
    this.scopeT =
      this.zoomT > 0 &&
      (this.activeSlot === 'primary' || this.activeSlot === 'secondary') &&
      this.effectiveWeapon() === 'sniper'
        ? this.zoomT
        : 0;
    this.input.lookScale = fovRatio * (1 + (this.zoomSensMul - 1) * zoomT);
    // Decay weapon feedback — exp easing keyed to real dt so the punch feels the
    // same at 60fps and uncapped (the marketed FPS-uncap would otherwise change
    // recoil/kick feel with framerate). Constants match the old /frame factors.
    const fdt = this.frameDt;
    this.viewKick *= Math.exp(-11.9 * fdt); // ≈ 0.82/frame at 60fps
    if (this.viewmodelGlow) {
      const g = 1 - Math.exp(-11.9 * fdt); // ≈ 0.18/frame approach at 60fps
      // (Inspect holds the coils glowing so the whole gun reads.)
      this.viewmodelGlow.emissiveIntensity += ((this.viewmodelMotion.inspecting ? 2.2 : 0.8) - this.viewmodelGlow.emissiveIntensity) * g;
    }
    // Viewmodel: show while actively playing in first person, OR while watching a
    // player in first-person spectator POV (so you see THEIR gun skin). The
    // motion helper layers bob / look sway / landing dip / dash lean / the
    // two-stage fire kick / zoom tuck / idle breathing on top of the base
    // position + the user's offset (viewmodel-motion.ts; all exp/spring-smoothed
    // on real dt, so the feel is identical at 60fps and uncapped).
    this.applyViewmodelV3();
    // Each weapon draws its own model: swap the viewmodel when the gun in hand
    // changes (slot, loadout or Gun Game tier). One compare per frame; the
    // build only runs on an actual change.
    if (this.viewmodelGun() !== this.vmGun) this.buildViewmodel();
    this.syncHeldWeapon();
    if (this.viewmodelMotion.inspecting !== this.inspectShown) {
      this.inspectShown = this.viewmodelMotion.inspecting;
      this.inspectListener?.(this.inspectShown, this.currentStrangeKills());
    }
    if (this.viewmodel) {
      const specSnap =
        this.spectator && this.spectatedId && !this.freecam ? this.net?.remotes.get(this.spectatedId) : null;
      const specPov = !!specSnap;
      // The Play of the Match shows the star's gun even if a killcam was still
      // up; the third-person killcam hides it. A freshly built gun waits for its
      // shaders (vmWarming) instead of stalling a frame.
      const rp = this.replay;
      // Slots 3-4 show the blade / frag prop instead of the gun.
      const gunSlot = this.activeSlot === 'primary' || this.activeSlot === 'secondary';
      // Scoped: past SCOPE_HIDE_AT the ocular covers the lens, so the model goes
      // away and the HUD's scope is the whole view (it is solid, not see-through).
      this.viewmodel.visible =
        !this.freecam && !this.hideViewmodel && !this.vmWarming && (this.locked || specPov || !!rp) && (!this.killcam || !!rp) && !this.taunt &&
        (gunSlot || specPov || !!rp) && this.scopeT < SCOPE_HIDE_AT;
      if (rp && this.viewmodelRail) {
        // Replay: the star's killstreak drives the gun's sheen as it climbs…
        const n = rp.starStreak;
        if (n !== this.replayVmStreak) {
          this.replayVmStreak = n;
          asV3(this.viewmodelRail).setStreak?.(n);
        }
        // …and the coils recharge from the star's last shot (match time, so
        // slow motion slows the refill too).
        this.viewmodelRail.setCharge(Math.min(1, rp.starSinceShot / RAIL_COOLDOWN));
      }
      // Local first person feeds full movement state; spectator POV gets only the
      // watched player's look (idle + sway); killcam/replay coast to rest.
      const localPov = !this.spectator && !this.killcam && !this.replay;
      const p = this.player;
      const pose = this.viewmodelMotion.update({
        dt: fdt,
        yaw: rp ? rp.camYawNow : specSnap ? specSnap.yaw : p.yaw,
        pitch: rp ? rp.camPitchNow : specSnap ? specSnap.pitch : p.pitch,
        groundSpeed: localPov ? Math.hypot(p.vel.x, p.vel.z) : rp ? rp.starGroundSpeed : 0,
        lateralSpeed: localPov ? p.vel.x * Math.cos(p.yaw) - p.vel.z * Math.sin(p.yaw) : 0,
        grounded: localPov ? p.onGround : true,
        zoom: zoomT,
        reducedEffects: this.reducedEffects,
      });
      if (this.viewmodel.visible) {
        let px = VIEWMODEL_BASE.x + this.viewmodelOffset.x + pose.x;
        let py = VIEWMODEL_BASE.y + this.viewmodelOffset.y + pose.y;
        let pz = VIEWMODEL_BASE.z + this.viewmodelOffset.z + pose.z;
        let rx = pose.rx;
        let ry = pose.ry;
        let rz = pose.rz;
        if (this.scopeT > 0) {
          // Scoped sniper: ease the whole gun onto the eye at an absolute pose
          // (the user's viewmodel offset is left out, so the optic always lands
          // on the camera) and square it up so the scope points down the view.
          // `scopeT` is the eased FOV blend, so this is frame-rate independent.
          const st = this.scopeT;
          px += (SCOPE_POSE.x - px) * st;
          py += (SCOPE_POSE.y - py) * st;
          pz += (SCOPE_POSE.z - pz) * st;
          rx *= 1 - st;
          ry *= 1 - st;
          rz *= 1 - st;
        }
        this.viewmodel.position.set(px, py, pz);
        this.viewmodel.rotation.set(rx, ry, rz);
      }
      // Muzzle bloom: pops on fire, then expands as it dims. Hidden at rest so
      // it costs nothing between shots.
      if (this.viewmodelMuzzle) {
        const m = pose.muzzle;
        const on = m > 0 && this.viewmodel.visible;
        this.viewmodelMuzzle.visible = on;
        if (on) {
          this.viewmodelMuzzle.material.opacity = m;
          this.viewmodelMuzzle.scale.setScalar(1 + (1 - m) * 0.9);
        }
      }
      // Cosmetic landing dip on the camera (≤ 1.5°, zero under reduced effects),
      // added after the aim rotation was set above. The shot direction reads
      // player.pitch/yaw, never the camera, so aim is untouched.
      if (localPov && !this.taunt && pose.camPitch !== 0) this.camera.rotation.x += pose.camPitch;
    }
    this.updateGrenades(performance.now());
    this.updateBurningFlares(performance.now());
    this.updateSmoke(performance.now());
    this.updateRockets(performance.now());
    this.updateReload(performance.now());
    this.updateItemViewmodel(fdt);
    // Track the HRTF audio listener to the (now finalized) camera so spatial
    // sounds — other players' rail fire etc. — pan to where they actually are.
    this.camera.getWorldDirection(this.tmpForward);
    this.audio.setListenerPose(
      this.camera.position.x, this.camera.position.y, this.camera.position.z,
      this.tmpForward.x, this.tmpForward.y, this.tmpForward.z,
      0, 1, 0,
    );
    // Voice chat shares the camera as its listener; each speaker's panner sits
    // at their body (mouth height) so voices pan and fall off with distance.
    this.voice.setListener(
      this.camera.position.x, this.camera.position.y, this.camera.position.z,
      this.tmpForward.x, this.tmpForward.y, this.tmpForward.z,
      0, 1, 0,
    );
    for (const [id, rp] of this.remotePlayers) {
      this.voice.setPeerPosition(
        id,
        rp.group.position.x,
        rp.group.position.y + 1.5,
        rp.group.position.z,
      );
    }
    // Post chain (or direct render when every pass is off / low-spec). The
    // vignette follows reduced-effects each frame; the sun's shadow box is
    // re-centred under the (now finalized) camera inside render().
    this.postFx.muteVignette(this.reducedEffects);
    this.updateNearbyFade();
    if (this.replay) this.hideLiveBodiesForReplay();
    this.syncEnemyOutlines();
    // Phantom: expire / apply other players' cloaks.
    this.syncCloaks();
    // Trapper: mine pulse, arming and triggers.
    this.updateTraps();
    this.gateEnemyPlates();
    this.postFx.render();
    // 8 Eyes: the peripheral views are drawn last, straight over the finished
    // frame (while the enemy plates are still hidden).
    if (
      this.abilityActiveLeft > 0 &&
      this.killcam === null &&
      !this.spectator &&
      !this.replay &&
      characterDef(this.character).ability === 'eightEyes'
    ) {
      this.postFx.renderEyes(this.player.yaw, this.player.pitch);
    }
    for (const g of this.plateHidden) g.visible = true;
    this.plateHidden.length = 0;
    for (const g of this.tauntHidden) g.visible = true;
    this.tauntHidden.length = 0;
    for (const g of this.replayHidden) g.visible = true;
    this.replayHidden.length = 0;
  }

  private handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Re-apply pixelRatio (honoring the quality settings) so moving the window to
    // a different-DPI monitor (or a browser-zoom change) re-sharpens instead of
    // staying at the mount-time DPR (#26j).
    this.applyPixelRatio();
    this.renderer.setSize(w, h, false);
    this.postFx.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private disposeScene() {
    const geometries = new Set<ENG.BufferGeometry>();
    const materials = new Set<ENG.Material>();
    this.scene.traverse((obj) => {
      if (obj.userData.shared) return;
      const mesh = obj as ENG.Mesh & ENG.Line & ENG.Sprite;
      if (mesh.isMesh || mesh.isLine || mesh.isSprite) {
        const geom = (mesh as unknown as { geometry?: ENG.BufferGeometry })
          .geometry;
        if (geom) geometries.add(geom);
        const mat = (mesh as unknown as { material?: ENG.Material | ENG.Material[] })
          .material;
        if (Array.isArray(mat)) mat.forEach((m) => materials.add(m));
        else if (mat) materials.add(mat);
      }
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
  }
}

// Dispose every geometry + material under a group (used when swapping the
// arena mesh on a map change). Map meshes aren't tagged `shared`, so their
// resources are ours to free.
// Registry id of a map (drives the per-map audio: room, surface, ambience).
function mapIdOf(map: ArenaMap): string {
  return sessionMapTheme(map) ?? MAPS.find((m) => m.map === map)?.id ?? map.name.toLowerCase().replace(/\s+/g, '');
}

// A railgun finish's custom-model key ('' = the standard gun).
function gunModelKey(v: unknown): string {
  return !v || v === 'default' || v === 'standard' ? '' : String(v);
}

// Small stable string hash (for picking a per-bot spawn-effect style).
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function disposeGroup(group: ENG.Object3D) {
  const geoms = new Set<ENG.BufferGeometry>();
  const mats = new Set<ENG.Material>();
  group.traverse((obj) => {
    const mesh = obj as ENG.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geoms.add(mesh.geometry);
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
    else if (mat) mats.add(mat);
  });
  geoms.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}
