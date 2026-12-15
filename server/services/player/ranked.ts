// Ranked Duel ladder API (read-only). The rating itself is written only by the
// game server on an authoritative 1v1 result (see server/lined-game.ts →
// recordRankedResult). These endpoints just surface the ladder + the caller's
// own standing for the lobby UI. Login-gated reads: a guest has no ranked id.

import { Router, type Request } from 'express';
import {
  getRankedLeaderboard,
  getRankedProfile,
  getRankedSeasonInfo,
  type RankedScope,
} from '../../db';
import { accountId } from '../../auth';

export const rankedRouter = Router();

const SCOPES: readonly RankedScope[] = ['season', 'career'];
function parseScope(raw: unknown): RankedScope {
  return SCOPES.includes(raw as RankedScope) ? (raw as RankedScope) : 'season';
}

// The caller's own ranked profile (null for guests / never-played). The lobby's
// "your rank" card reads this. `season` is the live season window so the UI can
// label the ladder (and its reset countdown) even for an unranked viewer.
rankedRouter.get('/ranked/me', (req: Request, res) => {
  const now = Date.now();
  res.json({ profile: getRankedProfile(accountId(req), now), season: getRankedSeasonInfo(now) });
});

// The top of the ladder (`scope=season` by default, or `career` for all-time),
// plus the caller's own standing pinned (so the UI can show "you are #N" even
// when you're off the top page).
rankedRouter.get('/ranked/leaderboard', (req: Request, res) => {
  const scope = parseScope(req.query.scope);
  const now = Date.now();
  const entries = getRankedLeaderboard(50, scope, now);
  res.json({ entries, me: getRankedProfile(accountId(req), now), season: getRankedSeasonInfo(now), scope });
});
