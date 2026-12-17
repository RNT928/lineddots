export const TICK_HZ = 64;
export const TICK_DT = 1 / TICK_HZ;

export const PLAYER_RADIUS = 0.4;
export const PLAYER_HEIGHT = 1.8;
export const EYE_HEIGHT = 1.6;

// Quake III / Source-flavored. The accel formula is the Q3 standard:
//   accelSpeed = ACCEL * wishspeed * dt    (capped at addSpeed = wishspeed - current)
// so ACCEL is a per-second rate constant. These are tuned for our 64Hz sim:
//   GROUND_ACCEL 14  — ramps to walk speed in ~5 ticks (≈80ms). Snappy
//                      but you can feel the kickoff.
//   AIR_ACCEL    12  — the per-tick air-accel RATE. In Source the rate term
//                      `accel * wishspeed * dt` uses the player's FULL ground
//                      speed (not the cap), so it always saturates the cap in
//                      one tick → air steering is instant + forgiving (the TF2
//                      feel). `accelerate()` now mirrors that: rate uses full
//                      WALK_SPEED, only the BUDGET below is capped. Anything
//                      ≥~8 saturates; 12 is comfy headroom.
//   AIR_WISHSPEED_CAP 1.6 — THE air-control lever: the per-tick per-axis
//                      "veer budget" (velocity component along wishdir is
//                      capped here, never total speed). 1.0 ≈ TF2 Soldier
//                      (0.10·walk); 1.6 (0.16·walk) is noticeably MORE
//                      steerable than TF2 — what the user asked for. Strafe-
//                      jumping still gains unbounded speed by turning.
//   AIR_CONTROL  0.35 — CPM-style magnitude-preserving steering (rotates
//                      velocity toward wishdir without adding speed) so you
//                      can carve a rocket-jump arc by just holding W + mouse,
//                      not only the strafe technique. 0 = off, 0.3 = CPM,
//                      0.35–0.5 = generous. See Player.airControl().
//   STOP_SPEED   3   — matches Q3's 100 ups. Friction transitions
//                      smoothly to a stop instead of sliding forever.
export const WALK_SPEED = 10;
export const GROUND_ACCEL = 14;
export const AIR_ACCEL = 12;
export const AIR_WISHSPEED_CAP = 1.6;
export const AIR_CONTROL = 0.35;
export const FRICTION = 6;
export const STOP_SPEED = 3.0;
export const GRAVITY = 25;
export const JUMP_SPEED = 9;
// Sanity cap so numerical issues / map exploits can't produce runaway
// velocity. Q3 vanilla peaks around 25 m/s with extreme strafe-jumping,
// CPMA can hit 35-40 — 50 gives plenty of headroom.
export const MAX_HORIZONTAL_SPEED = 50;

export const AIR_JUMPS = 1;
export const DASH_SPEED = 22;
export const DASH_DURATION = 0.15;
export const DASH_COOLDOWN = 2.5;

// Ground slide (crouch key while running). A short, low-friction burst that
// CARRIES momentum instead of adding free speed: it tops you up to SLIDE_SPEED
// if you were slower, keeps you faster than that if you were already hauling,
// and bleeds off gently — so a slide is a committed line, not a second dash.
// The heading is locked at the start (no steering) and jumping out of one keeps
// the speed; the slide-hop is the point of the mechanic. Ground only, and the
// collision box does not change, so the server's move validation is untouched.
//   SLIDE_MIN_SPEED 5    — you must already be moving this fast (m/s).
//   SLIDE_SPEED    17    — a fresh slide from a run tops you up to this.
//   SLIDE_MAX_SPEED 22   — hard ceiling (the dash is 22): a slide never
//                          out-runs a dash, it out-LASTS it.
//   SLIDE_DURATION 0.85  — s; releasing crouch ends it early. At this friction
//                          it covers ~11 m — about a third more ground than
//                          running for the same time — and still carries
//                          ~9.5 m/s when it ends, which is what a slide-hop
//                          keeps (the real payoff: low, fast, then airborne).
//   SLIDE_FRICTION 0.7   — per-second decay (ground friction is 6).
//   SLIDE_EYE_DIP  0.45  — camera drop in metres. Visual only.
export const SLIDE_MIN_SPEED = 5;
export const SLIDE_SPEED = 17;
export const SLIDE_MAX_SPEED = 22;
export const SLIDE_BOOST = 1.08;
export const SLIDE_DURATION = 0.85;
export const SLIDE_FRICTION = 0.7;
export const SLIDE_END_SPEED = 4.5;
export const SLIDE_COOLDOWN = 1.1;
export const SLIDE_EYE_DIP = 0.45;

export const WALL_JUMP_NORMAL = 8;
export const WALL_JUMP_UP = 7;
export const WALL_JUMP_GRACE = 0.18;

// Ratz-style "Boost Jump" (right mouse). A damage-free rocket-jump: raycast
// the surface you're aiming at and, if it's within BOOST_RANGE, shove the
// player along that surface's normal. Aim at the floor → launch up; aim at a
// wall → launch off it horizontally; chainable for flying around the map.
//   BOOST_RANGE    4   — must be aiming at a surface within 4m to boost.
//   BOOST_IMPULSE  20  — m/s along the launch dir. ~8m straight up (v²/2g) if
//                        you aim straight down; with forward bias a floor
//                        boost arcs up+forward like a real TF2 rocket jump
//                        (~11m single-RJ is the TF2 reference).
//   BOOST_FORWARD_BIAS 0.5 — blends your look-horizontal into the launch dir,
//                        so a floor boost goes up-AND-forward (distance) like
//                        an at-feet rocket, not a boring straight-up pop. At 0
//                        it's a pure surface-normal repel.
//   BOOST_AIRCTRL_BONUS 0.4 / BOOST_AIRCTRL_TIME 0.4 — for 0.4s after a boost,
//                        the air veer budget gets +0.4 so you can hard-carve
//                        the launch — the Soldier "rocket then steer" window.
//   BOOST_COOLDOWN 0.3 — allows ~3 boosts/sec (fast wall-to-wall chaining)
//                        without letting a click-spam stack impulses to orbit.
export const BOOST_RANGE = 4;
export const BOOST_IMPULSE = 20;
export const BOOST_FORWARD_BIAS = 0.5;
export const BOOST_AIRCTRL_BONUS = 0.4;
export const BOOST_AIRCTRL_TIME = 0.4;
export const BOOST_COOLDOWN = 0.3;

export const RAIL_COOLDOWN = 1.2;


