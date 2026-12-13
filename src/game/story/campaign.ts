// The campaign table: worlds, levels, NPCs, rewards and their lore.
//
// Pure data — no three.js, no DOM. The story engine (./run.ts) turns a level
// into markers and goals in the 3D world; the React hub reads the same table.
//
// Every level is hand-placed: the gate route, the relay targets, the boss cores
// and the three recoverable records sit on coordinates checked against the
// arena they use, so a route is always reachable with the normal movement kit
// (run, jump, double jump, dash, wall jump, boost).
import type {
  StoryCollectible,
  StoryLevel,
  StoryLine,
  StoryNpc,
  StoryReward,
  StoryWorld,
} from './types';
import type { Vec3 } from '../types';

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const at = (x: number, top: number, z: number): Vec3 => ({ x, y: top + 0.05, z });

export const STORY_WORLDS: readonly StoryWorld[] = [
  {
    id: 1,
    name: 'The Forgotten Outpost',
    region: 'Sector 01 · Rust Belt',
    blurb: 'A derelict signal station on the edge of the dead network. Movement, aim and the first traces of the Warden.',
    accent: '#ff9a5c',
    playable: true,
    sealNote: '',
  },
  {
    id: 2,
    name: 'The Neon District',
    region: 'Sector 02 · Glass Line',
    blurb: 'A vertical city still running on its last advertising loops. Sealed until the Outpost relay is restored.',
    accent: '#ff6fe0',
    playable: false,
    sealNote: 'The transit gate needs a live relay handshake from the Outpost.',
  },
  {
    id: 3,
    name: 'The Overgrown Complex',
    region: 'Sector 03 · Green Vault',
    blurb: 'A research facility the weather has taken back. Sealed.',
    accent: '#54e39b',
    playable: false,
    sealNote: 'No route in from here yet. The archive points to a service lift under the city.',
  },
  {
    id: 4,
    name: 'The Void Sector',
    region: 'Sector 04 · Null Frame',
    blurb: 'Where the network was cut loose from the world. Sealed.',
    accent: '#9b8cff',
    playable: false,
    sealNote: 'Nothing holds together there. You need a frame anchor first.',
  },
  {
    id: 5,
    name: 'The Core',
    region: 'Sector 00 · Origin',
    blurb: 'The room the signal comes from. Sealed until every relay is yours.',
    accent: '#ff5a6a',
    playable: false,
    sealNote: 'The Core only opens for a carrier with all five sector keys.',
  },
];

// ── rewards ───────────────────────────────────────────────────────────────
// Cosmetic only, and campaign-local: these never touch the multiplayer
// inventory, so they cannot affect fairness. Shown in the story hub.
export const STORY_REWARDS: Record<string, StoryReward> = {
  'story.rail.ember': {
    id: 'story.rail.ember',
    name: 'Ember Rail',
    kind: 'rail',
    note: 'A warm orange beam trace for story loadouts.',
  },
  'story.trail.signal': {
    id: 'story.trail.signal',
    name: 'Signal Trail',
    kind: 'trail',
    note: 'A thin cyan movement trail.',
  },
  'story.title.outpost': {
    id: 'story.title.outpost',
    name: 'Outpost Runner',
    kind: 'title',
    note: 'A story title shown in the campaign hub.',
  },
  'story.kill.warden': {
    id: 'story.kill.warden',
    name: 'Warden Shards',
    kind: 'kill',
    note: 'A shattered-shield kill burst.',
  },
  'story.card.warden': {
    id: 'story.card.warden',
    name: 'Warden Card',
    kind: 'card',
    note: 'A boss card for the campaign end screen.',
  },
};

// ── World 1 — The Forgotten Outpost ───────────────────────────────────────
// Five handcrafted entries: movement tutorial, arena sweep, aim trial,
// vertical route, then the world boss. Each uses a different arena and a
// different win condition.

