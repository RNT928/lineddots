// The menu hero: YOUR combatant standing in the live arena, facing the
// third-person camera. Party members stand beside you on the same map floor. The arena scene lights and shadows the group;
// this file only adds the characters, their nameplates, a soft contact
// shadow and a small key + rim light rig to keep them the focal point.
//
// Built from the game's own pieces (Character / CharacterAnimator / WornHat /
// attachRailgun). Motion is dt-based (frame-rate independent); a still frame
// is just update(0). Everything created here is disposed here — the body
// geometry and hat sources are shared caches and are left alone.

import * as ENG from '@lined/engine';
import { CharacterAnimator } from '../game/character-anim';
import { Character, skinColorFor } from '../game/character/character';
import { dyeById } from '../game/dyes';
import { attachRailgun, disposeRailgun } from '../game/character/gun';
import { emoteById, nameColorById, railgunFinishById } from '../game/cosmetics';
import { emoteClip } from '../game/emotes';
import { WornHat } from '../game/hats';
import { B } from '../game/character/rig';
import { looksToLegacy } from '../game/look-runtime';
import { unusualKindOf } from '../game/wearables';
import type { Loadout } from '../game/items/types';

export type HeroLoadout = {
  name?: string; // display name on the floating nameplate
  seed: string; // player name → armour colour (same pick every other view makes)
  hat: string;
  unusual: string;
  railgunFinish: string;
  emote: string;
  looks?: Loadout; // v3: hat/face/back + unusual + tint/festive (overrides hat/unusual)
};

// Another party member, shown standing beside your combatant.
export type HeroPartyMember = {
  name: string;
  looks?: Loadout;
};

// Where the hero stands: a rect in canvas CSS pixels plus the canvas size.
// The hero's accent colour (rim light, halo): the equipped dye's primary
// colour, else the name-keyed skin.
function heroColor(l: HeroLoadout): string {
  return dyeById(l.looks?.dye?.d)?.a ?? skinColorFor(l.seed || 'you');
}

// Where the hero stands: a rect in canvas CSS pixels plus the canvas size.
export type HeroFrame = { x: number; y: number; w: number; h: number; vw: number; vh: number };

export function sameLoadout(a: HeroLoadout | null, b: HeroLoadout | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.name === b.name &&
    a.seed === b.seed &&
    a.hat === b.hat &&
    a.unusual === b.unusual &&
    a.railgunFinish === b.railgunFinish &&
    a.emote === b.emote &&
    JSON.stringify(a.looks ?? null) === JSON.stringify(b.looks ?? null)
  );
}

// The combatant faces −Z at yaw 0. The camera looks at the front, so the
// holder turns the combatant around (spot yaw + π); a small offset gives a
// three-quarter view toward the menu column.
const FACE_CAMERA = Math.PI;
const REST_YAW = -0.36;
const AIM_PITCH = -0.5; // low ready: the muzzle rests toward the floor ahead
const SPAWN_SECONDS = 1.1; // materialise-in on first show
const FIRST_EMOTE_S = 5.5;
const EMOTE_GAP_MIN = 20;
const EMOTE_GAP_MAX = 30;
const RIM = 2.8;
const FOOT_REST_Y = 0.095; // planted ankle height (rig rest)
const HOVER_HZ = 7;

export type HeroSpot = { x: number; y: number; z: number; yaw: number }; // ground point + facing

// Floating nameplate (name + cyan "You"), drawn as a crisp camera-facing sprite.
const PLATE_Y = 2.03;
const PLATE_FONT = '700 52px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const PLATE_TAG_FONT = '700 38px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const PLATE_BOX_H = 92;
const PLATE_CANVAS_H = 148;
const PLATE_WORLD_BOX_H = 0.21; // visible pill height in metres
const PLATE_GAP = 14;

// Party formation in the hero's local space (x left/right, z toward camera).
// Left + ahead keeps every member in the open gap between the menu columns.
const PARTY_SPOTS: ReadonlyArray<readonly [number, number]> = [
  [-1.15, -0.55],
  [-2.05, -1.55],
  [-0.55, -2.35],
  [-1.45, -3.05],
  [-2.35, -2.75],
  [-0.75, -3.35],
  [-1.7, -3.7],
];

const ORIGIN = new ENG.Vector3();
const RIM_COLOR = new ENG.Color(0xc9f4ff);

type Plate = { sprite: ENG.Sprite; tex: ENG.CanvasTexture; mat: ENG.SpriteMaterial };