// Longer than a stock hitscan flash so the beam lingers and "reveals
// positions" Quake/ratz-style — the trail is the primary shot indicator.
export const RAIL_BEAM_DURATION = 0.9;
export const RAIL_RANGE = 200;
// Rail trail geometry (Q3 CG_RailTrail: a bright solid core + a colored
// helix spiralling around it). Scaled to our metric world.
export const RAIL_CORE_RADIUS = 0.035; // solid inner beam thickness
export const RAIL_GLOW_RADIUS = 0.11; // soft additive glow around the core
export const RAIL_HELIX_RADIUS = 0.17; // spiral offset from the axis
export const RAIL_HELIX_TURN_LEN = 0.7; // metres of beam per full spiral turn
export const RAIL_CORE_COLOR = 0xd6f4ff; // near-white cyan core
export const RAIL_HELIX_COLOR = 0x37a6ff; // blue spiral

// ── Weapons & health ────────────────────────────────────────────────────────
// Every weapon is hitscan. Damage is applied server-authoritatively online and
// locally vs bots; a player dies at 0 HP (no regen). The railgun is no longer a
// guaranteed kill — a body shot leaves a target at 20, a headshot kills.
export const PLAYER_MAX_HP = 100;
// The loadout has four slots: two guns (primary/secondary), a melee blade and a
// thrown frag. Guns + blade are hitscan (same Railgun code path, different
// table stats); the frag is a projectile resolved by the shared sim in
// game/grenade.ts. `WeaponId` is anything the shot message can name.
// The two gun slots own different arsenals: the primary is a main weapon, the
// secondary is always a sidearm. Keeping the pools apart means a loadout is
// always legal, with no duplicate-swap juggling.
export type PrimaryGunId = 'rail' | 'rifle' | 'shotgun' | 'sniper' | 'rpg' | 'gl';
export type SecondaryGunId = 'handgun' | 'revolver' | 'uzi' | 'flare';
export type GunId = PrimaryGunId | SecondaryGunId;
// Slot 3 is a melee weapon: the blade (balanced), the katana (a timed parry
// that deflects a frontal shot) or the riot shield (a held block that breaks).
export type MeleeId = 'blade' | 'katana' | 'shield';
// Slot 4 is one utility: damage (frag), healing (medkit) or area denial
// (flashbang, smoke). All four are throwable or usable from the same slot.
export type UtilityId = 'frag' | 'medkit' | 'flash' | 'smoke';
export type WeaponId = GunId | MeleeId;
export type ItemId = MeleeId | UtilityId;
export type LoadoutSlot = 'primary' | 'secondary' | 'melee' | 'utility';
// (Named GunLoadout: the economy already owns `Loadout` for equipped cosmetics.)
export type GunLoadout = {
  primary: PrimaryGunId;
  secondary: SecondaryGunId;
  melee: MeleeId;
  utility: UtilityId;
};
export type WeaponStats = {
  id: WeaponId;
  name: string;
  damage: number;
  headshotDamage: number;
  cooldown: number;
  range: number;
  // Hold-to-fire (the weapon's cooldown paces it). Everything else is one shot
  // per click.
  auto?: boolean;
  // Magazine: rounds per mag and the reload time in seconds. The cooldown still
  // paces single shots; a mag is what forces you to stop and reload.
  mag: number;
  reload: number;
};
export const LOADOUT_SLOTS: readonly LoadoutSlot[] = ['primary', 'secondary', 'melee', 'utility'];
export const SLOT_LABEL: Record<LoadoutSlot, string> = {
  primary: 'Primary',
  secondary: 'Secondary',
  melee: 'Melee',
  utility: 'Utility',
};
// ── RPG rocket ──────────────────────────────────────────────────────────────
// The one projectile gun: a slow, visible rocket flying straight along the aim
// ray, exploding where it lands. Damage is radial with falloff (like the frag),
// so the blast point is resolved from validated shot inputs, never named by the
// client. Both ends share these numbers.
export const ROCKET_SPEED = 60; // m/s
export const ROCKET_RADIUS = 3.2; // m
export const ROCKET_MAX_DAMAGE = 110; // at the centre
export const ROCKET_MIN_DAMAGE = 35; // at the rim

// ── Grenade launcher ────────────────────────────────────────────────────────
// A lobbed 40 mm round: slower than the rocket and fired in an arc, so it goes
// over cover and lands behind it. The flight is the SAME shared simulation the
// frag uses (game/grenade.ts), so the server derives the blast point from the
// validated origin + aim and the client never names it.
//   GL_SPEED    — muzzle speed along the aim (m/s, gravity does the rest).
//   GL_FUSE_S   — when the round bursts, in seconds from the shot.
export const GL_SPEED = 26;
export const GL_FUSE_S = 1.1;
export const GL_RADIUS = 3.6; // m
export const GL_MAX_DAMAGE = 100; // at the centre
export const GL_MIN_DAMAGE = 30; // at the rim

// ── Flare gun ───────────────────────────────────────────────────────────────
// A sidearm that lobs a bright, slow-burning flare on the SAME arc simulation
// the launcher uses (game/grenade.ts). It marks and chips rather than kills: a
// small burst with low damage. The server derives the burst point from the
// validated shot, exactly as it does for a launcher round.
export const FLARE_SPEED = 30; // m/s along the aim
export const FLARE_FUSE_S = 1.0;
export const FLARE_RADIUS = 1.8; // m
export const FLARE_MAX_DAMAGE = 30; // at the centre
export const FLARE_MIN_DAMAGE = 8; // at the rim
// How long the flare keeps burning where it lands, in seconds. The burn is
// visual only: the damage is the burst.
export const FLARE_BURN_S = 6;