const W1_L1: StoryLevel = {
  id: 'w1-l1',
  world: 1,
  index: 1,
  name: 'Wake Signal',
  blurb: 'Cross the dead refinery and wake the relay.',
  brief:
    'Kestrel has one weak signal left in the Outpost. Follow the beacons up the refinery — over the control roof, then down to the west relay.',
  mapId: 'derrick',
  difficulty: 'easy',
  botCount: 2,
  goal: 'reach',
  goalTarget: 4,
  timeLimit: 180,
  spawn: at(-2, 0, 25),
  spawnYaw: Math.PI,
  gates: [
    { pos: at(6, 0, 24), label: 'Yard beacon' },
    { pos: at(24, 0, 25), label: 'East stair' },
    { pos: at(19, 4.5, 16), label: 'Control roof' },
    { pos: at(-29.5, 0, 6), label: 'West relay' },
  ],
  targets: [],
  boss: null,
  collectibles: [
    {
      id: 'w1-l1-a',
      pos: v(-29.5, 1.2, 6),
      title: 'Shift Note 07',
      text: 'The pumps ran for nine days after the last crew left. Nobody signed the shutdown.',
    },
    {
      id: 'w1-l1-b',
      pos: v(22, 5.9, 19.5),
      title: 'Site Map',
      text: 'Someone circled the north tank farm and wrote: "the relay is under it, not on it".',
    },
    {
      id: 'w1-l1-c',
      pos: v(0, 16.2, 0),
      title: 'Crown Log',
      text: 'Boost jump off the derrick to reach the crown. The signal is strongest there.',
    },
  ],
  intro: [
    { speaker: 'kestrel', text: 'You are awake. Good. I had one carrier left and I spent it on you.' },
    { speaker: 'kestrel', text: 'This is the Outpost. Follow the blue beacons. Do not trust the quiet.' },
  ],
  outro: [
    { speaker: 'kestrel', text: 'Relay is up. That beacon went further than the Outpost.' },
    { speaker: 'warden', text: 'Unauthorised carrier on my line. You will stop now.' },
  ],
  reward: null,
};

const W1_L2: StoryLevel = {
  id: 'w1-l2',
  world: 1,
  index: 2,
  name: 'The Sweep',
  blurb: 'Clear the yard of Warden sentries.',
  brief:
    'The relay woke the sentries. Clear six of them from the container yard so Kestrel can read the next sector key.',
  mapId: 'containeryard',
  difficulty: 'medium',
  botCount: 4,
  goal: 'clear',
  goalTarget: 6,
  timeLimit: null,
  spawn: v(-28, 0.05, 9),
  spawnYaw: Math.PI / 2,
  gates: [],
  targets: [],
  boss: null,
  collectibles: [
    {
      id: 'w1-l2-a',
      pos: v(0, 15.2, 0),
      title: 'Crane Tag',
      text: 'The crane ring is the highest ground here. Climb the boost stack on the apron.',
    },
    {
      id: 'w1-l2-b',
      pos: v(-28, 8.0, 0),
      title: 'Warehouse Ledger',
      text: 'Every container left in one night. The manifest just says "returned to sender".',
    },
    {
      id: 'w1-l2-c',
      pos: v(0, 6.2, 22),
      title: 'Sentry Firmware',
      text: 'The sentries are running a patrol order older than the yard itself.',
    },
  ],
  intro: [
    { speaker: 'kestrel', text: 'Six sentries. They are slow, but they see the whole lane.' },
    { speaker: 'vantage', text: 'Another carrier. You are late, and you are loud. Good luck.' },
  ],
  outro: [
    { speaker: 'kestrel', text: 'That was Vantage. Another Echo, running its own errand.' },
    { speaker: 'kestrel', text: 'The key fragment is warm. One more trial before the gate.' },
  ],
  reward: 'story.rail.ember',
};

const W1_L3: StoryLevel = {
  id: 'w1-l3',
  world: 1,
  index: 3,
  name: 'Cold Shot',
  blurb: 'Break the relay spines before the clock runs out.',
  brief:
    'Eight relay spines are holding the Foundry door shut. They are small targets at long range. Break them in ninety seconds.',
  mapId: 'foundry',
  difficulty: 'easy',
  botCount: 0,
  goal: 'shoot',
  goalTarget: 8,
  timeLimit: 90,
  // Start on the charging bay mezzanine, looking down the hall: every spine is
  // in view or a short movement away.
  spawn: at(0, 6.5, -34),
  spawnYaw: 0,
  gates: [],
  targets: [
    v(0, 6, -14),
    v(12, 3.2, -10),
    v(-12, 3.2, 10),
    v(0, 7.5, 0),
    v(30, 6, -26),
    v(-30, 4.5, -18),
    v(0, 15, 8),
    v(20, 6, 14),
  ],
  boss: null,
  collectibles: [
    {
      id: 'w1-l3-a',
      pos: v(0, 18.7, 0),
      title: 'Trolley Record',
      text: 'The crane never stopped moving. It is still moving. Nothing is running the crane.',
    },
    {
      id: 'w1-l3-b',
      pos: v(-42, 6.2, 0),
      title: 'Conveyor Note',
      text: 'The mill kept casting the same part for eleven years after the last order.',
    },
    {
      id: 'w1-l3-c',
      pos: v(-10, 7.7, -33.5),
      title: 'Charging Bay Log',
      text: 'Something walked out of the furnace hall and the shift clock stopped.',
    },
  ],
  intro: [
    { speaker: 'kestrel', text: 'No sentries in here. Only the spines. Aim, then move.' },
    { speaker: 'record', text: 'Foundry log, final entry: the door will hold while the spines hold.' },
  ],
  outro: [
    { speaker: 'kestrel', text: 'Door is open. The Outpost is almost ours.' },
    { speaker: 'warden', text: 'You are rebuilding a road you cannot walk. Stop.' },
  ],
  reward: 'story.trail.signal',
};

