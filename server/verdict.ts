// Verdict — player review of anti-cheat cases.
//
// The anti-cheat guards (server/lined-game.ts) drop bad input and
// server/anticheat.ts records what tripped. Enforcement (./anticheat-enforce.ts)
// turns that evidence into a kick or a ban. This module adds the human read on
// top: vetted players look at the evidence for a closed case and say whether the
// player was cheating, and by which method.
//
// Access is earned, not granted:
//   eligibility — signed in, never banned (is_banned = 0 AND banned_at = 0).
//   entrance exam — 10 dossiers whose answer the anti-cheat already knows. 8/10
//     passes. A failed exam locks the reviewer out for EXAM_RETAKE_MS.
//   accuracy — every closed case is graded against the anti-cheat's own ground
//     truth, so a reviewer has a live accuracy score (the exam seeds it).
//
// Cases carry ground truth from the anti-cheat itself, never from another
// reviewer: a case opened by an enforcement action is 'cheat', and a control
// case opened from the same match on a player who tripped nothing is 'clean'.
// Reviews are therefore gradeable immediately instead of waiting for a consensus
// that might itself be wrong.
//
// XP is paid only for the job that matters: a case that CLOSED with the player
// confirmed cheating, and a reviewer who called it. Clean cases earn accuracy,
// never XP — otherwise voting "cheat" on everything would farm XP.
//
// Clean accounts that keep a good accuracy earn two titles that exist nowhere
// else: they are entitlements (not items), so they cannot be transferred, traded
// or listed on the market.

import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { sqlite } from './sqlite';
import { findUserById, grantBonusXp, logEvent } from './db';
import {
  DETECTION_LABEL,
  detectionsForPlayer,
  detectionsSince,
  type DetectionKind,
} from './anticheat';
import { ARENA_NET } from '../src/game/arena-data';
import { summarizeReplay } from '../src/game/replay-codec';
import { buildExamReplay } from './exam-replay';

// ── Policy ───────────────────────────────────────────────────────────────────
export const EXAM_SIZE = 10;
export const EXAM_PASS = 8;
export const EXAM_RETAKE_MS = 24 * 60 * 60_000; // locked out this long after a fail
export const EXAM_TTL_MS = 45 * 60_000; // an unfinished exam expires
export const CASE_TTL_MS = 24 * 60 * 60_000; // how long a live case accepts votes
const MAX_OPEN_CASES = 60; // queue depth cap, so a flood cannot starve the list
const MAX_CLOSED_KEEP_MS = 14 * 24 * 60 * 60_000;
const DEDUPE_MS = 30 * 60_000; // one case per target per window
const EVIDENCE_WINDOW_MS = 10 * 60_000; // detections that make the dossier
const XP_CHEAT_CORRECT = 60; // a confirmed cheater called correctly
const XP_METHOD_EACH = 15; // per method the reviewer also identified
const XP_METHOD_CAP = 45; // at most three method bonuses
const SWEEP_MS = 60_000;
const VERIFY_RETENTION_MS = 180 * 24 * 60 * 60_000;

// The methods a reviewer can flag. They are the anti-cheat's own signals, so a
// verdict is expressed in the vocabulary the detector already grades.
export const VERDICT_METHODS: readonly { id: DetectionKind; label: string }[] = [
  { id: 'move-speed', label: 'Speed / movement' },
  { id: 'shot-origin', label: 'Shot through cover' },
  { id: 'fire-rate', label: 'Rapid fire' },
  { id: 'frag-rate', label: 'Frag spam' },
  { id: 'msg-flood', label: 'Message flood' },
  { id: 'chat-rate', label: 'Chat spam' },
];

// Exclusive, unobtainable rewards. Entitlements, never item instances: nothing
// to gift, trade or list on the market. Thresholds are checked live in
// server/economy.ts (entitlementsFor) from the verifier row.
export const VERDICT_TITLES: readonly { id: string; judged: number; accuracy: number }[] = [
  { id: 'title.verdict', judged: 10, accuracy: 70 },
  { id: 'title.arbiter', judged: 50, accuracy: 85 },
];