type Companion = {
  member: HeroPartyMember;
  holder: ENG.Group;
  character: Character;
  anim: CharacterAnimator;
  hat: WornHat;
  gun: ENG.Group | null;
  plate: Plate | null;
  shadow: ENG.Mesh;
  shadowGeo: ENG.CircleGeometry;
  shadowMat: ENG.MeshBasicMaterial;
  shadowTex: ENG.CanvasTexture | null;
  color: ENG.Color;
  baseRot: number;
  spawn: number; // 0 → 1 materialise-in (frame-rate independent)
};

function makePlate(name: string, color: string, you: boolean): Plate | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.font = PLATE_FONT;
  const nameW = Math.ceil(ctx.measureText(name).width);
  ctx.font = PLATE_TAG_FONT;
  const youW = you ? Math.ceil(ctx.measureText('You').width) : 0;
  const gap = you ? PLATE_GAP : 0;
  const padX = 30;
  const boxW = Math.max(84, nameW + gap + youW + padX * 2);
  canvas.width = Math.ceil(boxW + 8);
  canvas.height = PLATE_CANVAS_H;
  const x = 4;
  const y = (PLATE_CANVAS_H - PLATE_BOX_H) / 2;
  const r = 22;
  const right = x + boxW;
  const bottom = y + PLATE_BOX_H;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(right, y, right, bottom, r);
  ctx.arcTo(right, bottom, x, bottom, r);
  ctx.arcTo(x, bottom, x, y, r);
  ctx.arcTo(x, y, right, y, r);
  ctx.closePath();
  ctx.fillStyle = 'rgba(8, 11, 18, 0.82)';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(160, 190, 230, 0.24)';
  ctx.stroke();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const startX = (canvas.width - (nameW + gap + youW)) / 2;
  const midY = PLATE_CANVAS_H / 2 + 2;
  ctx.font = PLATE_FONT;
  ctx.fillStyle = color;
  ctx.fillText(name, startX, midY);
  if (you) {
    ctx.font = PLATE_TAG_FONT;
    ctx.fillStyle = '#67e8f9';
    ctx.fillText('You', startX + nameW + gap, midY + 2);
  }
  const tex = new ENG.CanvasTexture(canvas);
  tex.colorSpace = ENG.SRGBColorSpace;
  tex.minFilter = ENG.LinearFilter;
  tex.magFilter = ENG.LinearFilter;
  tex.generateMipmaps = false;
  const mat = new ENG.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new ENG.Sprite(mat);
  const scaleH = (PLATE_WORLD_BOX_H * PLATE_CANVAS_H) / PLATE_BOX_H;
  sprite.scale.set((scaleH * canvas.width) / PLATE_CANVAS_H, scaleH, 1);
  sprite.renderOrder = 10;
  return { sprite, tex, mat };
}

