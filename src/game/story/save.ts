// Campaign save data. Local only (localStorage): the campaign is an offline
// adventure, so it never posts to the stats server and never touches the
// multiplayer inventory. One versioned record, merged forward on read.
import { HUB_COLLECTIBLES, STORY_LEVELS, STORY_REWARDS, storyLevelsFor } from './campaign';

export const STORY_SAVE_KEY = 'lined-story-v1';

export type StorySave = {
  v: 1;
  started: boolean;
  cleared: string[]; // level ids
  collectibles: string[]; // shard ids
  seen: string[]; // dialogue / intro ids already played
  rewards: string[]; // reward ids
  deaths: number;
  updated: number;
};

const EMPTY: StorySave = {
  v: 1,
  started: false,
  cleared: [],
  collectibles: [],
  seen: [],
  rewards: [],
  deaths: 0,
  updated: 0,
};

function unique(list: unknown): string[] {
  return Array.isArray(list) ? [...new Set(list.filter((x): x is string => typeof x === 'string'))] : [];
}

// Read a save. Unknown ids are kept (a later build may know them) but never
// trusted for progression until they match a real level.
export function loadStorySave(): StorySave {
  if (typeof window === 'undefined') return { ...EMPTY };
  try {
    const raw = window.localStorage.getItem(STORY_SAVE_KEY);
    if (!raw) return { ...EMPTY };
    const p = JSON.parse(raw) as Partial<StorySave>;
    return {
      v: 1,
      started: p.started === true,
      cleared: unique(p.cleared),
      collectibles: unique(p.collectibles),
      seen: unique(p.seen),
      rewards: unique(p.rewards),
      deaths: typeof p.deaths === 'number' && Number.isFinite(p.deaths) ? Math.max(0, Math.floor(p.deaths)) : 0,
      updated: typeof p.updated === 'number' ? p.updated : 0,
    };
  } catch {
    return { ...EMPTY };
  }
}

export function writeStorySave(save: StorySave): StorySave {
  const next: StorySave = { ...save, updated: Date.now() };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORY_SAVE_KEY, JSON.stringify(next));
    } catch {
      /* private mode / quota — the run still plays, it just will not persist */
    }
  }
  return next;
}

export function resetStorySave(): StorySave {
  return writeStorySave({ ...EMPTY, updated: Date.now() });
}

export function isLevelCleared(save: StorySave, levelId: string): boolean {
  return save.cleared.includes(levelId);
}

// A level unlocks when the previous one in its world is cleared. The first
// level of a world unlocks when the previous world's last level is cleared.
export function isLevelUnlocked(save: StorySave, levelId: string): boolean {
  const level = STORY_LEVELS.find((l) => l.id === levelId);
  if (!level) return false;
  const worldLevels = storyLevelsFor(level.world);
  const first = worldLevels[0];
  if (first && first.id === level.id) return true; // world 1 is open from the start
  const idx = worldLevels.findIndex((l) => l.id === level.id);
  const prev = idx > 0 ? worldLevels[idx - 1] : null;
  return !!prev && save.cleared.includes(prev.id);
}

// Record a finished level. Returns the fields that changed, so the results
// screen can show what the run actually added.
export function recordLevelRun(
  save: StorySave,
  levelId: string,
  won: boolean,
  collectibles: readonly string[],
): { save: StorySave; newCleared: boolean; newCollectibles: string[]; reward: string | null } {
  const level = STORY_LEVELS.find((l) => l.id === levelId) ?? null;
  const newCollectibles = collectibles.filter((c) => !save.collectibles.includes(c));
  const next: StorySave = {
    ...save,
    started: true,
    collectibles: [...save.collectibles, ...newCollectibles],
    deaths: save.deaths + (won ? 0 : 1),
  };
  const newCleared = !!won && !save.cleared.includes(levelId);
  let reward: string | null = null;
  if (won) {
    if (newCleared) next.cleared = [...save.cleared, levelId];
    // Station records open as the Outpost comes back online.
    for (const hub of HUB_COLLECTIBLES) {
      if (!hub.unlockAfter || !next.cleared.includes(hub.unlockAfter)) continue;
      if (next.collectibles.includes(hub.id)) continue;
      next.collectibles = [...next.collectibles, hub.id];
      newCollectibles.push(hub.id);
    }
    const r = level?.reward ?? null;
    if (r && STORY_REWARDS[r] && !next.rewards.includes(r)) {
      next.rewards = [...next.rewards, r];
      reward = r;
    }
  }
  return { save: writeStorySave(next), newCleared, newCollectibles, reward };
}

// Mark a dialogue beat as read (the hub only plays new lines once).
export function markSeen(save: StorySave, id: string): StorySave {
  if (save.seen.includes(id)) return save;
  return writeStorySave({ ...save, seen: [...save.seen, id] });
}
