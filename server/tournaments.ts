import { randomInt } from 'node:crypto';
import { sqlite } from './sqlite';
import { sendPrize, sendSystemMessage } from './rewards';
import {
  MAX_ENTRANTS,
  MIN_ENTRANTS,
  PRIZES,
  slotId,
  slotsAround,
  type TournamentStatus,
  type TournamentWire,
} from '../src/game/tournaments';

sqlite.exec(`
CREATE TABLE IF NOT EXISTS lined_tourneys (
  id        TEXT PRIMARY KEY,
  starts_at INTEGER NOT NULL,
  status    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lined_tourney_reminders (
  tid TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS lined_tourney_entries (
  tid       TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name      TEXT NOT NULL,
  PRIMARY KEY (tid, player_id)
);
CREATE TABLE IF NOT EXISTS lined_tourney_matches (
  tid     TEXT NOT NULL,
  round   INTEGER NOT NULL,
  slot    INTEGER NOT NULL,
  a       TEXT NOT NULL DEFAULT '',
  b       TEXT NOT NULL DEFAULT '',
  winner  TEXT NOT NULL DEFAULT '',
  done    INTEGER NOT NULL DEFAULT 0,
  room_id TEXT NOT NULL DEFAULT '',
  map_id  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tid, round, slot)
);
`);

export type MatchRow = {
  tid: string;
  round: number;
  slot: number;
  a: string;
  b: string;
  winner: string;
  done: number;
  room_id: string;
  map_id: string;
};
type TourneyRow = { id: string; starts_at: number; status: TournamentStatus };
type EntryRow = { player_id: string; name: string };

const q = (sql: string) => sqlite.prepare(sql);

const ensureSlots = (now: number) => {
  for (const startsAt of slotsAround(now)) {
    if (startsAt <= now) continue;
    q(`INSERT INTO lined_tourneys (id, starts_at, status) VALUES (?, ?, 'open') ON CONFLICT DO NOTHING`).run(slotId(startsAt), startsAt);
  }
};

const tourney = (id: string) => q(`SELECT * FROM lined_tourneys WHERE id = ?`).get(id) as TourneyRow | undefined;
const entriesOf = (tid: string) => q(`SELECT player_id, name FROM lined_tourney_entries WHERE tid = ?`).all(tid) as EntryRow[];
const matchesOf = (tid: string) => q(`SELECT * FROM lined_tourney_matches WHERE tid = ? ORDER BY round, slot`).all(tid) as MatchRow[];