// The two guns that fire a lobbed round on the shared frag arc. One map keeps
// the client's fire code and the server's blast resolution on the same numbers;
// the stats table's `damage` is the burst's centre value.
export type LobbedGunId = 'gl' | 'flare';
export type LobbedSpec = {
  speed: number; // muzzle speed along the aim (m/s)
  fuseS: number; // seconds from the shot to the burst
  radius: number; // burst radius (m)
  maxDamage: number; // at the centre
  minDamage: number; // at the rim
};
export function lobbedSpec(w: WeaponId): LobbedSpec | null {
  if (w === 'gl') {
    return { speed: GL_SPEED, fuseS: GL_FUSE_S, radius: GL_RADIUS, maxDamage: GL_MAX_DAMAGE, minDamage: GL_MIN_DAMAGE };
  }
  if (w === 'flare') {
    return { speed: FLARE_SPEED, fuseS: FLARE_FUSE_S, radius: FLARE_RADIUS, maxDamage: FLARE_MAX_DAMAGE, minDamage: FLARE_MIN_DAMAGE };
  }
  return null;
}
export function isLobbedGun(w: WeaponId): w is LobbedGunId {
  return w === 'gl' || w === 'flare';
}
export const PRIMARY_GUNS: readonly PrimaryGunId[] = ['rail', 'rifle', 'shotgun', 'sniper', 'rpg', 'gl'];
export const SECONDARY_GUNS: readonly SecondaryGunId[] = ['handgun', 'revolver', 'uzi', 'flare'];
export const GUN_ORDER: readonly GunId[] = [...PRIMARY_GUNS, ...SECONDARY_GUNS];
export const MELEE_IDS: readonly MeleeId[] = ['blade', 'katana', 'shield'];
export const UTILITY_IDS: readonly UtilityId[] = ['frag', 'medkit', 'flash', 'smoke'];
// Legacy alias: the gun-game ladder and older callers read WEAPON_ORDER.
export const WEAPON_ORDER: readonly GunId[] = GUN_ORDER;
export const DEFAULT_LOADOUT: GunLoadout = {
  primary: 'rail',
  secondary: 'handgun',
  melee: 'blade',
  utility: 'frag',
};
// The slot-3 and slot-4 choices, with the one line each picker tile shows.
export const MELEE_INFO: Record<MeleeId, { name: string; blurb: string }> = {
  blade: { name: 'Blade', blurb: 'Balanced swing' },
  katana: { name: 'Katana', blurb: 'Parry — hold the guard key' },
  shield: { name: 'Riot Shield', blurb: 'Block — hold the guard key' },
};
export const UTILITY_INFO: Record<UtilityId, { name: string; blurb: string }> = {
  frag: { name: 'Frag', blurb: 'Damage blast' },
  medkit: { name: 'Med Kit', blurb: 'Heal yourself' },
  flash: { name: 'Flashbang', blurb: 'Blind enemies' },
  smoke: { name: 'Smoke', blurb: 'Break sight lines' },
};
export const WEAPONS: Record<WeaponId, WeaponStats> = {
  rail: { id: 'rail', name: 'Railgun', damage: 80, headshotDamage: 150, cooldown: RAIL_COOLDOWN, range: RAIL_RANGE, mag: 5, reload: 1.9 },
  rifle: { id: 'rifle', name: 'Pulse Rifle', damage: 18, headshotDamage: 27, cooldown: 0.12, range: 120, auto: true, mag: 30, reload: 1.7 },
  // Per pellet: a full close-range blast is 7 × 15 = 105 body / 126 head.
  shotgun: { id: 'shotgun', name: 'Shotgun', damage: 15, headshotDamage: 18, cooldown: 0.9, range: 40, mag: 6, reload: 2.2 },
  // A scoped one-shot rifle: heavy single hits, a long reach and a slow bolt.
  // A body shot leaves a target at 8 HP (clean up with the sidearm).
  sniper: { id: 'sniper', name: 'Sniper', damage: 92, headshotDamage: 150, cooldown: 1.5, range: RAIL_RANGE, mag: 5, reload: 2.3 },
  // A slow rocket with a radial blast (game/rocket constants below). The table's
  // damage is the blast's centre value; the server applies falloff.
  rpg: { id: 'rpg', name: 'RPG', damage: ROCKET_MAX_DAMAGE, headshotDamage: ROCKET_MAX_DAMAGE, cooldown: 1.4, range: 140, mag: 2, reload: 2.6 },
  // The launcher lobs a grenade on an arc (game/grenade.ts). The table damage
  // is the blast's centre value; the server applies the falloff.
  gl: { id: 'gl', name: 'Grenade Launcher', damage: GL_MAX_DAMAGE, headshotDamage: GL_MAX_DAMAGE, cooldown: 1.0, range: 100, mag: 4, reload: 2.4 },
  // Sidearms: the handgun is fast and forgiving, the revolver hits like a truck.
  handgun: { id: 'handgun', name: 'Handgun', damage: 26, headshotDamage: 40, cooldown: 0.26, range: 90, mag: 12, reload: 1.2 },
  revolver: { id: 'revolver', name: 'Revolver', damage: 55, headshotDamage: 95, cooldown: 0.8, range: 110, mag: 6, reload: 1.8 },
  // Uzi: the spray sidearm. A weak, fast stream that wins a close fight and
  // loses one past mid; 32 rounds is a whole engagement, then a reload.
  uzi: { id: 'uzi', name: 'Uzi', damage: 12, headshotDamage: 18, cooldown: 0.075, range: 60, auto: true, mag: 32, reload: 1.6 },
  // Flare gun: a lobbed burning marker (see FLARE_* above). The table's damage
  // is the burst's centre value; the server applies the falloff.
  flare: { id: 'flare', name: 'Flare Gun', damage: FLARE_MAX_DAMAGE, headshotDamage: FLARE_MAX_DAMAGE, cooldown: 1.0, range: 70, mag: 3, reload: 2.0 },
  // Melee: a short, hard-hitting swing. Range is eye-to-hitbox, so you have to
  // close the distance; a hit is a hit (no headshot bonus).
  // The blade has no magazine (the fields are unused; melee never spends a round).
  blade: { id: 'blade', name: 'Blade', damage: 55, headshotDamage: 55, cooldown: 0.65, range: 2.6, mag: 1, reload: 0 },
  // Katana: a little more reach, a little less damage. Holding the guard key
  // deflects frontal shots while held; each deflect costs a short recovery.
  katana: { id: 'katana', name: 'Katana', damage: 48, headshotDamage: 48, cooldown: 0.7, range: 3.0, mag: 1, reload: 0 },
  // Riot shield: a short bash, and a held block that eats SHIELD_BREAK_HITS
  // frontal shots before it breaks for the rest of the life.
  shield: { id: 'shield', name: 'Riot Shield', damage: 30, headshotDamage: 30, cooldown: 1.0, range: 2.2, mag: 1, reload: 0 },
};

// ── Frag (utility) ──────────────────────────────────────────────────────────
// A thrown frag: fixed throw speed, a fuse, and a radial blast. The arc is a
// deterministic function of (origin, direction) shared by the client and the
// server (game/grenade.ts), so no blast position ever comes from the client.
export const FRAG_FUSE_S = 2.1;
export const FRAG_THROW_SPEED = 21; // m/s along the aim ray
export const FRAG_RADIUS = 4.5; // m
export const FRAG_MAX_DAMAGE = 90; // at the centre
export const FRAG_MIN_DAMAGE = 25; // at the rim
export const FRAG_RECHARGE_S = 14; // seconds to get another frag

