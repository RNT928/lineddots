import { Router, type Request } from 'express';
import { findUserById, getStats } from '../../db';
import { accountId } from '../../auth';
import { RateLimiter } from '../../security';
import { MIN_GAMES_TO_ENTER } from '../../../src/game/tournaments';
import { listTournaments, setEntry } from '../../tournaments';

export const tournamentsRouter = Router();

const writes = new RateLimiter(10, 10_000);

tournamentsRouter.get('/tournaments', (req: Request, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ tournaments: listTournaments(accountId(req)) });
});

tournamentsRouter.post('/tournaments/:id/:action(join|leave)', (req: Request, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'account_required' });
    return;
  }
  if (!writes.allow(id, Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  if (req.params.action === 'join' && getStats(id).totalGames < MIN_GAMES_TO_ENTER) {
    res.status(403).json({ error: `Play ${MIN_GAMES_TO_ENTER} online matches first to enter tournaments.` });
    return;
  }
  const joining = req.params.action === 'join';
  if (joining && getStats(id).totalGames < MIN_GAMES_TO_ENTER) {
    res.status(409).json({ error: `Play ${MIN_GAMES_TO_ENTER} matches before entering a tournament.` });
    return;
  }
  const name = findUserById(id)?.username ?? 'Player';
  const error = setEntry(req.params.id, id, name, joining);
  if (error) {
    res.status(409).json({ error });
    return;
  }
  res.json({ tournaments: listTournaments(id) });
});