// ── Schema ───────────────────────────────────────────────────────────────────
sqlite.exec(`
CREATE TABLE IF NOT EXISTS lined_verdict_cases (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,             -- exam | live | control
  target_id   TEXT NOT NULL DEFAULT '',
  target_name TEXT NOT NULL DEFAULT '',
  room_name   TEXT NOT NULL DEFAULT '',
  map_id      TEXT NOT NULL DEFAULT '',
  mode        TEXT NOT NULL DEFAULT '',
  dossier     TEXT NOT NULL,             -- JSON Dossier (evidence, scoreboard, note)
  truth       TEXT NOT NULL,             -- cheat | clean (the anti-cheat's answer)
  methods     TEXT NOT NULL DEFAULT '[]',-- JSON DetectionKind[] for a cheat case
  source      TEXT NOT NULL DEFAULT '',  -- enforcement | exam | control
  created_at  INTEGER NOT NULL,
  closes_at   INTEGER NOT NULL,
  state       TEXT NOT NULL DEFAULT 'open' -- open | closed
);
CREATE INDEX IF NOT EXISTS idx_verdict_cases_state ON lined_verdict_cases(state, closes_at);
CREATE INDEX IF NOT EXISTS idx_verdict_cases_target ON lined_verdict_cases(target_id, created_at);

CREATE TABLE IF NOT EXISTS lined_verdict_votes (
  case_id    TEXT NOT NULL,
  account_id TEXT NOT NULL,
  verdict    TEXT NOT NULL,             -- cheat | clean
  methods    TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  graded     INTEGER NOT NULL DEFAULT 0,
  correct    INTEGER NOT NULL DEFAULT 0,
  xp         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (case_id, account_id)
);
CREATE INDEX IF NOT EXISTS idx_verdict_votes_account ON lined_verdict_votes(account_id, created_at);

-- Server-recorded match footage for a case (room-replay.ts exports it). Stored
-- gzipped and served only to verified reviewers, never publicly linkable: the
-- accused's gameplay is evidence, not content.
CREATE TABLE IF NOT EXISTS lined_verdict_replays (
  case_id     TEXT PRIMARY KEY,
  map_id      TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  raw_bytes   INTEGER NOT NULL DEFAULT 0,
  data        BLOB NOT NULL,             -- gzipped replay-codec binary
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_verdict_replays_created ON lined_verdict_replays(created_at);

-- Constructed practice clips an active reviewer asked for. Kept apart from the
-- verifier row so practice can never move accuracy or XP, and the case ids here
-- are the only extra ids that may read an 'exam' replay.
CREATE TABLE IF NOT EXISTS lined_verdict_practice (
  account_id TEXT PRIMARY KEY,
  case_ids   TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lined_verdict_verifiers (
  account_id TEXT PRIMARY KEY,
  status     TEXT NOT NULL DEFAULT 'none', -- none | failed | active
  exam_score INTEGER NOT NULL DEFAULT -1,
  exam_at    INTEGER NOT NULL DEFAULT 0,
  retake_at  INTEGER NOT NULL DEFAULT 0,
  exam_cases TEXT NOT NULL DEFAULT '[]',   -- JSON case ids of the open exam
  judged     INTEGER NOT NULL DEFAULT 0,
  correct    INTEGER NOT NULL DEFAULT 0,
  xp         INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`);

// ── Types ────────────────────────────────────────────────────────────────────
export type VerdictEvidence = { kind: DetectionKind; label: string; detail: string; at: number };
export type VerdictScoreLine = { name: string; frags: number; deaths: number };
export type VerdictDossier = {
  evidence: VerdictEvidence[];
  score: VerdictScoreLine[];
  durationMs: number;
  note: string;
};
export type VerdictCase = {
  id: string;
  kind: 'exam' | 'live' | 'control';
  target: string;
  room: string;
  map: string;
  mode: string;
  openedAt: number;
  closesAt: number;
  dossier: VerdictDossier;
  hasReplay: boolean; // server-recorded match footage is attached to this case
  mine?: boolean; // the reviewer judged this one already
};
export type VerdictVerifier = {
  status: 'none' | 'failed' | 'active';
  judged: number;
  correct: number;
  accuracy: number; // 0..100, integers
  xp: number;
  examScore: number;
  retakeAt: number;
  titles: string[];
};
// A practice case is an exam-style dossier whose answer is revealed to the
// reviewer: there is nothing to grade, the point is to rewatch the read.
export type VerdictPracticeCase = VerdictCase & {
  truth: 'cheat' | 'clean';
  methods: string[];
};
export type VerdictState = {
  eligible: boolean;
  reason: '' | 'sign_in' | 'banned';
  verifier: VerdictVerifier;
  exam: VerdictCase[] | null; // the open exam's dossiers, if one is running
  cases: VerdictCase[];
  practice: VerdictPracticeCase[]; // constructed clips the reviewer asked for
  pending: number;
  constants: { examSize: number; examPass: number; retakeMs: number };
};

export type CaseRow = {
  id: string;
  kind: string;
  target_id: string;
  target_name: string;
  room_name: string;
  map_id: string;
  mode: string;
  dossier: string;
  truth: string;
  methods: string;
  source: string;
  created_at: number;
  closes_at: number;
  state: string;
};
type VoteRow = {
  case_id: string;
  account_id: string;
  verdict: string;
  methods: string;
  created_at: number;
  graded: number;
  correct: number;
  xp: number;
};
type VerifierRow = {
  account_id: string;
  status: string;
  exam_score: number;
  exam_at: number;
  retake_at: number;
  exam_cases: string;
  judged: number;
  correct: number;
  xp: number;
  created_at: number;
  updated_at: number;
};

