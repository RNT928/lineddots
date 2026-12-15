// Automatic match replays. Every finished match uploads its full recording
// here, so the results screen can always offer a rewatch — offline, online,
// logged in or not.
//
//   POST /api/match-replays          raw replay-codec bytes -> { id, ... }
//   GET  /api/match-replays/<id>     the same bytes back
//
// A guest gets a replay too: the id is random and is the only way in, so there
// is nothing to guess. The buffer must decode as a replay (the same summary gate
// the share and weekly endpoints use) before it reaches the database.

import zlib from 'node:zlib';
import express, { Router, type Request } from 'express';
import { findUserById, getMatchReplay, storeMatchReplay } from '../../db';
import { accountId } from '../../auth';
import { clientIp, RateLimiter } from '../../security';
import { summarizeReplay } from '../../../src/game/replay-codec';
import { CDN, setCdnCache } from '../../cdn';

export const matchReplaysRouter = Router();

// One per finished match, plus a little room for retries.
const uploads = new RateLimiter(10, 60_000);
const MAX_REPLAY_BYTES = 12 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

matchReplaysRouter.post(
  '/match-replays',
  (req, res, next) => {
    const key = accountId(req) || clientIp(req);
    if (!uploads.allow(key)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    next();
  },
  express.raw({ type: 'application/octet-stream', limit: MAX_REPLAY_BYTES, inflate: false }),
  (req: Request, res) => {
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      res.status(400).json({ error: 'empty' });
      return;
    }
    const summary = summarizeReplay(buf);
    if (!summary) {
      res.status(400).json({ error: 'bad_replay' });
      return;
    }
    const id = accountId(req);
    const account = id ? findUserById(id) : undefined;
    const replayId = storeMatchReplay(
      id,
      account?.username ?? 'Player',
      new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      {
        mapId: summary.mapId,
        durationMs: summary.durationMs,
        kills: summary.localKills,
        won: summary.won,
      },
    );
    res.json({
      id: replayId,
      map: summary.mapId,
      durationMs: summary.durationMs,
      kills: summary.localKills,
      won: summary.won,
    });
  },
);

matchReplaysRouter.get('/match-replays/:id', (req: Request, res) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!ID_RE.test(id)) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  const rec = getMatchReplay(id);
  if (!rec) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  // The blob is stored gzipped; never label a non-gzip body as gzip.
  if (!Buffer.isBuffer(rec.gz) || rec.gz.length < 10 || rec.gz[0] !== 0x1f || rec.gz[1] !== 0x8b) {
    res.status(500).json({ error: 'replay_unavailable' });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Vary', 'Accept-Encoding');
  // One id, one immutable payload: safe to cache for good.
  setCdnCache(res, CDN.replay);
  res.setHeader('X-Replay-Map', rec.mapId);
  res.setHeader('X-Replay-Duration', String(rec.durationMs));
  if (req.acceptsEncodings('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.send(rec.gz);
  } else {
    res.send(zlib.gunzipSync(rec.gz));
  }
});
