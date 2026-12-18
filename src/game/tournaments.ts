export const SLOTS_UTC = [1, 5, 9, 13, 17];
export const MAX_ENTRANTS = 16;
export const MIN_ENTRANTS = 4;
export const MIN_GAMES_TO_ENTER = 5;
export const JOIN_WINDOW_MS = 90_000;
export const MATCH_LIMIT_MS = 10 * 60_000;
export const PRIZES = { champion: 1500, runnerUp: 750, semifinal: 300 } as const;

export type TournamentStatus = 'open' | 'live' | 'done' | 'cancelled';
export type TournamentMatch = { round: number; slot: number; a: string; b: string; winner: string };
export type TournamentWire = {
  id: string;
  startsAt: number;
  status: TournamentStatus;
  entrants: number;
  joined: boolean;
  matches: TournamentMatch[];
  champion: string;
  myRoom: { roomId: string; mapId: string } | null;
};

const DAY_MS = 86_400_000;

export const slotId = (startsAt: number) => `t-${startsAt}`;

export function slotsAround(now: number): number[] {
  const today = now - (now % DAY_MS);
  const all = [-1, 0, 1].flatMap((d) => SLOTS_UTC.map((h) => today + d * DAY_MS + h * 3_600_000));
  const next = all.findIndex((t) => t > now);
  return all.slice(Math.max(0, next - 2), next + 5);
}
