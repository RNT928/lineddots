import * as ENG from '@lined/engine';
import type { AABB, Vec3 } from '../types';
import type { RailTarget } from '../weapon';
import type { StoryCollectible, StoryHud, StoryLevel, StoryResultHud } from './types';

// The story layer for one level: gates (checkpoints + exit), recoverable
// records, relay targets and the boss cores. The engine owns movement and
// combat; this class owns the mission's win condition and its markers, and
// exposes exactly the two hooks the railgun path needs (targets + onHit).
//
// Markers are plain emissive primitives — no textures, no new dependencies —
// so a level is a data row plus this one file, and a new world is content work
// rather than engine work.

const GATE_Y = 1.6; // ring centre above the feet position
const GATE_RADIUS = 2.4; // horizontal reach
const PICKUP_RADIUS = 2.4;
const NOTICE_SECONDS = 3.4;
const BOSS_BODY_OFFSET = 5.2;

type Mesh = ENG.Mesh<ENG.BufferGeometry, ENG.MeshStandardMaterial>;

function ringGeo(): ENG.BufferGeometry {
  return new ENG.TorusGeometry(1.6, 0.07, 8, 40);
}

export class StoryRun {
  private readonly level: StoryLevel;
  private readonly root = new ENG.Group();
  private readonly gates: Mesh[] = [];
  private readonly shards: Array<{ item: StoryCollectible; mesh: Mesh; taken: boolean }> = [];
  private readonly relays: Array<{ pos: Vec3; mesh: Mesh; alive: boolean }> = [];
  private readonly bossCores: Array<{ pos: Vec3; mesh: Mesh; alive: boolean }> = [];
  private bossBody: Mesh | null = null;
  private gate = 0; // next gate index
  private progress = 0;
  private elapsed = 0;
  private notice: string | null = null;
  private noticeAge = 0;
  private takenThisRun: string[] = [];
  private deaths = 0;
  private exposed = 0;
  private exposeT = 0;
  private result: StoryResultHud | null = null;
  private readonly spin = new Map<ENG.Object3D, number>();

  constructor(
    private readonly scene: ENG.Scene,
    private readonly level_: StoryLevel,
  ) {
    this.level = level_;
    this.root.name = 'story';
    for (const g of this.level.gates) {
      const mat = new ENG.MeshStandardMaterial({
        color: 0x0a2833,
        emissive: new ENG.Color(0x5ce1ff),
        emissiveIntensity: 2.2,
        roughness: 0.4,
        metalness: 0,
      });
      const m = new ENG.Mesh(ringGeo(), mat);
      m.position.set(g.pos.x, g.pos.y + GATE_Y, g.pos.z);
      this.root.add(m);
      this.gates.push(m);
    }
    for (const item of this.level.collectibles) {
      const mesh = this.shardMesh(item.pos);
      this.root.add(mesh);
      this.shards.push({ item, mesh, taken: false });
    }
    for (const pos of this.level.targets) {
      const mat = new ENG.MeshStandardMaterial({
        color: 0x201010,
        emissive: new ENG.Color(0xffb14a),
        emissiveIntensity: 2.6,
        roughness: 0.35,
        metalness: 0,
      });
      const m = new ENG.Mesh(new ENG.SphereGeometry(0.34, 16, 12), mat);
      m.position.set(pos.x, pos.y, pos.z);
      this.root.add(m);
      this.relays.push({ pos, mesh: m, alive: true });
    }
    if (this.level.boss) {
      const c = this.centerOf(this.level.boss.weakPoints);
      const mat = new ENG.MeshStandardMaterial({
        color: 0x160a12,
        emissive: new ENG.Color(0xff5a6a),
        emissiveIntensity: 1.4,
        roughness: 0.5,
        metalness: 0.2,
      });
      this.bossBody = new ENG.Mesh(new ENG.IcosahedronGeometry(1.5, 1), mat);
      this.bossBody.position.set(c.x, c.y + BOSS_BODY_OFFSET, c.z);
      this.root.add(this.bossBody);
      for (const pos of this.level.boss.weakPoints) {
        const coreMat = new ENG.MeshStandardMaterial({
          color: 0x200a0a,
          emissive: new ENG.Color(0xff7a4a),
          emissiveIntensity: 2.8,
          roughness: 0.3,
          metalness: 0,
        });
        const m = new ENG.Mesh(new ENG.OctahedronGeometry(0.55, 0), coreMat);
        m.position.set(pos.x, pos.y, pos.z);
        this.root.add(m);
        this.bossCores.push({ pos, mesh: m, alive: true });
      }
      this.updateBossVisuals();
    }
    this.scene.add(this.root);
    this.highlightGate();
  }

  private centerOf(points: readonly Vec3[]): Vec3 {
    if (points.length === 0) return { x: 0, y: 0, z: 0 };
    let x = 0, y = 0, z = 0;
    for (const p of points) { x += p.x; y += p.y; z += p.z; }
    return { x: x / points.length, y: y / points.length, z: z / points.length };
  }