// ── Slot 3 guard (katana parry / riot-shield block) ─────────────────────────
// Hold RMB with slot 3 out to guard instead of using the character ability. A
// guard only stops damage from the FRONT cone, and only from shots: a frag
// blast still hurts. The katana parries while the guard is held (each deflect
// costs a recovery), the shield blocks with a durability (a resource).
//   GUARD_CONE_DEG    — half-angle of the frontal cone a guard covers.
//   KATANA_PARRY_GAP_MS — the recovery after a parry before the next can land.
//   SHIELD_BREAK_HITS — blocked shots the shield survives before it breaks.
export const GUARD_CONE_DEG = 60;
export const KATANA_PARRY_GAP_MS = 240;
export const SHIELD_BREAK_HITS = 5;

// ── Slot 4 utilities ────────────────────────────────────────────────────────
// One utility is equipped and throws/uses like the frag always has. Flash and
// smoke are thrown on the same deterministic arc as the frag; the server owns
// where they land and tells every client (no client-named blast position).
//   MEDKIT_HEAL       — HP restored per use (never past PLAYER_MAX_HP).
//   MEDKIT_RECHARGE_S — seconds until another medkit is available.
//   FLASH_FUSE_S / FLASH_RADIUS / FLASH_BLIND_S — pop, reach, white-out time
//     for a target looking at it (a target turned away loses the effect fast).
//   SMOKE_FUSE_S / SMOKE_RADIUS / SMOKE_DURATION_S — the cloud's size and life.
export const MEDKIT_HEAL = 55;
export const MEDKIT_RECHARGE_S = 22;
export const FLASH_FUSE_S = 1.4;
export const FLASH_RADIUS = 9;
export const FLASH_BLIND_S = 2.0;
export const SMOKE_FUSE_S = 1.2;
export const SMOKE_RADIUS = 4.2;
export const SMOKE_DURATION_S = 12;

export function primaryGunById(v: unknown): PrimaryGunId {
  return v === 'rifle' || v === 'shotgun' || v === 'sniper' || v === 'rpg' || v === 'gl' ? v : 'rail';
}

export function secondaryGunById(v: unknown): SecondaryGunId {
  return v === 'revolver' || v === 'uzi' || v === 'flare' ? v : 'handgun';
}

export function gunById(v: unknown): GunId {
  if (v === 'handgun' || v === 'revolver' || v === 'uzi' || v === 'flare') return v;
  return primaryGunById(v);
}

// Each slot only accepts an item from its own pool, so an old save or a hand-
// edited picker can never put a sidearm in the primary (or vice versa).
export function normalizeLoadout(
  primary: unknown,
  secondary: unknown,
  melee: unknown = 'blade',
  utility: unknown = 'frag',
): GunLoadout {
  return {
    primary: primaryGunById(primary),
    secondary: secondaryGunById(secondary),
    melee: meleeById(melee),
    utility: utilityById(utility),
  };
}

export function loadoutSlotWeapon(loadout: GunLoadout, slot: LoadoutSlot): WeaponId {
  if (slot === 'melee') return loadout.melee;
  return slot === 'secondary' ? loadout.secondary : loadout.primary;
}

// Shotgun spread. The pattern is deterministic and shared by the client (beam
// visuals + bot prediction) and the server (authoritative damage), so every
// pellet is resolved against the same cone. Offsets are in tangent-space units;
// SHOTGUN_SPREAD is the outer radius at 1m.
export const SHOTGUN_SPREAD = 0.045;
const SHOTGUN_PATTERN: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0.5, 0.866],
  [-0.5, 0.866],
  [0.5, -0.866],
  [-0.5, -0.866],
];

export function shotgunDirections(dir: { x: number; y: number; z: number }): { x: number; y: number; z: number }[] {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (!(len > 1e-6)) return [{ x: dir.x, y: dir.y, z: dir.z }];
  const dx = dir.x / len;
  const dy = dir.y / len;
  const dz = dir.z / len;
  // Build a stable basis. Use world X as the reference when aiming straight up
  // or down so the cross product never collapses.
  const ax = Math.abs(dy) > 0.99 ? 1 : 0;
  const ay = Math.abs(dy) > 0.99 ? 0 : 1;
  let rx = dy * 0 - dz * ay;
  let ry = dz * ax - dx * 0;
  let rz = dx * ay - dy * ax;
  const rl = Math.hypot(rx, ry, rz);
  rx /= rl;
  ry /= rl;
  rz /= rl;
  const ux = ry * dz - rz * dy;
  const uy = rz * dx - rx * dz;
  const uz = rx * dy - ry * dx;
  return SHOTGUN_PATTERN.map(([u, v]) => {
    const x = dx + (rx * u + ux * v) * SHOTGUN_SPREAD;
    const y = dy + (ry * u + uy * v) * SHOTGUN_SPREAD;
    const z = dz + (rz * u + uz * v) * SHOTGUN_SPREAD;
    const l = Math.hypot(x, y, z);
    return { x: x / l, y: y / l, z: z / l };
  });
}
export function weaponById(v: unknown): WeaponId {
  if (v === 'blade' || v === 'katana' || v === 'shield') return v;
  return gunById(v);
}
export function meleeById(v: unknown): MeleeId {
  return v === 'katana' || v === 'shield' ? v : 'blade';
}
export function utilityById(v: unknown): UtilityId {
  return v === 'medkit' || v === 'flash' || v === 'smoke' ? v : 'frag';
}
// Every melee id is a WeaponId (they swing through the same hitscan path).
export function isMeleeWeapon(w: WeaponId): w is MeleeId {
  return w === 'blade' || w === 'katana' || w === 'shield';
}
// Kills that never touch the accuracy counters: melee swings and thrown blasts.
export function countsAccuracy(w: WeaponId): boolean {
  return !isMeleeWeapon(w);
}
// Gun Game ladder: the weapon each tier uses (0 = start). Reaching
// GUN_GAME_TIERS wins; tiers climb rifle → shotgun → rail.
export function gunGameWeapon(tier: number): WeaponId {
  if (tier >= 8) return 'rail';
  if (tier >= 4) return 'shotgun';
  return 'rifle';
}

export const MOUSE_SENS = 0.0022;
export const PITCH_LIMIT = Math.PI / 2 - 0.01;
export const FOV_DEG = 90;