// Soft radial falloff (white → transparent) for the pad glow + contact shadow.
function radialTexture(stops: [number, number][]): ENG.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  if (!g) return null;
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (const [at, a] of stops) grad.addColorStop(at, `rgba(255,255,255,${a})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const tex = new ENG.CanvasTexture(c);
  tex.colorSpace = ENG.SRGBColorSpace;
  return tex;
}

export class MenuHero {
  readonly root = new ENG.Group(); // placed at the standing spot on the map
  // Called when something changed outside the update loop (a hat finished
  // loading) so a paused / still backdrop can redraw one frame.
  onDirty: (() => void) | null = null;

  private readonly world: ENG.Scene; // the arena scene
  private readonly holder = new ENG.Group(); // yaw + entrance lift
  private readonly character: Character;
  private readonly anim: CharacterAnimator;
  private readonly hat: WornHat;
  private gun: ENG.Group | null = null;
  private loadout: HeroLoadout;
  private readonly color = new ENG.Color();
  private readonly keyLight = new ENG.DirectionalLight(0xdbe7ff, RIM * 0.95);
  private readonly rimLight = new ENG.DirectionalLight(0xffffff, RIM);
  private readonly keyTarget = new ENG.Object3D();
  private readonly rimTarget = new ENG.Object3D();
  private readonly shadow: ENG.Mesh;
  private readonly shadowMat: ENG.MeshBasicMaterial;
  private selfPlate: Plate | null = null;
  private companions: Companion[] = [];
  private party: HeroPartyMember[] = [];
  private spot: HeroSpot = { x: 0, y: 0, z: 0, yaw: 0 };
  private readonly owned: { geo: ENG.BufferGeometry[]; mat: ENG.Material[]; tex: ENG.Texture[] } = {
    geo: [],
    mat: [],
    tex: [],
  };
  private readonly still: boolean;
  private t = 0;
  private spawn = 0; // 0 → 1 materialise
  private hover = 0;
  private hoverTarget = 0;
  private emoteTimer = FIRST_EMOTE_S;
  private emoteLeft = 0;
  private emoteGun = false; // the playing clip carries the railgun itself
  private gunVisibleIn = -1; // seconds until the gun toggles (−1 = idle)
  private gunVisibleTo = true;
  private disposed = false;

  constructor(
    loadout: HeroLoadout,
    opts: { still?: boolean; party?: readonly HeroPartyMember[]; scene: ENG.Scene },
  ) {
    this.loadout = { ...loadout };
    this.still = !!opts.still;
    this.color.set(heroColor(loadout));
    this.world = opts.scene;

    // The group lives in the arena scene so the map lights, shadows and fog
    // apply to it. A key + colour rim ride on the world scene around the spot.
    this.root.name = 'menu-hero';
    this.world.add(this.root);
    this.keyLight.target = this.keyTarget;
    this.rimLight.target = this.rimTarget;
    this.world.add(this.keyLight, this.keyTarget, this.rimLight, this.rimTarget);

    // Soft contact shadow under the boots (the map's own sun shadow is coarse
    // at this distance). No spawn pad: the group stands on the real floor.
    const shadowTex = radialTexture([
      [0, 0.75],
      [0.5, 0.4],
      [1, 0],
    ]);
    const shadowMat = (this.shadowMat = new ENG.MeshBasicMaterial({
      color: 0x000000,
      map: shadowTex,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    }));
    const shadowGeo = new ENG.CircleGeometry(0.46, 48);
    const shadow = (this.shadow = new ENG.Mesh(shadowGeo, shadowMat));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.012;
    this.root.add(shadow);
    this.owned.geo.push(shadowGeo);
    this.owned.mat.push(shadowMat);
    if (shadowTex) this.owned.tex.push(shadowTex);

    // The combatant.
    this.character = new Character({ colorHex: `#${this.color.getHexString()}`, castShadow: false });
    this.character.wearDye(dyeById(loadout.looks?.dye?.d), skinColorFor(loadout.seed || 'you'));
    this.holder.add(this.character.root);
    this.holder.rotation.y = FACE_CAMERA + REST_YAW;
    this.root.add(this.holder);
    this.anim = new CharacterAnimator(this.character, { driveYaw: false, holdGun: true });
    this.hat = new WornHat(this.character.sockets.headTop);
    if (!this.applyLooks(loadout.looks)) {
      void this.hat.setHat(loadout.hat).then(() => this.onDirty?.());
      this.hat.setUnusual(loadout.unusual);
    }
    this.gun = attachRailgun(this.character, railgunFinishById(loadout.railgunFinish).data);
    this.applyColor();
    this.party = [...(opts.party ?? [])];
    this.refreshSelfPlate();
    this.syncParty();

    if (opts.still) {
      // One settled idle pose: no entrance, no emote.
      this.spawn = 1;
      this.emoteTimer = Infinity;
      for (let i = 0; i < 8; i++) this.anim.update({ dt: 0.1, yaw: 0, pitch: AIM_PITCH, pos: ORIGIN });
    } else {
      this.character.setGlow(1.4, this.color);
    }
  }

  // v3 looks → the gear (hat + face + back + unusual). False = no looks/gear.
  private applyLooks(looks: Loadout | undefined): boolean {
    const gear = this.hat.gear;
    if (!looks || !gear) return false;
    gear.setLook('hat', looks.hat ?? null);
    gear.setLook('face', looks.face ?? null);
    gear.setLook('back', looks.back ?? null);
    gear.setUnusual(unusualKindOf(looks.hat ?? null));
    return true;
  }

  setLoadout(l: HeroLoadout) {
    if (this.disposed || sameLoadout(this.loadout, l)) return;
    const prev = this.loadout;
    this.loadout = { ...l };
    if (l.seed !== prev.seed || l.looks?.dye?.d !== prev.looks?.dye?.d) {
      this.color.set(heroColor(l));
      this.character.wearDye(dyeById(l.looks?.dye?.d), skinColorFor(l.seed || 'you'));
      this.applyColor();
    }
    if (l.looks) {
      if (JSON.stringify(l.looks) !== JSON.stringify(prev.looks ?? null)) {
        this.applyLooks(l.looks);
        this.onDirty?.();
      }
    } else {
      if (l.hat !== prev.hat) void this.hat.setHat(l.hat).then(() => this.onDirty?.());
      if (l.unusual !== prev.unusual) this.hat.setUnusual(l.unusual);
    }
    if (l.railgunFinish !== prev.railgunFinish) {
      const vis = this.gun?.visible ?? true;
      disposeRailgun(this.gun);
      this.gun = attachRailgun(this.character, railgunFinishById(l.railgunFinish).data);
      this.gun.visible = vis;
    }
    if ((l.name ?? l.seed) !== (prev.name ?? prev.seed)) {
      this.refreshSelfPlate();
      this.syncParty();
    }
    // Show off the new look: the emote comes round again soon after.
    if (Number.isFinite(this.emoteTimer) && this.emoteLeft <= 0) this.emoteTimer = Math.min(this.emoteTimer, 1.2);
  }

  /* ── Party members beside the hero ─────────────────────────────────── */

  setParty(members: readonly HeroPartyMember[]) {
    if (this.disposed) return;
    this.party = [...members];
    this.syncParty();
  }

  private selfName(): string {
    return this.loadout.name || this.loadout.seed || 'You';
  }

  private refreshSelfPlate() {
    if (this.selfPlate) {
      this.root.remove(this.selfPlate.sprite);
      this.selfPlate.mat.dispose();
      this.selfPlate.tex.dispose();
      this.selfPlate = null;
    }
    const plate = makePlate(this.selfName(), '#ffffff', true);
    if (!plate) return;
    plate.sprite.position.set(0, PLATE_Y, 0);
    this.root.add(plate.sprite);
    this.selfPlate = plate;
  }

  private syncParty() {
    const self = this.selfName();
    const next = this.party.filter((m) => m && m.name && m.name !== self).slice(0, 7);
    const prev = new Map(this.companions.map((c) => [c.member.name, c]));
    const ordered: Companion[] = [];
    for (const m of next) {
      let c = prev.get(m.name);
      if (c && JSON.stringify(c.member.looks ?? null) !== JSON.stringify(m.looks ?? null)) {
        this.dropCompanion(c);
        c = undefined;
      }
      if (c) c.member = m;
      else c = this.makeCompanion(m);
      if (c) {
        ordered.push(c);
        prev.delete(m.name);
      }
    }
    for (const c of prev.values()) this.dropCompanion(c);
    this.companions = ordered;
    this.layoutParty();
    this.onDirty?.();
  }

  private makeCompanion(member: HeroPartyMember): Companion {
    const legacy = looksToLegacy(member.looks ?? {});
    const holder = new ENG.Group();
    const character = new Character({ colorHex: skinColorFor(member.name), castShadow: false });
    character.wearDye(dyeById(member.looks?.dye?.d), skinColorFor(member.name));
    holder.add(character.root);
    holder.rotation.y = FACE_CAMERA + REST_YAW;
    const anim = new CharacterAnimator(character, { driveYaw: false, holdGun: true });
    const hat = new WornHat(character.sockets.headTop);
    const gear = hat.gear;
    if (gear && member.looks) {
      gear.setLook('hat', member.looks.hat ?? null);
      gear.setLook('face', member.looks.face ?? null);
      gear.setLook('back', member.looks.back ?? null);
      gear.setUnusual(unusualKindOf(member.looks.hat ?? null));
    } else {
      void hat.setHat(legacy.hat).then(() => this.onDirty?.());
      hat.setUnusual(legacy.unusual);
    }
    const gun = attachRailgun(character, railgunFinishById(legacy.railgunFinish).data);
    for (let i = 0; i < 8; i++) anim.update({ dt: 0.1, yaw: 0, pitch: AIM_PITCH, pos: ORIGIN });
    const plate = makePlate(member.name, nameColorById(legacy.nameColor).color, false);
    if (plate) this.root.add(plate.sprite);
    // Soft contact shadow on the floor, same falloff as the hero's own.
    const shadowTex = radialTexture([
      [0, 0.7],
      [0.5, 0.38],
      [1, 0],
    ]);
    const shadowGeo = new ENG.CircleGeometry(0.42, 32);
    const shadowMat = new ENG.MeshBasicMaterial({
      color: 0x000000,
      map: shadowTex,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    const shadow = new ENG.Mesh(shadowGeo, shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    this.root.add(shadow);
    this.root.add(holder);
    const color = new ENG.Color(dyeById(member.looks?.dye?.d)?.a ?? skinColorFor(member.name));
    const spawn = this.still ? 1 : 0;
    if (!this.still) character.setGlow(1.4, color);
    return { member, holder, character, anim, hat, gun, plate, shadow, shadowGeo, shadowMat, shadowTex, color, baseRot: FACE_CAMERA + REST_YAW, spawn };
  }

  // Party members gather to the left and slightly ahead of you on the floor,
  // inside the open centre of the menu (the right column sits over the map
  // further right, so nobody stands there).
  // Formation offsets are camera-relative (x = right, z = toward camera);
  // turn them into world offsets for the spot's facing.
  private worldOffset(x: number, z: number): [number, number] {
    const fx = -Math.sin(this.spot.yaw);
    const fz = -Math.cos(this.spot.yaw);
    const rx = Math.cos(this.spot.yaw);
    const rz = -Math.sin(this.spot.yaw);
    return [rx * x - fx * z, rz * x - fz * z];
  }

  private layoutParty() {
    this.companions.forEach((c, i) => {
      const [x, z] = PARTY_SPOTS[i] ?? [-1.2 - (i % 3) * 0.5, -0.7 - i * 0.4];
      const [wx, wz] = this.worldOffset(x, z);
      c.holder.position.set(wx, 0, wz);
      c.baseRot = this.spot.yaw + FACE_CAMERA + REST_YAW - 0.26;
      c.holder.rotation.y = c.baseRot;
      if (c.plate) c.plate.sprite.position.set(wx, PLATE_Y, wz);
      c.shadow.position.set(wx, 0.012, wz);
    });
  }

  private dropCompanion(c: Companion) {
    this.root.remove(c.holder);
    if (c.plate) {
      this.root.remove(c.plate.sprite);
      c.plate.mat.dispose();
      c.plate.tex.dispose();
    }
    this.root.remove(c.shadow);
    c.shadowGeo.dispose();
    c.shadowMat.dispose();
    c.shadowTex?.dispose();
    disposeRailgun(c.gun);
    c.hat.dispose();
    c.anim.dispose();
    c.character.dispose();
  }

  // Hide / show without tearing the characters down (a narrow layout hides
  // the hero slot while keeping the backdrop).
  setShown(on: boolean) {
    this.root.visible = on;
  }

  // Ground point + facing chosen by the backdrop from the arena's spawns.
  setSpot(spot: HeroSpot) {
    this.spot = { ...spot };
    this.root.position.set(spot.x, spot.y, spot.z);
    this.holder.rotation.y = this.spot.yaw + FACE_CAMERA + REST_YAW;
    this.placeLights();
    this.layoutParty();
  }

  private placeLights() {
    const s = this.spot;
    const fx = -Math.sin(s.yaw);
    const fz = -Math.cos(s.yaw);
    const rx = Math.cos(s.yaw);
    const rz = -Math.sin(s.yaw);
    // Key: above and behind the camera's left shoulder, so the face and
    // shoulders read clearly against the dark map.
    this.keyLight.position.set(s.x - fx * 3 - rx * 2.2, s.y + 4.2, s.z - fz * 3 - rz * 2.2);
    this.keyTarget.position.set(s.x, s.y + 1.15, s.z);
    // Rim: ahead and to the right, in the player colour, to cut an edge.
    this.rimLight.position.set(s.x + fx * 3.2 + rx * 2.2, s.y + 2.7, s.z + fz * 3.2 + rz * 2.2);
    this.rimTarget.position.set(s.x, s.y + 1.1, s.z);
  }

  setHover(on: boolean) {
    this.hoverTarget = on ? 1 : 0;
  }

  // Play the equipped emote now (click / a loadout change).
  emoteNow() {
    if (this.emoteLeft <= 0) this.emoteTimer = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    const k = (hz: number) => 1 - Math.exp(-hz * dt);

    // Hover: square up to the camera, rim + pad brighten, seams glow.
    this.hover += (this.hoverTarget - this.hover) * k(HOVER_HZ);

    // Materialise: hot seams in your colour cooling off, a small rise.
    let glow = 0.4 * this.hover;
    if (this.spawn < 1) {
      this.spawn = Math.min(1, this.spawn + dt / SPAWN_SECONDS);
      const e = 1 - this.spawn;
      glow = Math.max(glow, 1.4 * e * e);
      this.holder.position.y = -0.07 * e * e * e;
    }
    this.character.setGlow(glow, this.color);
    this.holder.rotation.y =
      this.spot.yaw + FACE_CAMERA + REST_YAW * (1 - 0.8 * this.hover) + Math.sin(this.t * 0.21) * 0.025;
    this.keyLight.intensity = RIM * 0.95 * (1 + 0.12 * this.hover);
    this.rimLight.intensity = RIM * (1 + 0.45 * this.hover);

    // Emote cadence: idle at the ready, the equipped emote every 20–30 s.
    if (this.emoteLeft > 0) {
      this.emoteLeft -= dt;
      if (this.emoteLeft <= 0) {
        this.anim.playEmote(null);
        this.emoteTimer = EMOTE_GAP_MIN + Math.random() * (EMOTE_GAP_MAX - EMOTE_GAP_MIN);
        if (!this.emoteGun) this.queueGun(true, 0.14);
      }
    } else if (Number.isFinite(this.emoteTimer)) {
      this.emoteTimer -= dt;
      if (this.emoteTimer <= 0) this.startEmote();
    }
    if (this.gunVisibleIn >= 0) {
      this.gunVisibleIn -= dt;
      if (this.gunVisibleIn < 0 && this.gun) this.gun.visible = this.gunVisibleTo;
    }

    this.anim.update({ dt, yaw: 0, pitch: AIM_PITCH, pos: ORIGIN });
    this.hat.update(dt);
    this.companions.forEach((c, i) => {
      if (c.spawn < 1) {
        c.spawn = Math.min(1, c.spawn + dt / SPAWN_SECONDS);
        const e = 1 - c.spawn;
        c.character.setGlow(1.4 * e * e, c.color);
        c.holder.position.y = -0.07 * e * e * e;
      }
      c.holder.rotation.y = c.baseRot + Math.sin((this.t + i * 1.7) * 0.33) * 0.03;
      c.anim.update({ dt, yaw: 0, pitch: AIM_PITCH, pos: ORIGIN });
      c.hat.update(dt);
    });
    this.trackShadow();
  }

  private trackShadow() {
    const mp = this.character.rig.mp;
    const lift = Math.max(0, Math.min(mp[B.footL * 3 + 1], mp[B.footR * 3 + 1]) - FOOT_REST_Y + this.holder.position.y);
    const k = Math.min(1, lift / 0.4);
    this.shadow.scale.setScalar(1 - 0.35 * k);
    this.shadowMat.opacity = 0.85 * (1 - 0.45 * k);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.onDirty = null;
    this.hat.dispose();
    disposeRailgun(this.gun);
    this.gun = null;
    this.anim.dispose();
    this.character.dispose();
    for (const c of this.companions) this.dropCompanion(c);
    this.companions = [];
    if (this.selfPlate) {
      this.root.remove(this.selfPlate.sprite);
      this.selfPlate.mat.dispose();
      this.selfPlate.tex.dispose();
      this.selfPlate = null;
    }
    this.owned.geo.forEach((g) => g.dispose());
    this.owned.mat.forEach((m) => m.dispose());
    this.owned.tex.forEach((t) => t.dispose());
    this.world.remove(this.root);
    this.world.remove(this.keyLight, this.keyTarget, this.rimLight, this.rimTarget);
  }

  private startEmote() {
    const kind = emoteById(this.loadout.emote).kind;
    const clip = emoteClip(kind);
    this.anim.playEmote(kind, true);
    // Short clips run twice so the move lands; long ones once.
    this.emoteLeft = clip.duration * (clip.duration < 2.8 ? 2 : 1);
    this.emoteGun = clip.gun;
    // Hands-free emotes holster the gun for their length (flourish twirls it).
    if (!clip.gun) this.queueGun(false, 0.09);
    else if (this.gun) this.gun.visible = true;
  }

  private queueGun(visible: boolean, delay: number) {
    this.gunVisibleTo = visible;
    this.gunVisibleIn = delay;
  }

  private applyColor() {
    // Cool key on the back, player-coloured rim on the silhouette.
    this.keyLight.color.set(0xdbe7ff);
    this.rimLight.color.copy(this.color).lerp(RIM_COLOR, 0.45);
  }
}