  private shardMesh(pos: Vec3): Mesh {
    const mat = new ENG.MeshStandardMaterial({
      color: 0x0d2a24,
      emissive: new ENG.Color(0x54e39b),
      emissiveIntensity: 2.4,
      roughness: 0.3,
      metalness: 0.1,
    });
    const m = new ENG.Mesh(new ENG.OctahedronGeometry(0.26, 0), mat);
    m.position.set(pos.x, pos.y, pos.z);
    this.spin.set(m, 0.8 + Math.random() * 0.7);
    return m;
  }

  // ── per frame ────────────────────────────────────────────────────────────
  // `kills` is the player's frag count, so a clear-goal level advances from
  // the same authoritative counter the HUD shows.
  update(
    dt: number,
    player: { pos: Vec3; onGround: boolean; kills: number; deaths: number; active: boolean },
  ) {
    if (this.result) return;
    this.deaths = player.deaths;
    // The clock, the gates and the pickups only run while you are actually
    // playing: the pause / click-to-play screen does not cost you mission time.
    this.animate(dt);
    if (!player.active) return;
    this.elapsed += dt;
    if (this.notice) {
      this.noticeAge += dt;
      if (this.noticeAge > NOTICE_SECONDS) this.notice = null;
    }
    for (const s of this.shards) {
      if (s.taken) continue;
      const dx = player.pos.x - s.item.pos.x;
      const dy = player.pos.y + 1.2 - s.mesh.position.y;
      const dz = player.pos.z - s.item.pos.z;
      if (dx * dx + dy * dy + dz * dz <= PICKUP_RADIUS * PICKUP_RADIUS) {
        s.taken = true;
        s.mesh.visible = false;
        this.takenThisRun.push(s.item.id);
        this.say(`Record recovered — ${s.item.title}`);
      }
    }

    // Gate route: only the NEXT gate counts, so the route is followed in order.
    if (this.level.goal === 'reach') {
      const g = this.level.gates[this.gate];
      if (g) {
        const dx = player.pos.x - g.pos.x;
        const dz = player.pos.z - g.pos.z;
        const dy = player.pos.y - g.pos.y;
        if (dx * dx + dz * dz <= GATE_RADIUS * GATE_RADIUS && Math.abs(dy) <= 3.2) {
          this.gate += 1;
          this.progress = this.gate;
          if (this.gate >= this.level.gates.length) {
            this.win('Route complete — relay restored');
            return;
          }
          this.say(`Checkpoint ${this.gate}/${this.level.gates.length} — ${g.label}`);
          this.highlightGate();
        }
      }
    }

    if (this.level.goal === 'clear') {
      this.progress = Math.min(this.level.goalTarget, Math.max(0, player.kills));
      if (this.progress >= this.level.goalTarget) {
        this.win('Yard cleared');
        return;
      }
    }

    if (this.level.boss) {
      this.exposeT += dt;
      if (this.exposeT >= this.level.boss.exposeSeconds) {
        this.exposeT = 0;
        const alive = this.bossCores.filter((c) => c.alive);
        if (alive.length > 1) {
          const next = (this.exposed + 1) % this.bossCores.length;
          // Skip cores already broken.
          for (let i = 1; i <= this.bossCores.length; i++) {
            const idx = (this.exposed + i) % this.bossCores.length;
            if (this.bossCores[idx]?.alive) {
              this.exposed = idx;
              break;
            }
          }
          void next;
          this.updateBossVisuals();
        }
      }
    }

    if (this.level.timeLimit !== null && this.elapsed >= this.level.timeLimit) {
      this.lose('Out of time — the signal dropped');
    }
  }

  // Marker motion only — safe to run while the mission clock is paused.
  private animate(dt: number) {
    for (const s of this.shards) {
      if (s.taken) continue;
      s.mesh.rotation.y += dt * (this.spin.get(s.mesh) ?? 1);
      s.mesh.position.y = s.item.pos.y + Math.sin(this.elapsed * 2 + s.item.pos.x) * 0.12;
    }
    if (this.bossBody) {
      this.bossBody.rotation.y += dt * 0.35;
      this.bossBody.position.y += Math.sin(this.elapsed * 0.8) * dt * 0.35;
    }
    for (const c of this.bossCores) if (c.alive) c.mesh.rotation.y += dt * 1.2;
  }

  private highlightGate() {
    this.gates.forEach((m, i) => {
      const on = i === this.gate;
      m.material.emissiveIntensity = on ? 3.2 : i < this.gate ? 0.35 : 1.0;
      m.scale.setScalar(on ? 1.06 : 1);
    });
  }

  private updateBossVisuals() {
    this.bossCores.forEach((c, i) => {
      const exposed = i === this.exposed && c.alive && !this.result;
      c.mesh.material.emissiveIntensity = c.alive ? (exposed ? 4.2 : 0.5) : 0.1;
      c.mesh.scale.setScalar(exposed ? 1.15 : 0.9);
    });
  }