// Bots
export const NUM_BOTS = 4;
export const BOT_RADIUS = 0.45;
export const BOT_HEIGHT = 1.8;
export const BOT_EYE_FRAC = 0.85; // bot "eye" height as a fraction of BOT_HEIGHT
export const BOT_HEADSHOT_THRESHOLD = 0.72; // fraction of height above which a hit counts as headshot
export const BOT_RESPAWN_DELAY = 1.5;
// Spawn grace after a bot respawns — the same window a player gets
// (LOCAL_RESPAWN_INVULN_SEC). Firing drops it, like the online player rule.
export const BOT_SPAWN_INVULN_SEC = 1.5;

// Bot AI. Per-difficulty knobs that scale how dangerous — and how human — a
// bot feels (bot-brain.ts). Bots only know what they perceive: they see inside
// a view cone with line of sight, hear gunfire and nearby footsteps, remember
// lost enemies for a while, and — with `tactics` — know the map: power
// positions, where an enemy will respawn, pre-aiming the angle they expect you
// from. Their crosshair is a smoothed angle chasing a *perceived* target that
// trails the truth by `trackLag` (minus what they `lead`), so hits come out of
// how well they actually track you — strafing beats a weak bot, not dice.
//   sightRange  — how far they can spot + engage a target (m)
//   fov         — half-angle of the view cone they notice things in (rad)
//   nearSense   — within this range you're noticed from any direction (m)
//   reaction    — first sighting → starting to aim (s, ±25%)
//   hearing     — gunfire is heard within this radius (m)
//   memory      — how long a lost enemy stays "known" and hunted (s)
//   aimTime     — crosshair smoothing time (s); lower = snappier flicks
//   aimSpeed    — max crosshair speed (rad/s)
//   trackLag    — perception lag on a moving target (s): trails by ≈ v·lag
//   lead        — 0..1 share of that lag they compensate for by leading
//   aimNoise    — steady crosshair wobble, 1σ (rad); more while moving/airborne
//   flickErr    — fraction of a flick's angle they over/undershoot, then correct
//   fireTol     — slack around the target they accept before clicking (m)
//   clickDelay  — on-target → trigger pull (s, min/max)
//   patience    — how long they wait for a clean shot before firing anyway (s)
//   fireCooldown— seconds between a bot's shots (>= RAIL_COOLDOWN 1.2)
//   moveSpeed   — travel speed (m/s)
//   strafeSpeed — speed while fighting (m/s)
//   juke        — seconds between strafe reversals (min/max)
//   tactics     — 0..1 map knowledge: power positions, spawn reads, pre-aim,
//                 taking high ground mid-fight
export type BotDifficulty = 'easy' | 'medium' | 'hard';
export type BotSkill = {
  sightRange: number;
  fov: number;
  nearSense: number;
  reaction: number;
  hearing: number;
  memory: number;
  aimTime: number;
  aimSpeed: number;
  trackLag: number;
  lead: number;
  aimNoise: number;
  flickErr: number;
  fireTol: number;
  clickDelay: readonly [number, number];
  patience: number;
  fireCooldown: number;
  moveSpeed: number;
  strafeSpeed: number;
  juke: readonly [number, number];
  tactics: number;
};
export const BOT_DIFFICULTY: Record<BotDifficulty, BotSkill> = {
  // Easy: a real beginner — narrow attention, slow reactions, a tracker that
  // trails anything moving, loose trigger discipline. Wanders the map.
  easy: {
    sightRange: 40, fov: 0.9, nearSense: 3, reaction: 0.55, hearing: 24, memory: 3,
    aimTime: 0.2, aimSpeed: 8, trackLag: 0.3, lead: 0, aimNoise: 0.034, flickErr: 0.28,
    fireTol: 0.5, clickDelay: [0.12, 0.3], patience: 0.5, fireCooldown: 2.2,
    moveSpeed: 6.5, strafeSpeed: 5, juke: [1.2, 2.8], tactics: 0.1,
  },
  // Medium: a decent regular — tracks well, leads a little, hunts sounds,
  // sometimes reads spawns and holds good ground.
  medium: {
    sightRange: 58, fov: 1.1, nearSense: 5, reaction: 0.34, hearing: 42, memory: 6,
    aimTime: 0.14, aimSpeed: 12, trackLag: 0.2, lead: 0.15, aimNoise: 0.019, flickErr: 0.16,
    fireTol: 0.22, clickDelay: [0.06, 0.16], patience: 0.9, fireCooldown: 1.7,
    moveSpeed: 8, strafeSpeed: 6.5, juke: [0.6, 1.6], tactics: 0.5,
  },
  // Hard: a strong player, not an aimbot — quick but human reactions, leads
  // strafes, patient trigger, and plays the map (spawns, power spots, pre-aim).
  // Good movement still beats its tracking. (Also the weekly-challenge opponent.)
  hard: {
    sightRange: 76, fov: 1.3, nearSense: 7, reaction: 0.25, hearing: 62, memory: 9,
    aimTime: 0.1, aimSpeed: 16, trackLag: 0.15, lead: 0.3, aimNoise: 0.012, flickErr: 0.1,
    fireTol: 0.1, clickDelay: [0.03, 0.09], patience: 1.3, fireCooldown: 1.4,
    moveSpeed: 9, strafeSpeed: 7.5, juke: [0.35, 1.1], tactics: 0.9,
  },
};
export const DEFAULT_BOT_DIFFICULTY: BotDifficulty = 'medium';

// Match config
export const MAX_PLAYERS = 8; // total slots (you + bots) in a match
export const MATCH_FRAG_LIMIT = 25; // FFA: first to this many frags ends the match
export const LOCAL_RESPAWN_INVULN_SEC = 1.5; // grace after you respawn vs bots
export const LOCAL_WARMUP_SEC = 3; // offline pre-match countdown (no fragging yet)

// ── Game modes ─────────────────────────────────────────────────────────────
// Shared client+server. FFA is the original mode; duel + tdm build on the same
// room/snapshot machinery (see server/lined-game.ts).
export type GameMode = 'ffa' | 'duel' | 'tdm' | 'ctf' | 'lms' | 'gungame' | 'bomb';
export const DEFAULT_GAME_MODE: GameMode = 'ffa';
// `onlineOnly` modes need the authoritative game server (they use rules and
// world state the offline bot game does not implement), so Solo vs Bots hides
// them while online create/quick-match offers them.
export const GAME_MODES: ReadonlyArray<{
  id: GameMode;
  label: string;
  blurb: string;
  onlineOnly?: boolean;
  // soloOnly modes play against bots and need the local world state (bomb
  // sites, spike logic), so the online create/quick-match UI leaves them out.
  soloOnly?: boolean;
}> = [
  { id: 'ffa', label: 'Free-for-all', blurb: 'Everyone for themselves — first to the frag limit.' },
  { id: 'duel', label: 'Duel (1v1)', blurb: 'One on one — first to the frag limit.' },
  { id: 'tdm', label: 'Team Deathmatch', blurb: 'Red vs Blue — first team to the frag limit.' },
  { id: 'ctf', label: 'Capture the Flag', blurb: 'Steal the enemy flag and run it home — first to 3 captures.', onlineOnly: true },
  { id: 'lms', label: 'Last Man Standing', blurb: 'No respawns. Win the round by being the last player alive.', onlineOnly: true },
  { id: 'gungame', label: 'Gun Game', blurb: 'Every frag climbs a gun tier — first to the top tier wins.', onlineOnly: true },
  { id: 'bomb', label: 'Bomb Defusal', blurb: '5v5 spike rounds — plant, defend or defuse. First to 4 rounds.', soloOnly: true },
];