export function setEntry(tid: unknown, playerId: string, name: string, joining: boolean, now = Date.now()): string {
  ensureSlots(now);
  const t = typeof tid === 'string' ? tourney(tid) : undefined;
  if (!t || t.status !== 'open' || t.starts_at <= now) return 'Sign-up is closed.';
  if (!joining) {
    q(`DELETE FROM lined_tourney_entries WHERE tid = ? AND player_id = ?`).run(t.id, playerId);
    return '';
  }
  const entries = entriesOf(t.id);
  if (entries.some((e) => e.player_id === playerId)) return '';
  if (entries.length >= MAX_ENTRANTS) return 'This tournament is full.';
  q(`INSERT INTO lined_tourney_entries (tid, player_id, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(t.id, playerId, name);
  return '';
}

export function listTournaments(playerId: string, now = Date.now()): TournamentWire[] {
  ensureSlots(now);
  return slotsAround(now).flatMap((startsAt) => {
    const t = tourney(slotId(startsAt));
    if (!t) return [];
    const entries = entriesOf(t.id);
    const names = new Map(entries.map((e) => [e.player_id, e.name]));
    const name = (id: string) => names.get(id) ?? '';
    const matches = matchesOf(t.id);
    const mine = playerId ? matches.find((m) => !m.done && m.room_id && (m.a === playerId || m.b === playerId)) : undefined;
    const last = matches[matches.length - 1];
    return [{
      id: t.id,
      startsAt: t.starts_at,
      status: t.status,
      entrants: entries.length,
      joined: names.has(playerId),
      matches: matches.map((m) => ({ round: m.round, slot: m.slot, a: name(m.a), b: name(m.b), winner: name(m.winner) })),
      champion: t.status === 'done' && last ? name(last.winner) : '',
      myRoom: mine ? { roomId: mine.room_id, mapId: mine.map_id } : null,
    }];
  });
}

const finishMatch = (tid: string, round: number, slot: number, winner: string): boolean => {
  const done = q(`UPDATE lined_tourney_matches SET winner = ?, done = 1 WHERE tid = ? AND round = ? AND slot = ? AND done = 0`).run(winner, tid, round, slot);
  if (!done.changes) return false;
  const column = slot % 2 === 0 ? 'a' : 'b';
  q(`UPDATE lined_tourney_matches SET ${column} = ? WHERE tid = ? AND round = ? AND slot = ?`).run(winner, tid, round + 1, Math.floor(slot / 2));
  return true;
};

const advance = (tid: string) => {
  for (;;) {
    const all = matchesOf(tid);
    const m = all.find((x) => {
      if (x.done || (x.a && x.b)) return false;
      const feeders = all.filter((f) => f.round === x.round - 1 && Math.floor(f.slot / 2) === x.slot);
      return feeders.every((f) => f.done);
    });
    if (!m) return;
    finishMatch(tid, m.round, m.slot, m.a || m.b);
  }
};

const payOut = (tid: string) => {
  const all = matchesOf(tid);
  const final = all[all.length - 1];
  if (!final?.done) return;
  const claimed = q(`UPDATE lined_tourneys SET status = 'done' WHERE id = ? AND status = 'live'`).run(tid);
  if (!claimed.changes) return;
  const loser = (m: MatchRow) => (m.winner === m.a ? m.b : m.a);
  if (final.winner) sendPrize(final.winner, 'Tournament champion', PRIZES.champion, 1);
  if (final.winner && loser(final)) sendPrize(loser(final), 'Tournament runner-up', PRIZES.runnerUp, 0);
  for (const m of all.filter((x) => x.round === final.round - 1)) {
    if (m.winner && loser(m)) sendPrize(loser(m), 'Tournament semifinalist', PRIZES.semifinal, 0);
  }
};

const start = (tid: string) => {
  const ids = entriesOf(tid).map((e) => e.player_id);
  if (ids.length < MIN_ENTRANTS) {
    q(`UPDATE lined_tourneys SET status = 'cancelled' WHERE id = ?`).run(tid);
    return;
  }
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  let size = 2;
  while (size < ids.length) size *= 2;
  const byes = size - ids.length;
  const insert = q(`INSERT INTO lined_tourney_matches (tid, round, slot, a, b) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  let next = 0;
  for (let slot = 0; slot < size / 2; slot++) {
    const a = ids[next++] ?? '';
    const b = slot < byes ? '' : (ids[next++] ?? '');
    insert.run(tid, 0, slot, a, b);
  }
  for (let round = 1, count = size / 4; count >= 1; round++, count /= 2) {
    for (let slot = 0; slot < count; slot++) insert.run(tid, round, slot, '', '');
  }
  q(`UPDATE lined_tourneys SET status = 'live' WHERE id = ?`).run(tid);
  advance(tid);
};

export function recordWinner(tid: string, round: number, slot: number, winner: string): void {
  if (!finishMatch(tid, round, slot, winner)) return;
  advance(tid);
  payOut(tid);
}

export function setMatchRoom(m: MatchRow, roomId: string, mapId: string): void {
  q(`UPDATE lined_tourney_matches SET room_id = ?, map_id = ? WHERE tid = ? AND round = ? AND slot = ?`).run(roomId, mapId, m.tid, m.round, m.slot);
}

export function readyMatches(now = Date.now()): MatchRow[] {
  ensureSlots(now);
  const due = q(`SELECT * FROM lined_tourneys WHERE status = 'open' AND starts_at <= ?`).all(now) as TourneyRow[];
  for (const t of due) start(t.id);
  return q(
    `SELECT m.* FROM lined_tourney_matches m JOIN lined_tourneys t ON t.id = m.tid
     WHERE t.status = 'live' AND m.done = 0 AND m.a != '' AND m.b != ''`,
  ).all() as MatchRow[];
}

const REMINDER_LEAD_MS = 10 * 60_000;

export function sendReminders(now = Date.now()): void {
  const soon = q(`SELECT * FROM lined_tourneys WHERE status = 'open' AND starts_at > ? AND starts_at <= ?`).all(now, now + REMINDER_LEAD_MS) as TourneyRow[];
  for (const t of soon) {
    const claimed = q(`INSERT INTO lined_tourney_reminders (tid) VALUES (?) ON CONFLICT DO NOTHING`).run(t.id);
    if (!claimed.changes) continue;
    for (const e of entriesOf(t.id)) {
      sendSystemMessage(
        e.player_id,
        'Tournament starting soon',
        'Your tournament starts in about 10 minutes. Open Tournaments from the main menu when it begins to play your match.',
        'Lined Tournaments',
        now,
      );
    }
  }
}
