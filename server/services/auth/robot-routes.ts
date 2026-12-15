// The robot-check HTTP routes. The signed-ticket state lives in server/robot.ts.

import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { clientIp, RateLimiter } from '../../security';
import { powSatisfied } from '../../pow';
import {
  CHALLENGE_TTL,
  HOLD_CAP,
  HOLD_MAX,
  HOLD_MIN,
  HOLD_SLACK,
  NONCE_RE,
  POW_BITS,
  TICKET_TTL,
  type Challenge,
  challenges,
  challengeHits,
  sign,
  sweep,
  tickets,
  verifyHits,
} from '../../robot';

export const robotRouter = Router();

// Hand out a challenge: id, PoW seed and difficulty, and how long to hold.
robotRouter.post('/auth/robot/challenge', (req, res) => {
  const now = Date.now();
  const ip = clientIp(req);
  if (!challengeHits.allow(ip, now)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  sweep(now);
  const id = randomBytes(12).toString('hex');
  const challenge: Challenge = {
    ip,
    seed: randomBytes(16).toString('hex'),
    holdMs: HOLD_MIN + Math.floor(Math.random() * (HOLD_MAX - HOLD_MIN + 1)),
    expiresAt: now + CHALLENGE_TTL,
  };
  challenges.set(id, challenge);
  res.json({
    id,
    seed: challenge.seed,
    bits: POW_BITS,
    holdMs: challenge.holdMs,
    expiresAt: challenge.expiresAt,
  });
});

// Check the hold and the proof of work, then sign a ticket. The challenge is
// single-use either way, so a failed attempt has to start again from scratch.
robotRouter.post('/auth/robot/verify', (req, res) => {
  const now = Date.now();
  const ip = clientIp(req);
  if (!verifyHits.allow(ip, now)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = typeof body.id === 'string' ? body.id.slice(0, 64) : '';
  const nonce = typeof body.nonce === 'string' ? body.nonce.slice(0, 16) : '';
  const heldMs = typeof body.heldMs === 'number' && Number.isFinite(body.heldMs) ? body.heldMs : -1;
  const challenge = id ? challenges.get(id) : undefined;
  if (!challenge || challenge.ip !== ip || now >= challenge.expiresAt) {
    res.status(400).json({ error: 'robot_expired' });
    return;
  }
  challenges.delete(id);
  if (heldMs + HOLD_SLACK < challenge.holdMs || heldMs > HOLD_CAP || !NONCE_RE.test(nonce)) {
    res.status(400).json({ error: 'robot_failed' });
    return;
  }
  if (!powSatisfied(challenge.seed, nonce, POW_BITS)) {
    res.status(400).json({ error: 'robot_failed' });
    return;
  }
  const expiresAt = now + TICKET_TTL;
  const ticketId = randomBytes(12).toString('hex');
  tickets.set(ticketId, { ip, expiresAt, used: false });
  res.json({ ticket: `${ticketId}.${expiresAt}.${sign(ticketId, ip, expiresAt)}`, expiresAt });
});