// ── CTF / Last Man Standing / Gun Game ──────────────────────────────────────
export const CTF_CAPTURES_TO_WIN = 3;
// Reach a flag this far (horizontal metres) to pick it up, return it, or capture.
export const CTF_FLAG_RADIUS = 2.4;
// Gun Game: every frag advances the killer one tier; reaching this tier wins.
// In a one-shot railgun game the ladder is the gun's visual tier (no stat
// advantage) — the mode is about the climb, not a different weapon.
export const GUN_GAME_TIERS = 10;

// Duel (casual + ranked share one format): a single continuous 1v1 race to the
// frag limit — no rounds, no between-round pauses (anti-camp spawns do the rest).
// Casual ends in the usual end-of-match map vote; ranked ends in an Elo update +
// room dissolve (server/lined-game.ts). Two constants so they can diverge.
export const DUEL_FRAG_LIMIT = 15; // casual 1v1 target
export const RANKED_DUEL_FRAG_LIMIT = 15; // ranked 1v1 target (login-only)

// Weekly Challenge: a solo SPEEDRUN — an 8-player FFA (you + 7 EASY bots) race to
// WEEKLY_CHALLENGE_FRAG_LIMIT on a fixed arena. You "win" by reaching the cap
// before any bot; your score is then how FAST you did it. If a bot beats you to
// the cap you "lose" and your score is your total kills instead. Its own weekly
// leaderboard (fastest win first, then most kills among non-winners); never
// touches career K/D. Every run is the same map/bots/cap so they're comparable,
// and the whole run is recorded to a rewatchable replay (anti-cheat + flexing).
export const WEEKLY_CHALLENGE_MAP = 'causeway';
export const WEEKLY_CHALLENGE_BOTS = 7; // you + 7 bots = 8-player FFA
export const WEEKLY_CHALLENGE_DIFFICULTY: BotDifficulty = 'easy';
export const WEEKLY_CHALLENGE_MODE: GameMode = 'ffa';
export const WEEKLY_CHALLENGE_FRAG_LIMIT = 20; // first to this many frags ends the run

// Ranked Elo tiers (purely cosmetic — there is NO rating gate to play ranked).
// Shared client+server so the ladder, the playercard, and the dynamic rank title
// all label a rating the same way. Ordered high→low; the first whose `min` you
// meet is your tier. Base rating is 1000 (see server RANKED_BASE_RATING).
export type RankedTier = { name: string; min: number; color: string };
export const RANKED_TIERS: ReadonlyArray<RankedTier> = [
  { name: 'Grandmaster', min: 2000, color: '#f0abfc' },
  { name: 'Master', min: 1800, color: '#c4b5fd' },
  { name: 'Diamond', min: 1600, color: '#67e8f9' },
  { name: 'Platinum', min: 1400, color: '#5eead4' },
  { name: 'Gold', min: 1200, color: '#fbbf24' },
  { name: 'Silver', min: 1000, color: '#cbd5e1' },
  { name: 'Bronze', min: 0, color: '#d6a06a' },
];
export function rankedTier(rating: number): RankedTier {
  return RANKED_TIERS.find((t) => rating >= t.min) ?? RANKED_TIERS[RANKED_TIERS.length - 1];
}
export function rankedTierName(rating: number): string {
  return rankedTier(rating).name;
}

// ── Ranked seasons ─────────────────────────────────────────────────────────
// The competitive ladder resets on a fixed, time-based cadence (independent of
// the cosmetic "Season 0 — Origins" item sets in src/game/items): every
// RANKED_SEASON_LENGTH_MS the season index ticks and the seasonal board starts
// clean at the base rating, so a newcomer climbs from the same floor as a
// veteran. Career (all-time) Elo is kept, and the previous season's final rows
// stay readable as history. Shared client+server so the lobby, the ladder and
// the result overlay label the same season.
// Season 1 starts Monday 2026-01-05 00:00 UTC and each lasts 8 UTC weeks.
export const RANKED_SEASON_LENGTH_MS = 56 * 24 * 60 * 60_000;
export const RANKED_SEASON_EPOCH_MS = Date.UTC(2026, 0, 5);
export type RankedSeasonInfo = { index: number; startsAt: number; endsAt: number };
export function rankedSeasonIndex(now: number = Date.now()): number {
  return Math.max(1, Math.floor((now - RANKED_SEASON_EPOCH_MS) / RANKED_SEASON_LENGTH_MS) + 1);
}
export function rankedSeasonBounds(now: number = Date.now()): RankedSeasonInfo {
  const index = rankedSeasonIndex(now);
  const startsAt = RANKED_SEASON_EPOCH_MS + (index - 1) * RANKED_SEASON_LENGTH_MS;
  return { index, startsAt, endsAt: startsAt + RANKED_SEASON_LENGTH_MS };
}
// The season's storage key (`s6`). Season rows are keyed by it, so a rollover is
// simply a new key — no scheduled job and no destructive reset.
export function rankedSeasonKey(index: number = rankedSeasonIndex()): string {
  return `s${index}`;
}

// TDM: two teams; first team to TDM_FRAG_LIMIT total frags wins.
export const TDM_FRAG_LIMIT = 40;
export const TEAM_COUNT = 2;
export const TEAM_NAMES = ['Red', 'Blue'] as const;
export const TEAM_COLORS = ['#ff5a5a', '#5a9bff'] as const; // index 0 = red, 1 = blue
// Highlight a friendly teammate this color in TDM (foes use their team color).
export const TDM_FRIEND_COLOR = '#43d17a';

// Total slot capacity for a room of the given mode.
export function modeCapacity(mode: GameMode): number {
  if (mode === 'duel') return 2;
  if (mode === 'bomb') return 10; // 5v5
  return MAX_PLAYERS;
}

