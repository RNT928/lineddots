// Story-mode data contract. THREE-free so the campaign table can be read by
// any surface (menu, HUD, save helpers) without pulling in the renderer.
import type { BotDifficulty } from '../constants';
import type { Vec3 } from '../types';

// Who is talking. The story is told over comms: Kestrel (your guide), the
// Warden (the antagonist), Vantage (a rival Echo) and recovered records.
export type StorySpeaker = 'kestrel' | 'warden' | 'vantage' | 'record';

export type StoryLine = { speaker: StorySpeaker; text: string };

// A level's win condition:
//   reach  — pass every gate in order (the last gate is the exit)
//   clear  — frag a number of bots
//   shoot  — destroy glowing relay targets (bots optional)
//   boss   — break every exposed weak point on the boss
export type StoryGoal = 'reach' | 'clear' | 'shoot' | 'boss';

export type StoryGate = {
  pos: Vec3; // feet position of the ring's centre
  label: string;
};

export type StoryCollectible = {
  id: string; // stable across saves ('w1-l1-a')
  pos: Vec3;
  title: string;
  text: string; // the recovered record / log line
  // Hub records only: granted when this level is cleared (no pickup needed).
  unlockAfter?: string;
};

export type StoryBoss = {
  name: string;
  // Each weak point is a floating core you can only hit while it is exposed.
  weakPoints: Vec3[];
  // Seconds one core stays exposed before the shield moves.
  exposeSeconds: number;
};

export type StoryLevel = {
  id: string;
  world: number;
  index: number; // order inside the world (1-based)
  name: string;
  blurb: string; // one line on the level card
  brief: string; // the mission briefing
  mapId: string;
  difficulty: BotDifficulty;
  botCount: number;
  goal: StoryGoal;
  goalTarget: number; // frags (clear) / targets (shoot) / weak points (boss)
  timeLimit: number | null; // seconds; null = no clock
  spawn: Vec3;
  spawnYaw: number;
  gates: StoryGate[];
  targets: Vec3[]; // shoot-goal relay positions
  boss: StoryBoss | null;
  collectibles: StoryCollectible[];
  intro: StoryLine[];
  outro: StoryLine[];
  reward: string | null; // a reward id from campaign.ts REWARDS
};

export type StoryWorld = {
  id: number;
  name: string;
  region: string;
  blurb: string;
  accent: string;
  // Worlds 2-5 are sealed in this build: the campaign table holds their lore
  // and unlock path, but no level is authored for them yet.
  playable: boolean;
  sealNote: string;
};

export type StoryNpc = {
  id: string;
  name: string;
  role: string;
  accent: string;
  // Shown in the hub. `requires` gates the info behind a cleared level.
  lines: StoryLine[];
  requires: string | null; // level id, or null = always available
};

export type StoryReward = {
  id: string;
  name: string;
  kind: 'rail' | 'trail' | 'kill' | 'title' | 'card';
  note: string;
};

// ── HUD (the engine → React slice) ─────────────────────────────────────────
export type StoryResultHud = {
  won: boolean;
  levelId: string;
  reason: string; // 'Outpost cleared' / 'Signal lost — time out'
  seconds: number;
  kills: number;
  deaths: number;
  collectibles: string[]; // the shard ids picked up this run
};

export type StoryHud = {
  levelId: string;
  name: string;
  goal: StoryGoal;
  objective: string; // the one line under the mission name
  progress: number;
  target: number;
  gate: number;
  gates: number;
  collectibles: number;
  collectiblesTotal: number;
  timeLeft: number | null;
  bossHp: number | null;
  bossMax: number | null;
  notice: string | null; // short-lived pickup / checkpoint line
  result: StoryResultHud | null;
};