export const json = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const newCaseId = (): string => randomBytes(9).toString('base64url');

const clampInt = (v: unknown, lo: number, hi: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo;
};

// ── Ground-truth dossiers (the entrance exam) ────────────────────────────────
// The exam cannot use a live case (nobody has reviewed one yet), so it draws
// from the anti-cheat's own known answers: match dossiers built from the guard
// vocabulary. Cheat dossiers carry the detection lines the guards would have
// written; clean dossiers have no signals at all. Half of each, shuffled, so
// guessing "cheat" every time fails the 8/10 bar.
const CHEAT_TEMPLATES: readonly { kind: DetectionKind; detail: string }[] = [
  { kind: 'move-speed', detail: 'position upload 3.4× the movement cap over 380ms' },
  { kind: 'move-speed', detail: '9 consecutive position uploads above the speed clamp' },
  { kind: 'move-speed', detail: 'crossed 18m in 240ms (cap 7.4m/s for the full window)' },
  { kind: 'fire-rate', detail: 'rail 38ms after the last shot (cooldown 950ms)' },
  { kind: 'fire-rate', detail: 'rail 44ms after the last shot (cooldown 950ms)' },
  { kind: 'fire-rate', detail: 'blade 90ms after the last swing (cooldown 480ms)' },
  { kind: 'shot-origin', detail: 'shot rail from 6.8m off the server eye (cap 2.5m)' },
  { kind: 'shot-origin', detail: 'frag thrown from 5.1m off the server eye (cap 2.5m)' },
  { kind: 'frag-rate', detail: 'frag 260ms after the last throw (recharge 9000ms)' },
  { kind: 'msg-flood', detail: '240 messages in 10000ms (cap 60) — socket closed' },
];

const MAPS = ['causeway', 'reactor', 'lounge', 'foundry', 'containeryard'];
const MODES = ['ffa', 'tdm', 'ctf', 'gungame', 'duel'];
const NAMES = ['Vex', 'Sable', 'Kilo', 'Rook', 'Pyre', 'Nyx', 'Tarn', 'Onyx', 'Kestrel', 'Mote'];

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