// Screen shake (camera positional jitter, metres). Decays per render frame.
export const SHAKE_FIRE = 0.025; // recoil kick on firing the rail
export const SHAKE_KILL = 0.05; // crisp confirming kick when you land a kill
export const SHAKE_DEATH = 0.12; // big jolt when you die
export const SHAKE_MAX = 0.22;

// Full-screen kill-confirmation flash (edge vignette pulse).
export const KILL_FLASH_DURATION_SEC = 0.4;

// Medals
export const MULTIKILL_WINDOW_SEC = 3.5;

// HUD timing
export const BANNER_DURATION_SEC = 2.4;
export const TOAST_DURATION_SEC = 2.6;
export const TOAST_FADE_SEC = 0.35;
export const KILLFEED_DURATION_SEC = 5.0;
export const MAX_KILLFEED_ENTRIES = 6;
export const MAX_TOASTS = 4;
export const HIT_MARKER_DURATION_SEC = 0.32;
export const HIT_MARKER_KILL_DURATION_SEC = 0.55;
export const HIT_DAMAGE_DURATION_SEC = 0.85;
// How long the counter keeps adding hits on the same target before it resets.
export const HIT_DAMAGE_STACK_SEC = 2.0;
export const KILL_CONFIRM_DURATION_SEC = 1.6;
export const KILLCAM_DURATION_SEC = 2.4;

// Settings defaults (user-tunable)
// Sensitivity uses the Source/CS2 convention so the number is portable: a
// "sensitivity" of N rotates N · M_YAW_DEG degrees of yaw per mouse count.
// Internal radians/count = sens · M_YAW_DEG · π/180. DPI only feeds the cm/360
// readout (feel = sens × m_yaw, DPI-independent).
export const M_YAW_DEG = 0.022;
export const DEFAULT_SENSITIVITY = 2.5;
export const MIN_SENSITIVITY = 0.1;
export const MAX_SENSITIVITY = 20; // twice the old ceiling, so very high-sens players fit
export const SENSITIVITY_STEP = 0.01;
export const DEFAULT_DPI = 800;
export const MIN_DPI = 100;
export const MAX_DPI = 36000;
export const DEFAULT_VERT_SCALE = 1.0; // pitch multiplier
export const MIN_VERT_SCALE = 0.3;
export const MAX_VERT_SCALE = 2.0;
export const DEFAULT_RAW_INPUT = true; // pointer-lock unadjustedMovement (no OS accel)
// Per-event glitch guard. Expressed as a MAX ROTATION (degrees) rather than raw
// counts/px so it is sensitivity-independent: a low cm/360 player legitimately
// produces tens of thousands of counts per flick, while a cursor-warp / driver
// spike implies an impossible rotation. Generous (3 full turns) so no human
// flick — even one coalesced into a single event during a frame hitch — is ever
// dropped; only degenerate (NaN/Infinity/warp) deltas are.
export const MAX_LOOK_DELTA_DEG = 1080;
export const DEFAULT_FOV = 90;
export const DEFAULT_VOLUME = 0.7;
export const MIN_FOV = 60;
export const MAX_FOV = 110;

// Zoom (hold a bind to narrow FOV for long-range rail shots). Sensitivity is
// scaled by currentFov/baseFov while zoomed so the feel stays consistent.
export const DEFAULT_ZOOM_FOV = 55;
export const MIN_ZOOM_FOV = 20;
export const MAX_ZOOM_FOV = 85;

// First-person railgun viewmodel. Base position sits the gun low and slightly
// to the right so its side profile reads and the crosshair / centre of the
// screen stays clear; the user offsets are added on top. VIEWMODEL_SCALE keeps
// the (third-person-sized) model from overflowing the view up close.
export const VIEWMODEL_BASE = { x: 0.12, y: -0.31, z: -0.5 } as const;
export const VIEWMODEL_SCALE = 0.8;
export const DEFAULT_VIEWMODEL_OFFSET = { x: 0, y: 0, z: 0 } as const;
export const MIN_VIEWMODEL_OFFSET = -0.5;
export const MAX_VIEWMODEL_OFFSET = 0.5;

// Scoped sniper pose. The rifle rides up to the eye so its optic is actually in
// front of the camera: the model-space eyepiece of the sniper's scope
// (gun/weapon-models.ts `sniper`: y 0.158, z 0.167) lands on the camera's
// centreline at SCOPE_EYE_Z, which is how SCOPE_POSE is derived. The viewmodel
// hides past SCOPE_HIDE_AT, where the ocular covers the lens and the HUD's
// scope takes the view (a solid optic can't be looked through).
const SCOPE_EYEPIECE = { y: 0.158, z: 0.167 } as const;
const SCOPE_EYE_Z = -0.035;
export const SCOPE_POSE = {
  x: 0,
  y: -SCOPE_EYEPIECE.y * VIEWMODEL_SCALE,
  z: SCOPE_EYE_Z - SCOPE_EYEPIECE.z * VIEWMODEL_SCALE,
} as const;
export const SCOPE_HIDE_AT = 0.9;

