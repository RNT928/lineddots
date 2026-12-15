// Shared replay links. A replay the viewer already has (weekly-challenge run or
// another share) can be published as an immutable public link:
//
//   POST /api/replays          raw replay-codec bytes -> { id }
//   GET  /api/replays/<id>     the same bytes back, public, cacheable
//
// `/r/<id>` in the client opens the rewatch. Uploads need an account (spam
// control, same as the weekly board); reads are public, because the whole point
// is that anyone you send the link to can watch it without signing in.

import zlib from 'node:zlib';
import express, { Router, type Request } from 'express';
import { findUserById, getSharedReplay, storeSharedReplay } from '../../db';
import { accountId } from '../../auth';
import { summarizeReplay } from '../../../src/game/replay-codec';
import { RateLimiter } from '../../security';
import { CDN, setCdnCache } from '../../cdn';

export const replaysRouter = Router();

// A share is a deliberate click, not a stream; a handful a minute is plenty.
const uploads = new RateLimiter(6, 60_000);
const MAX_REPLAY_BYTES = 12 * 1024 * 1024;
// Ids are 12 base64url chars; be a little generous so a future length still
// works, but never accept path-ish input.
const ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

replaysRouter.post(
  '/replays',
  (req, res, next) => {
    const id = accountId(req);
    if (!id) {
      res.status(401).json({ error: 'account_required' });
      return;
    }
    if (!uploads.allow(id)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    next();
  },
  express.raw({ type: 'application/octet-stream', limit: MAX_REPLAY_BYTES, inflate: false }),
  (req: Request, res) => {
    const id = accountId(req);
    if (!id) {
      res.status(401).json({ error: 'account_required' });
      return;
    }
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      res.status(400).json({ error: 'empty' });
      return;
    }
    // The summary is the cheap sanity gate: a buffer that doesn't decode as a
    // replay is refused before it ever reaches the database.
    const summary = summarizeReplay(buf);
    if (!summary) {
      res.status(400).json({ error: 'bad_replay' });
      return;
    }
    const account = findUserById(id);
    const shareId = storeSharedReplay(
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
    res.json({ id: shareId, map: summary.mapId, durationMs: summary.durationMs, kills: summary.localKills });
  },
);

replaysRouter.get('/replays/:id', (req: Request, res) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!ID_RE.test(id)) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  const rec = getSharedReplay(id);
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
  // One id, one immutable payload: safe to cache for good, in the browser and at
  // the edge.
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