const W1_L4: StoryLevel = {
  id: 'w1-l4',
  world: 1,
  index: 4,
  name: 'Gap Runner',
  blurb: 'Climb the causeway before the gate closes.',
  brief:
    'The Outpost gate is on the Causeway and it will only stay open for two minutes. Take the beacons in order and reach the top deck.',
  mapId: 'causeway',
  difficulty: 'medium',
  botCount: 2,
  goal: 'reach',
  goalTarget: 5,
  timeLimit: 120,
  spawn: at(32, 0, 21),
  spawnYaw: Math.PI,
  gates: [
    { pos: at(22, 6, 28), label: 'Island deck' },
    { pos: at(0, 6, 24), label: 'Gate arch' },
    { pos: at(0, 10.5, 0), label: 'Hub deck' },
    { pos: at(39, 10.5, 0), label: 'Keep roof' },
    { pos: at(16, 10.5, 0), label: 'Spine edge' },
  ],
  targets: [],
  boss: null,
  collectibles: [
    {
      id: 'w1-l4-a',
      pos: v(0, 18.7, 0),
      title: 'Crown Shard',
      text: 'A crown fragment. Only a boost jump from the hub deck reaches it.',
    },
    {
      id: 'w1-l4-b',
      pos: v(45, 0.95, 13),
      title: 'Rim Cache',
      text: 'A carrier hid a spare cell in the rim alley. The label is your own serial number.',
    },
    {
      id: 'w1-l4-c',
      pos: v(18, 0.95, 8),
      title: 'Lobe Marker',
      text: 'The lobes are symmetrical. So is the gate. So is every room the Warden builds.',
    },
  ],
  intro: [
    { speaker: 'kestrel', text: 'The gate is on the Causeway. Two minutes, then it seals for good.' },
    { speaker: 'vantage', text: 'I ran that route once. You will not beat my time. Try anyway.' },
  ],
  outro: [
    { speaker: 'kestrel', text: 'Gate key is yours. The Warden is holding the core room.' },
    { speaker: 'kestrel', text: 'It knows your name now. It will be waiting.' },
  ],
  reward: 'story.title.outpost',
};

const W1_L5: StoryLevel = {
  id: 'w1-l5',
  world: 1,
  index: 5,
  name: 'The Warden',
  blurb: 'Break the three cores of the Warden.',
  brief:
    'The Warden guards the Outpost core. Its shell is sealed. Wait for a core to open, hit it, then move before the shield closes.',
  mapId: 'bastion',
  difficulty: 'easy',
  botCount: 0,
  goal: 'boss',
  goalTarget: 3,
  timeLimit: null,
  spawn: at(23, 0, -25),
  spawnYaw: (Math.PI * 3) / 4,
  gates: [],
  targets: [],
  boss: {
    name: 'The Warden',
    weakPoints: [v(-18, 2.2, -10), v(18, 2.2, 10), v(0, 2.2, -22)],
    exposeSeconds: 5,
  },
  collectibles: [
    {
      id: 'w1-l5-a',
      pos: v(0, 15.2, 0),
      title: 'Crown Key',
      text: 'The Warden keeps a copy of the Outpost key on its crown. It never expected anyone up there.',
    },
  ],
  intro: [
    { speaker: 'warden', text: 'This sector is closed. You are a fault in a finished system.' },
    { speaker: 'kestrel', text: 'It can only shield one core at a time. Watch for the lit one. Move after every hit.' },
  ],
  outro: [
    { speaker: 'warden', text: 'You have opened a road for everything I kept out.' },
    { speaker: 'kestrel', text: 'Core secured. The Outpost is ours. The Neon District is next, and it is not empty.' },
  ],
  reward: 'story.kill.warden',
};