function shuffled<T>(list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function scoreboard(target: string, cheat: boolean): VerdictScoreLine[] {
  const others = shuffled(NAMES.filter((n) => n !== target)).slice(0, 3);
  const top = cheat ? 31 + Math.floor(Math.random() * 12) : 12 + Math.floor(Math.random() * 12);
  return [
    { name: target, frags: top, deaths: cheat ? 3 + Math.floor(Math.random() * 5) : 14 + Math.floor(Math.random() * 8) },
    ...others.map((n) => ({
      name: n,
      frags: 6 + Math.floor(Math.random() * 16),
      deaths: 10 + Math.floor(Math.random() * 12),
    })),
  ].sort((a, b) => b.frags - a.frags);
}

function examCase(cheat: boolean): { dossier: VerdictDossier; truth: 'cheat' | 'clean'; methods: DetectionKind[] } {
  const target = pick(NAMES);
  const evidence: VerdictEvidence[] = [];
  const methods = new Set<DetectionKind>();
  if (cheat) {
    const count = 1 + Math.floor(Math.random() * 3);
    for (const t of shuffled(CHEAT_TEMPLATES).slice(0, count)) {
      methods.add(t.kind);
      evidence.push({
        kind: t.kind,
        label: DETECTION_LABEL[t.kind],
        detail: t.detail,
        at: Math.floor(Math.random() * 8 * 60_000) + 5_000,
      });
    }
    evidence.sort((a, b) => a.at - b.at);
  }
  return {
    dossier: {
      evidence,
      score: scoreboard(target, cheat),
      // The practice clip is 20s; the dossier reports what a reviewer can watch.
      durationMs: 20_000,
      note: cheat ? '' : 'Guard summary: no signal tripped for this player.',
    },
    truth: cheat ? 'cheat' : 'clean',
    methods: [...methods],
  };
}

// ── Verifier row ─────────────────────────────────────────────────────────────
const verifierStmt = sqlite.prepare(`SELECT * FROM lined_verdict_verifiers WHERE account_id = ?`);
export const caseStmt = sqlite.prepare(`SELECT * FROM lined_verdict_cases WHERE id = ?`);
const replayExistsStmt = sqlite.prepare(`SELECT 1 FROM lined_verdict_replays WHERE case_id = ? LIMIT 1`);
export const replayStmt = sqlite.prepare(`SELECT map_id, duration_ms, data FROM lined_verdict_replays WHERE case_id = ?`);
const practiceStmt = sqlite.prepare(`SELECT case_ids FROM lined_verdict_practice WHERE account_id = ?`);

export function verifierRow(accountIdIn: string): VerifierRow {
  const existing = verifierStmt.get(accountIdIn) as VerifierRow | undefined;
  if (existing) return existing;
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO lined_verdict_verifiers (account_id, status, created_at, updated_at)
       VALUES (?, 'none', ?, ?)`,
    )
    .run(accountIdIn, now, now);
  return verifierStmt.get(accountIdIn) as VerifierRow;
}

function accuracyOf(row: VerifierRow): number {
  return row.judged > 0 ? Math.round((row.correct / row.judged) * 100) : 0;
}

function titlesFor(row: VerifierRow): string[] {
  const acc = accuracyOf(row);
  return VERDICT_TITLES.filter((t) => row.judged >= t.judged && acc >= t.accuracy).map((t) => t.id);
}

export function publicVerifier(row: VerifierRow): VerdictVerifier {
  return {
    status: row.status === 'active' || row.status === 'failed' ? row.status : 'none',
    judged: row.judged,
    correct: row.correct,
    accuracy: accuracyOf(row),
    xp: row.xp,
    examScore: row.exam_score,
    retakeAt: row.retake_at,
    titles: titlesFor(row),
  };
}

// ── Eligibility ──────────────────────────────────────────────────────────────
// A clean account: signed in, not banned now, and never banned before. The
// verdict queue is a trust role, so an account with a ban on its record (even a
// lifted one) is out, and enforcement-action accounts are excluded by the same
// flag because a ban sets it.
export function verdictEligibility(accountIdIn: string): { eligible: boolean; reason: '' | 'sign_in' | 'banned' } {
  if (!accountIdIn) return { eligible: false, reason: 'sign_in' };
  const user = findUserById(accountIdIn);
  if (!user) return { eligible: false, reason: 'sign_in' };
  if (user.isBanned || user.bannedAt > 0) return { eligible: false, reason: 'banned' };
  return { eligible: true, reason: '' };
}

// ── Case rows → wire ─────────────────────────────────────────────────────────
function toCase(row: CaseRow, mine = false): VerdictCase {
  // An exam dossier's clip is built, not recorded, so make sure it exists before
  // the wire says whether the card has one. This closes the one path that could
  // report "no clip" for a dossier whose clip was dropped or never built.
  if (row.kind === 'exam') ensureExamClip(row);
  return {
    id: row.id,
    kind: row.kind === 'exam' ? 'exam' : row.kind === 'control' ? 'control' : 'live',
    target: row.target_name,
    room: row.room_name,
    map: row.map_id,
    mode: row.mode,
    openedAt: row.created_at,
    closesAt: row.closes_at,
    dossier: json<VerdictDossier>(row.dossier, { evidence: [], score: [], durationMs: 0, note: '' }),
    hasReplay: !!replayExistsStmt.get(row.id),
    mine,
  };
}

function insertCase(c: {
  kind: 'exam' | 'live' | 'control';
  targetId: string;
  targetName: string;
  roomName: string;
  mapId: string;
  mode: string;
  dossier: VerdictDossier;
  truth: 'cheat' | 'clean';
  methods: DetectionKind[];
  source: string;
  now: number;
  ttlMs: number;
}): string {
  const id = newCaseId();
  sqlite
    .prepare(
      `INSERT INTO lined_verdict_cases
         (id, kind, target_id, target_name, room_name, map_id, mode, dossier, truth, methods, source, created_at, closes_at, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
    )
    .run(
      id,
      c.kind,
      c.targetId,
      c.targetName,
      c.roomName,
      c.mapId,
      c.mode,
      JSON.stringify(c.dossier),
      c.truth,
      JSON.stringify(c.methods),
      c.source,
      c.now,
      c.now + c.ttlMs,
    );
  return id;
}

// ── Live cases from the anti-cheat ──────────────────────────────────────────
export type VerdictCaseInput = {
  accountId: string;
  name: string;
  roomName?: string;
  mapId?: string;
  mode?: string;
  peers?: { accountId: string; name: string }[];
  // The room's server-side recording, exported per account (the bytes ride that
  // account's eyes). Called at most once per case, and never by a client.
  replayFor?: (accountId: string) => Uint8Array | null;
};

// Store a case's footage. Best-effort: a case with no replay is still a case.
function storeCaseReplay(caseId: string, bytes: Uint8Array | null | undefined, mapId: string): void {
  if (!bytes || bytes.length === 0) return;
  try {
    const summary = summarizeReplay(bytes);
    if (!summary) return;
    const gz = gzipSync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO lined_verdict_replays (case_id, map_id, duration_ms, raw_bytes, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(caseId, mapId, summary.durationMs, bytes.length, gz, Date.now());
  } catch (err) {
    console.warn('[verdict] could not store the replay:', err instanceof Error ? err.message : String(err));
  }
}

// Called by the game server when enforcement acts on an account (kick or ban).
// Two cases come out of one match: the offender's (truth 'cheat', with the
// evidence that earned the action) and a control from a teammate/opponent who
// tripped nothing in the same window (truth 'clean'). The control is what makes
// the queue gradeable: a reviewer who votes "cheat" on everything scores badly.
export function queueVerdictCase(input: VerdictCaseInput): void {
  const now = Date.now();
  const target = input.accountId;
  if (!target) return; // guests have no account to judge
  try {
    const openCount = (
      sqlite.prepare(`SELECT COUNT(*) AS n FROM lined_verdict_cases WHERE state = 'open'`).get() as { n: number }
    ).n;
    if (openCount >= MAX_OPEN_CASES) return;
    const duplicate = sqlite
      .prepare(
        `SELECT 1 FROM lined_verdict_cases WHERE target_id = ? AND state = 'open' AND created_at > ? LIMIT 1`,
      )
      .get(target, now - DEDUPE_MS);
    if (duplicate) return;

    const window = detectionsSince(target, now - EVIDENCE_WINDOW_MS);
    if (window.total === 0) return;
    const detail = detectionsForPlayer(target, 6);
    const trusted = detail.lines
      .filter((d) => d.ts >= now - EVIDENCE_WINDOW_MS)
      .map((d): VerdictEvidence => ({
        kind: d.kind,
        label: DETECTION_LABEL[d.kind],
        detail: d.detail,
        at: Math.max(0, now - d.ts),
      }));
    const methods = (Object.keys(window.counts) as DetectionKind[]).filter((k) => (window.counts[k] ?? 0) > 0);

    const liveCaseId = insertCase({
      kind: 'live',
      targetId: target,
      targetName: input.name,
      roomName: input.roomName ?? '',
      mapId: input.mapId ?? '',
      mode: input.mode ?? '',
      dossier: {
        evidence: trusted,
        score: [],
        durationMs: 0,
        note: `${window.total} signal${window.total === 1 ? '' : 's'} in the last 10 minutes.`,
      },
      truth: 'cheat',
      methods,
      source: 'enforcement',
      now,
      ttlMs: CASE_TTL_MS,
    });
    storeCaseReplay(liveCaseId, input.replayFor?.(target), input.mapId ?? '');

    // One control per offender case, from the same match. The peer must have
    // tripped nothing in the window, which is the anti-cheat's answer of record
    // for "this player is clean" — the same evidence standard that opened the
    // case above.
    const peer = (input.peers ?? []).find(
      (p) => p.accountId && p.accountId !== target && detectionsSince(p.accountId, now - EVIDENCE_WINDOW_MS).total === 0,
    );
    if (peer) {
      const controlCaseId = insertCase({
        kind: 'control',
        targetId: peer.accountId,
        targetName: peer.name,
        roomName: input.roomName ?? '',
        mapId: input.mapId ?? '',
        mode: input.mode ?? '',
        dossier: {
          evidence: [],
          score: [],
          durationMs: 0,
          note: 'Guard summary: no signal tripped for this player in this match.',
        },
        truth: 'clean',
        methods: [],
        source: 'control',
        now,
        ttlMs: CASE_TTL_MS,
      });
      storeCaseReplay(controlCaseId, input.replayFor?.(peer.accountId), input.mapId ?? '');
    }
  } catch (err) {
    // The review queue must never break a live match.
    console.warn('[verdict] could not open a case:', err instanceof Error ? err.message : String(err));
  }
}

// ── Exam ─────────────────────────────────────────────────────────────────────
export type ExamAnswer = { caseId: string; verdict: 'cheat' | 'clean'; methods?: string[] };
export type ExamResult = { passed: boolean; score: number; total: number; retakeAt: number };

// Build a dossier's clip if it does not have one yet. Exams drawn before the
// clip builder shipped (or restored from an unfinished attempt) would otherwise
// sit on a dead "No clip was built for this case" card forever: an unfinished
// exam is resumed rather than redrawn, so nothing ever rebuilt them.
export function ensureExamClip(row: CaseRow): void {
  if (replayExistsStmt.get(row.id)) return;
  // Older exam dossiers may name maps that no longer exist; the arena data is
  // what the viewer can actually render, so use it and keep the label honest.
  const mapId = row.map_id && row.map_id in ARENA_NET ? row.map_id : 'causeway';
  if (mapId !== row.map_id) {
    sqlite.prepare(`UPDATE lined_verdict_cases SET map_id = ? WHERE id = ?`).run(mapId, row.id);
    row.map_id = mapId;
  }
  const bytes = buildExamReplay({
    mapId,
    target: row.target_name || 'Player',
    cheat: row.truth === 'cheat',
    methods: json<string[]>(row.methods, []),
  });
  // A dossier with no clip is a dead card, so leave a trace of why it failed.
  if (!bytes) console.warn('[verdict] exam clip could not be built:', row.id, mapId);
  storeCaseReplay(row.id, bytes, mapId);
}

function examCasesFor(row: VerifierRow): VerdictCase[] {
  const ids = json<string[]>(row.exam_cases, []);
  if (ids.length === 0) return [];
  const cases: VerdictCase[] = [];
  for (const id of ids) {
    const r = caseStmt.get(id) as CaseRow | undefined;
    if (!r) continue;
    ensureExamClip(r);
    cases.push(toCase(r));
  }
  return cases;
}

export function startExam(accountIdIn: string): { ok: true; cases: VerdictCase[] } | { ok: false; error: string; retakeAt?: number } {
  const row = verifierRow(accountIdIn);
  const now = Date.now();
  if (row.status === 'active') return { ok: false, error: 'already_verified' };
  if (row.retake_at > now) return { ok: false, error: 'exam_locked', retakeAt: row.retake_at };

  // Resume an unexpired exam instead of paying for a whole new draw.
  const open = examCasesFor(row);
  if (open.length === EXAM_SIZE && row.exam_at + EXAM_TTL_MS > now) return { ok: true, cases: open };

  const ids: string[] = [];
  const truths = shuffled([...Array(EXAM_SIZE)].map((_, i) => i < EXAM_SIZE / 2));
  for (const cheat of truths) {
    const c = examCase(cheat);
    const target = c.dossier.score[0]?.name ?? 'Player';
    const mapId = pick(MAPS);
    const caseId = insertCase({
      kind: 'exam',
      targetId: '',
      targetName: target,
      roomName: `Exam ${ids.length + 1}`,
      mapId,
      mode: pick(MODES),
      dossier: c.dossier,
      truth: c.truth,
      methods: c.methods,
      source: 'exam',
      now,
      ttlMs: EXAM_TTL_MS,
    });
    // A short constructed clip so the exam teaches the same read the live queue
    // asks for: watch the movement/beams, then call it.
    storeCaseReplay(
      caseId,
      buildExamReplay({ mapId, target, cheat: c.truth === 'cheat', methods: c.methods }),
      mapId,
    );
    ids.push(caseId);
  }
  sqlite
    .prepare(`UPDATE lined_verdict_verifiers SET exam_cases = ?, exam_at = ?, exam_score = -1, updated_at = ? WHERE account_id = ?`)
    .run(JSON.stringify(ids), now, now, accountIdIn);
  return { ok: true, cases: examCasesFor(verifierRow(accountIdIn)) };
}

export function submitExam(accountIdIn: string, answers: ExamAnswer[]): ExamResult | { error: string } {
  const row = verifierRow(accountIdIn);
  const now = Date.now();
  if (row.status === 'active') return { error: 'already_verified' };
  if (row.status === 'failed' && row.retake_at > now) return { error: 'exam_locked' };
  const ids = json<string[]>(row.exam_cases, []);
  if (ids.length !== EXAM_SIZE || row.exam_at + EXAM_TTL_MS <= now) return { error: 'exam_expired' };

  const given = new Map<string, 'cheat' | 'clean'>();
  for (const a of answers) {
    if (!ids.includes(a.caseId)) continue;
    if (a.verdict !== 'cheat' && a.verdict !== 'clean') continue;
    given.set(a.caseId, a.verdict);
  }
  if (given.size !== ids.length) return { error: 'incomplete' };

  let score = 0;
  for (const id of ids) {
    const c = caseStmt.get(id) as CaseRow | undefined;
    if (!c) continue;
    if (given.get(id) === c.truth) score += 1;
  }
  const passed = score >= EXAM_PASS;
  sqlite
    .prepare(
      `UPDATE lined_verdict_verifiers
          SET status = ?, exam_score = ?, exam_at = ?, retake_at = ?, exam_cases = '[]',
              judged = ?, correct = ?, updated_at = ?
        WHERE account_id = ?`,
    )
    .run(
      passed ? 'active' : 'failed',
      score,
      now,
      passed ? 0 : now + EXAM_RETAKE_MS,
      passed ? score : 0,
      passed ? score : 0,
      now,
      accountIdIn,
    );
  // Exam dossiers are practice: drop them (and their clips) so they never
  // appear in the queue.
  for (const id of ids) {
    sqlite.prepare(`DELETE FROM lined_verdict_cases WHERE id = ?`).run(id);
    sqlite.prepare(`DELETE FROM lined_verdict_replays WHERE case_id = ?`).run(id);
  }
  logEvent({
    event: passed ? 'verdict.exam.pass' : 'verdict.exam.fail',
    actorId: accountIdIn,
    targetId: accountIdIn,
    detail: { score, total: ids.length },
  });
  return { passed, score, total: ids.length, retakeAt: passed ? 0 : now + EXAM_RETAKE_MS };
}

// ── Queue + voting ───────────────────────────────────────────────────────────
// The case ids a reviewer's current practice set holds.
export function practiceIds(accountIdIn: string): string[] {
  const row = practiceStmt.get(accountIdIn) as { case_ids: string } | undefined;
  return json<string[]>(row?.case_ids, []);
}

export function practiceCases(accountIdIn: string): VerdictPracticeCase[] {
  const now = Date.now();
  const out: VerdictPracticeCase[] = [];
  for (const id of practiceIds(accountIdIn)) {
    const row = caseStmt.get(id) as CaseRow | undefined;
    if (!row || row.state !== 'open' || row.closes_at <= now) continue;
    out.push({
      ...toCase(row),
      truth: row.truth === 'clean' ? 'clean' : 'cheat',
      methods: json<string[]>(row.methods, []),
    });
  }
  return out;
}

// Build a fresh practice set: exam-style dossiers whose answers are revealed,
// each with a constructed clip. Never enters the queue, never graded.
export function startPractice(
  accountIdIn: string,
): { ok: true; practice: VerdictPracticeCase[] } | { ok: false; error: string } {
  const eligibility = verdictEligibility(accountIdIn);
  if (!eligibility.eligible) return { ok: false, error: eligibility.reason || 'not_eligible' };
  if (verifierRow(accountIdIn).status !== 'active') return { ok: false, error: 'not_verified' };
  const now = Date.now();
  try {
    // Replace the previous set (and its clips) so a reviewer can't farm storage.
    for (const old of practiceIds(accountIdIn)) {
      sqlite.prepare(`DELETE FROM lined_verdict_cases WHERE id = ?`).run(old);
      sqlite.prepare(`DELETE FROM lined_verdict_replays WHERE case_id = ?`).run(old);
    }
    const ids: string[] = [];
    const truths = shuffled([true, true, true, false, false]);
    for (const cheat of truths) {
      const c = examCase(cheat);
      const target = c.dossier.score[0]?.name ?? 'Player';
      const mapId = pick(MAPS);
      const caseId = insertCase({
        kind: 'exam',
        targetId: '',
        targetName: target,
        roomName: `Practice ${ids.length + 1}`,
        mapId,
        mode: pick(MODES),
        dossier: c.dossier,
        truth: c.truth,
        methods: c.methods,
        source: 'practice',
        now,
        ttlMs: CASE_TTL_MS,
      });
      storeCaseReplay(
        caseId,
        buildExamReplay({ mapId, target, cheat: c.truth === 'cheat', methods: c.methods }),
        mapId,
      );
      ids.push(caseId);
    }
    sqlite
      .prepare(`INSERT OR REPLACE INTO lined_verdict_practice (account_id, case_ids, created_at) VALUES (?, ?, ?)`)
      .run(accountIdIn, JSON.stringify(ids), now);
    return { ok: true, practice: practiceCases(accountIdIn) };
  } catch (err) {
    console.warn('[verdict] could not build practice clips:', err instanceof Error ? err.message : String(err));
    return { ok: false, error: 'practice_failed' };
  }
}

export function verdictQueue(accountIdIn: string, limit = 8): VerdictCase[] {
  const rows = sqlite
    .prepare(
      `SELECT c.* FROM lined_verdict_cases c
        WHERE c.state = 'open' AND c.kind IN ('live', 'control')
          AND c.target_id != ?
          AND NOT EXISTS (SELECT 1 FROM lined_verdict_votes v WHERE v.case_id = c.id AND v.account_id = ?)
        ORDER BY c.created_at ASC
        LIMIT ?`,
    )
    .all(accountIdIn, accountIdIn, clampInt(limit, 1, 20)) as CaseRow[];
  return rows.map((r) => toCase(r));
}

export function verdictState(accountIdIn: string): VerdictState {
  const eligibility = verdictEligibility(accountIdIn);
  const empty: VerdictVerifier = {
    status: 'none',
    judged: 0,
    correct: 0,
    accuracy: 0,
    xp: 0,
    examScore: -1,
    retakeAt: 0,
    titles: [],
  };
  const base: VerdictState = {
    eligible: eligibility.eligible,
    reason: eligibility.reason,
    verifier: empty,
    exam: null,
    cases: [],
    practice: [],
    pending: 0,
    constants: { examSize: EXAM_SIZE, examPass: EXAM_PASS, retakeMs: EXAM_RETAKE_MS },
  };
  if (!eligibility.eligible) return base;
  const row = verifierRow(accountIdIn);
  const exam = row.status === 'none' && row.exam_cases !== '[]' ? examCasesFor(row) : null;
  return {
    ...base,
    verifier: publicVerifier(row),
    exam: exam && exam.length > 0 ? exam : null,
    cases: row.status === 'active' ? verdictQueue(accountIdIn) : [],
    practice: row.status === 'active' ? practiceCases(accountIdIn) : [],
    pending: row.status === 'active' ? verdictQueue(accountIdIn, 20).length : 0,
  };
}

export type VoteInput = { caseId: string; verdict: 'cheat' | 'clean'; methods?: unknown };

export function castVote(
  accountIdIn: string,
  input: VoteInput,
): { ok: true; verifier: VerdictVerifier; remaining: number } | { ok: false; error: string } {
  const eligibility = verdictEligibility(accountIdIn);
  if (!eligibility.eligible) return { ok: false, error: eligibility.reason || 'not_eligible' };
  const row = verifierRow(accountIdIn);
  if (row.status !== 'active') return { ok: false, error: 'not_verified' };
  const verdict = input.verdict === 'cheat' ? 'cheat' : input.verdict === 'clean' ? 'clean' : null;
  if (!verdict) return { ok: false, error: 'bad_verdict' };

  const c = caseStmt.get(String(input.caseId ?? '')) as CaseRow | undefined;
  if (!c || c.state !== 'open' || c.kind === 'exam') return { ok: false, error: 'unknown_case' };
  if (c.target_id && c.target_id === accountIdIn) return { ok: false, error: 'own_case' };
  if (Date.now() >= c.closes_at) return { ok: false, error: 'case_closed' };

  const known = new Set(VERDICT_METHODS.map((m) => m.id as string));
  const methods = Array.isArray(input.methods)
    ? [...new Set(input.methods.filter((m): m is string => typeof m === 'string' && known.has(m)))].slice(0, 4)
    : [];
  if (verdict === 'cheat' && methods.length === 0) return { ok: false, error: 'method_required' };

  try {
    sqlite
      .prepare(
        `INSERT INTO lined_verdict_votes (case_id, account_id, verdict, methods, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(c.id, accountIdIn, verdict, JSON.stringify(methods), Date.now());
  } catch {
    return { ok: false, error: 'already_voted' };
  }
  return { ok: true, verifier: publicVerifier(verifierRow(accountIdIn)), remaining: verdictQueue(accountIdIn, 20).length };
}

// ── Grading ──────────────────────────────────────────────────────────────────
// A case closes when its window ends. Every vote is graded against the case's
// ground truth; XP is paid only for a confirmed cheat called correctly, and the
// method tags add a bonus when they name a signal the anti-cheat also saw.
export function closeDueCases(now = Date.now(), limit = 25): number {
  let closed = 0;
  const due = sqlite
    .prepare(`SELECT * FROM lined_verdict_cases WHERE state = 'open' AND closes_at <= ? ORDER BY closes_at ASC LIMIT ?`)
    .all(now, clampInt(limit, 1, 100)) as CaseRow[];
  for (const c of due) {
    const truth = c.truth === 'clean' ? 'clean' : 'cheat';
    const caseMethods = new Set(json<string[]>(c.methods, []));
    const votes = sqlite
      .prepare(`SELECT * FROM lined_verdict_votes WHERE case_id = ? AND graded = 0`)
      .all(c.id) as VoteRow[];
    for (const v of votes) {
      const correct = v.verdict === truth;
      const methods = json<string[]>(v.methods, []);
      const hits = methods.filter((m) => caseMethods.has(m)).length;
      const xp =
        truth === 'cheat' && correct
          ? XP_CHEAT_CORRECT + Math.min(XP_METHOD_CAP, hits * XP_METHOD_EACH)
          : 0;
      sqlite
        .prepare(`UPDATE lined_verdict_votes SET graded = 1, correct = ?, xp = ? WHERE case_id = ? AND account_id = ?`)
        .run(correct ? 1 : 0, xp, c.id, v.account_id);
      sqlite
        .prepare(
          `UPDATE lined_verdict_verifiers
              SET judged = judged + 1, correct = correct + ?, xp = xp + ?, updated_at = ?
            WHERE account_id = ?`,
        )
        .run(correct ? 1 : 0, xp, now, v.account_id);
      if (xp > 0) grantBonusXp(v.account_id, xp, now);
    }
    sqlite.prepare(`UPDATE lined_verdict_cases SET state = 'closed' WHERE id = ?`).run(c.id);
    closed += 1;
  }
  try {
    sqlite.prepare(`DELETE FROM lined_verdict_cases WHERE state = 'closed' AND created_at < ?`).run(now - MAX_CLOSED_KEEP_MS);
    sqlite.prepare(`DELETE FROM lined_verdict_replays WHERE created_at < ?`).run(now - MAX_CLOSED_KEEP_MS);
    sqlite.prepare(`DELETE FROM lined_verdict_practice WHERE created_at < ?`).run(now - MAX_CLOSED_KEEP_MS);
    sqlite.prepare(`DELETE FROM lined_verdict_verifiers WHERE updated_at < ?`).run(now - VERIFY_RETENTION_MS);
  } catch (err) {
    console.warn('[verdict] prune failed:', err instanceof Error ? err.message : String(err));
  }
  return closed;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