  private say(text: string) {
    this.notice = text;
    this.noticeAge = 0;
  }

  private win(reason: string) {
    this.finish(true, reason);
  }

  private lose(reason: string) {
    this.finish(false, reason);
  }

  private finish(won: boolean, reason: string) {
    if (this.result) return;
    this.result = {
      won,
      levelId: this.level.id,
      reason,
      seconds: Math.round(this.elapsed * 10) / 10,
      kills: this.progress,
      deaths: this.deaths,
      collectibles: [...this.takenThisRun],
    };
    this.updateBossVisuals();
  }

  // ── railgun hooks ────────────────────────────────────────────────────────
  targets(): RailTarget[] {
    if (this.result) return [];
    const out: RailTarget[] = [];
    const box = (pos: Vec3, r: number): AABB => ({
      min: { x: pos.x - r, y: pos.y - r, z: pos.z - r },
      max: { x: pos.x + r, y: pos.y + r, z: pos.z + r },
    });
    this.relays.forEach((t, i) => {
      if (!t.alive) return;
      out.push({
        kind: 'target',
        id: `relay:${i}`,
        name: 'Relay spine',
        bounds: box(t.pos, 0.38),
        headshotY: t.pos.y + 0.5,
        centerY: t.pos.y,
      });
    });
    this.bossCores.forEach((c, i) => {
      if (!c.alive || i !== this.exposed) return;
      out.push({
        kind: 'target',
        id: `core:${i}`,
        name: 'Warden core',
        bounds: box(c.pos, 0.7),
        headshotY: c.pos.y + 0.8,
        centerY: c.pos.y,
      });
    });
    return out;
  }

  // A rail hit on one of our targets. Returns where the kill burst goes, or
  // null when the id is not ours / the target is already gone.
  onHit(id: string, headshot: boolean): { pos: ENG.Vector3; headshot: boolean } | null {
    if (this.result) return null;
    if (id.startsWith('relay:')) {
      const i = Number(id.slice(6));
      const t = this.relays[i];
      if (!t || !t.alive) return null;
      t.alive = false;
      t.mesh.visible = false;
      this.progress += 1;
      this.say(`Spine broken ${this.progress}/${this.level.goalTarget}`);
      if (this.progress >= this.level.goalTarget) this.win('Relay spines down — the door opens');
      return { pos: new ENG.Vector3(t.pos.x, t.pos.y, t.pos.z), headshot };
    }
    if (id.startsWith('core:')) {
      const i = Number(id.slice(5));
      const c = this.bossCores[i];
      if (!c || !c.alive || i !== this.exposed) return null;
      c.alive = false;
      c.mesh.visible = false;
      this.progress += 1;
      const left = this.bossCores.filter((x) => x.alive).length;
      if (left === 0) {
        this.win('The Warden falls — core secured');
      } else {
        const next = this.bossCores.findIndex((x) => x.alive);
        if (next >= 0) this.exposed = next;
        this.exposeT = 0;
        this.updateBossVisuals();
        this.say(`Core broken. ${left} shield${left === 1 ? '' : 's'} left — keep moving.`);
      }
      return { pos: new ENG.Vector3(c.pos.x, c.pos.y, c.pos.z), headshot: true };
    }
    return null;
  }

  // ── HUD ──────────────────────────────────────────────────────────────────
  hud(): StoryHud {
    const goalText =
      this.level.goal === 'reach'
        ? `Reach ${this.level.gates[this.gate]?.label ?? 'the exit'}`
        : this.level.goal === 'clear'
          ? `Clear the sentries — ${this.progress}/${this.level.goalTarget}`
          : this.level.goal === 'shoot'
            ? `Break the relay spines — ${this.progress}/${this.level.goalTarget}`
            : `Break the Warden's cores — ${this.progress}/${this.level.goalTarget}`;
    return {
      levelId: this.level.id,
      name: this.level.name,
      goal: this.level.goal,
      objective: goalText,
      progress: this.progress,
      target: this.level.goalTarget,
      gate: this.gate,
      gates: this.level.gates.length,
      collectibles: this.takenThisRun.length,
      collectiblesTotal: this.level.collectibles.length,
      timeLeft:
        this.level.timeLimit !== null ? Math.max(0, this.level.timeLimit - this.elapsed) : null,
      bossHp: this.level.boss ? this.level.boss.weakPoints.length - this.progress : null,
      bossMax: this.level.boss ? this.level.boss.weakPoints.length : null,
      notice: this.notice,
      result: this.result,
    };
  }

  dispose(scene: ENG.Scene) {
    scene.remove(this.root);
    this.root.traverse((o) => {
      const mesh = o as ENG.Mesh<ENG.BufferGeometry, ENG.Material | ENG.Material[]>;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const m = mesh.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    });
    this.gates.length = 0;
    this.shards.length = 0;
    this.relays.length = 0;
    this.bossCores.length = 0;
    this.bossBody = null;
    this.spin.clear();
  }
}