export const STORY_LEVELS: readonly StoryLevel[] = [W1_L1, W1_L2, W1_L3, W1_L4, W1_L5];

export function storyLevelById(id: string | undefined): StoryLevel | null {
  if (!id) return null;
  return STORY_LEVELS.find((l) => l.id === id) ?? null;
}

export function storyLevelsFor(world: number): readonly StoryLevel[] {
  return STORY_LEVELS.filter((l) => l.world === world).sort((a, b) => a.index - b.index);
}

// The first contact beat: shown once, the first time the story hub opens.
export const STORY_INTRO: readonly StoryLine[] = [
  { speaker: 'kestrel', text: 'You are awake. Good. I am Kestrel — the last archivist on this relay, and the only voice left on the line.' },
  { speaker: 'kestrel', text: 'Five sectors went dark at once. Not broken: sealed. Something inside the Core is holding every door shut.' },
  { speaker: 'kestrel', text: 'Start with the Outpost. Wake the relay, and the rest of the network will hear you. Take the beacons one at a time.' },
];

// The hub cast. Kestrel always has something to say; the others unlock as the
// Outpost is recovered, so the hub fills in as you progress.
export const STORY_NPCS: readonly StoryNpc[] = [
  {
    id: 'kestrel',
    name: 'Kestrel',
    role: 'Archivist · your guide',
    accent: '#6fe3ff',
    requires: null,
    lines: [
      { speaker: 'kestrel', text: 'The hub is what is left of the old relay station. It hears every sector, even the sealed ones.' },
      { speaker: 'kestrel', text: 'Take the beacons one at a time. A route you cannot walk back is not a route.' },
    ],
  },
  {
    id: 'vantage',
    name: 'Vantage',
    role: 'Rival Echo',
    accent: '#ff8fd0',
    requires: 'w1-l2',
    lines: [
      { speaker: 'vantage', text: 'You cleared the yard. Fine. I was busy in the Neon District.' },
      { speaker: 'vantage', text: 'We are both copies of someone. Only one of us gets to be the original.' },
    ],
  },
  {
    id: 'archivist',
    name: 'The Archivist',
    role: 'Recovered record',
    accent: '#ffd08a',
    requires: 'w1-l3',
    lines: [
      { speaker: 'record', text: 'Entry 44: the sectors were sealed from the inside. The order came from the Core.' },
      { speaker: 'record', text: 'Entry 45: the Warden was built to keep the door shut. It has done nothing else since.' },
    ],
  },
  {
    id: 'warden',
    name: 'The Warden',
    role: 'Antagonist',
    accent: '#ff5a6a',
    requires: 'w1-l5',
    lines: [
      { speaker: 'warden', text: 'I am not your enemy. I am the lock. You are the hand that will not stop turning it.' },
    ],
  },
];

// The hub's own shards (found by exploring the station), separate from level
// shards. They are stored as collectibles too.
// The hub's own records. They are not picked up in a level: the station opens
// them as the Outpost comes back online (unlockAfter).
export const HUB_COLLECTIBLES: readonly StoryCollectible[] = [
  {
    id: 'hub-a',
    pos: v(0, 0, 0),
    title: 'Station Plaque',
    text: 'OUTPOST 01 — relay station for the outer sectors. Decommissioned: never.',
    unlockAfter: 'w1-l1',
  },
  {
    id: 'hub-b',
    pos: v(0, 0, 0),
    title: 'Kestrel\'s Manual',
    text: 'A field guide to carrier bodies. One page is circled: "if you wake up, keep moving".',
    unlockAfter: 'w1-l3',
  },
];

export const ALL_COLLECTIBLES: readonly StoryCollectible[] = [
  ...STORY_LEVELS.flatMap((l) => l.collectibles),
  ...HUB_COLLECTIBLES,
];

export function collectibleById(id: string): StoryCollectible | null {
  return ALL_COLLECTIBLES.find((c) => c.id === id) ?? null;
}

// How many levels of each world are cleared → world completion percentage.
export function worldPercent(world: number, cleared: readonly string[]): number {
  const levels = storyLevelsFor(world);
  if (levels.length === 0) return 0;
  return levels.filter((l) => cleared.includes(l.id)).length / levels.length;
}