// Viewmodel motion (bob / look sway / landing dip / dash lean / two-stage fire
// kick / zoom tuck / idle breathing) — driven by viewmodel-motion.ts and layered
// on top of VIEWMODEL_BASE + the user offset. Positions are camera-local units
// (the gun sits ~0.5 out, so 0.006 ≈ 6 mm on screen); angles are radians. The
// `viewmodelMotion` intensity (0–1, Game.setViewmodelMotion) scales every
// cosmetic term except the fire kick + zoom tuck. Reference feel: Diabotical /
// QC rail — tight, readable, crosshair never touched.
export const DEFAULT_VIEWMODEL_MOTION = 1;
export const VIEWMODEL_MOTION = {
  maxDt: 0.05, // per-frame dt clamp so a hitch can't launch a spring
  // Walk/run bob: figure-8 (x = sin φ, y = −|sin φ|, tiny roll). Amplitude ramps
  // (smoothstep) with ground speed up to WALK_SPEED and fades out airborne;
  // phase advances by distance travelled — one cycle per bobStrideM (1.25 Hz
  // sway / 2.5 Hz footfall at full run) — so cadence follows acceleration.
  bobAmpX: 0.006,
  bobAmpY: 0.005,
  bobRoll: 0.008, // 0.45°
  bobStrideM: 8,
  bobInTau: 0.12, // s, envelope fade-in
  bobOutTau: 0.045, // s, envelope fade-out (leaving the ground)
  zoomBobCut: 0.75, // bob amplitude × (1 − cut·zoom)
  // Look sway: the gun trails mouse look (rate-based, so frame-rate independent),
  // clamped, then critically damped (swayOmega ≈ 55 ms response).
  swayRotPerRate: 0.006, // rad of lag per rad/s of turn
  swayRotMax: 0.052, // 3°
  swayPosPerRate: 0.0012, // units per rad/s
  swayPosMax: 0.012, // 12 mm
  swayRollPerRate: 0.003, // roll into the turn
  swayRollMax: 0.026, // 1.5°
  swayOmega: 18,
  zoomSwayCut: 0.5,
  // Landing dip: a velocity impulse (landKick × impact m/s, clamped) into a
  // lightly underdamped spring → ~10 mm dip from a normal jump, ~20 mm max.
  landOmega: 20,
  landZeta: 0.6,
  landKick: 0.045,
  landMinImpact: 2.5, // m/s — soft step-downs don't dip
  landMaxImpact: 18,
  landPitch: 1.2, // gun pitch (rad) per unit of dip (≈ −0.7° at 10 mm)
  landCamPitch: 0.9, // cosmetic camera pitch per unit of dip (≈ 0.5° at 10 mm)…
  landCamMax: 0.026, // …capped at 1.5°; off under reduced effects
  jumpKick: 0.15, // take-off: ~2.5 mm lag-down
  // Strafe lean + dash: roll toward the movement direction; a dash adds an
  // inertia shove (≈ 12 mm) and a roll kick (≈ 2.5°) that spring back.
  leanOmega: 14,
  leanZeta: 0.7,
  leanRoll: 0.021, // 1.2° at full strafe speed
  dashOmega: 16,
  dashZeta: 0.55,
  dashKick: 0.37,
  dashRollKick: 1.35,
  // Two-stage fire kick. A: sharp back+up, exponential bleed (t½ ≈ 38 ms).
  // B: velocity impulse into an underdamped spring — rises to its peak ~60 ms
  // later, settles with a small forward overshoot and an alternating-side roll.
  // Peak travel (A + B) ≈ 0.06–0.07 back / 0.15–0.17 rad up — about the old
  // single-stage kick (0.08 / 0.22), just shaped.
  recoilA: { z: 0.06, y: 0.012, pitch: 0.17, decay: 18 },
  recoilB: { z: 0.025, y: 0.005, pitch: 0.05, roll: 0.022, kick: 35, omega: 20, zeta: 0.45 },
  muzzleDecay: 28, // muzzle bloom fade (≈ 100 ms)
  // Zoom tuck: the gun eases down + slightly right + away while zoomed.
  zoomTuck: { x: 0.02, y: -0.05, z: -0.02, pitch: -0.04 },
  zoomTuckRate: 9,
  // Idle breathing: two slow, incommensurate sines (never visibly loops).
  idle: { x: 0.0012, y: 0.0018, roll: 0.0035, pitch: 0.0018, hzA: 0.27, hzB: 0.17 },
} as const;

// Source/CS2 cm-per-360 for a sensitivity + mouse DPI (for the settings readout).
export function cm360(sensitivity: number, dpi: number): number {
  if (sensitivity <= 0 || dpi <= 0) return 0;
  return (360 / (sensitivity * M_YAW_DEG * dpi)) * 2.54;
}

// Rebindable keyboard actions. Fire and ability also stay on LMB/RMB; a key
// bound here works as a second input for them. Values are KeyboardEvent.code
// strings ('' = unbound).
export type KeybindAction =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'jump'
  | 'dash'
  | 'crouch'
  | 'zoom'
  | 'fire'
  | 'ability'
  | 'guard'
  | 'scoreboard'
  | 'chat'
  | 'taunt'
  | 'inspect'
  | 'use'
  | 'restart'
  | 'voice'
  | 'mute';

export const KEYBIND_ACTIONS: ReadonlyArray<{ id: KeybindAction; label: string }> = [
  { id: 'forward', label: 'Move forward' },
  { id: 'back', label: 'Move back' },
  { id: 'left', label: 'Strafe left' },
  { id: 'right', label: 'Strafe right' },
  { id: 'jump', label: 'Jump' },
  { id: 'dash', label: 'Dash' },
  { id: 'crouch', label: 'Slide (hold)' },
  { id: 'zoom', label: 'Zoom (hold)' },
  { id: 'fire', label: 'Fire (also LMB)' },
  { id: 'ability', label: 'Ability (also RMB)' },
  { id: 'guard', label: 'Guard (katana / shield, hold)' },
  { id: 'scoreboard', label: 'Scoreboard' },
  { id: 'chat', label: 'Chat' },
  { id: 'taunt', label: 'Taunt (equipped emote)' },
  { id: 'inspect', label: 'Inspect weapon' },
  { id: 'use', label: 'Plant / defuse (bomb mode)' },
  { id: 'restart', label: 'Reload (restarts a training run)' },
  { id: 'voice', label: 'Voice chat (hold to talk)' },
  { id: 'mute', label: 'Mute microphone' },
];

// Saved binds merged over the defaults. An action missing from the save (one
// added since) gets its default key only if no saved action already uses that
// key — otherwise it starts unbound, instead of silently taking the key away.
export function mergeKeybinds(saved: Partial<Record<KeybindAction, string>> | undefined): Record<KeybindAction, string> {
  const out = { ...DEFAULT_KEYBINDS };
  if (!saved) return out;
  const used = new Set<string>();
  for (const a of Object.keys(DEFAULT_KEYBINDS) as KeybindAction[]) {
    const code = saved[a];
    if (typeof code === 'string') {
      out[a] = code;
      if (code) used.add(code);
    }
  }
  for (const a of Object.keys(DEFAULT_KEYBINDS) as KeybindAction[]) {
    if (typeof saved[a] !== 'string' && used.has(DEFAULT_KEYBINDS[a])) out[a] = '';
  }
  return out;
}

export const DEFAULT_KEYBINDS: Record<KeybindAction, string> = {
  forward: 'KeyW',
  back: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  dash: 'ShiftLeft',
  crouch: 'ControlLeft',
  zoom: 'KeyC',
  fire: '', // LMB always fires; this key is optional
  ability: '', // RMB always fires the ability; this key is optional
  guard: 'KeyQ', // hold with slot 3 out to parry / block
  scoreboard: 'Tab',
  chat: 'KeyY',
  taunt: 'KeyG',
  inspect: 'KeyF',
  use: 'KeyE',
  restart: 'KeyR',
  voice: 'KeyV',
  mute: 'KeyM',
};
