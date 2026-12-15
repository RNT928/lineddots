// In-house "I'm not a robot" gate for creating accounts and logging in.
//
// No third-party captcha. The server issues a short-lived challenge; the browser
// has to sit through a press-and-hold and then actually burn CPU finding a nonce
// whose hash has N leading zero bits, and only then does the server sign a
// ticket. Tickets are IP-bound, expire in three minutes, and account creation
// uses one up — so scripted signups cost a fresh challenge plus a real
// computation each, on top of the existing per-IP attempt limits.
//
// Honest about the limits: this cannot tell a person from a bot that drives a
// real browser (the hold is measured client-side). What it does do is make mass
// automation pay per attempt and lock out plain HTTP clients that just POST
// username/password.

import type { Request } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { clientIp, RateLimiter } from './security';
import { powSatisfied } from './pow';

export const CHALLENGE_TTL = 2 * 60_000;
export const TICKET_TTL = 3 * 60_000;
export const HOLD_MIN = 850;
export const HOLD_MAX = 1350;
// A release this many ms early still counts: the browser measures the hold, and
// a real press can end a frame or two before the ring rounds up.
export const HOLD_SLACK = 200;
// Nobody gets credit for a 30 second "hold" (a script parking on the page).
export const HOLD_CAP = 15_000;
export const MAX_RECORDS = 20_000;

const production = process.env.NODE_ENV === 'production';

// Difficulty in leading zero bits. ~130k hashes at 17, ~260k at 18 — a fraction
// of a second in the browser, but a real cost multiplied across a botnet.
export const POW_BITS = (() => {
  const raw = process.env.ROBOT_POW_BITS;
  const n = raw === undefined ? (production ? 18 : 12) : Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(24, Math.floor(n))) : 18;
})();

// A per-boot secret is enough: tickets only live for three minutes, and a restart
// invalidating them just means the client verifies again.
const SECRET = process.env.ROBOT_SECRET?.trim() || randomBytes(32).toString('hex');

export type Challenge = { ip: string; seed: string; holdMs: number; expiresAt: number };
export type Ticket = { ip: string; expiresAt: number; used: boolean };

export const challenges = new Map<string, Challenge>();
export const tickets = new Map<string, Ticket>();

export const challengeHits = new RateLimiter(20, 60_000);
export const verifyHits = new RateLimiter(12, 60_000);

// Expired records are dropped lazily; the hard cap keeps a flood of challenges
// from growing the maps without bound.
export function sweep(now: number): void {
  if (challenges.size < MAX_RECORDS && tickets.size < MAX_RECORDS) return;
  for (const [k, c] of challenges) if (now >= c.expiresAt) challenges.delete(k);
  for (const [k, t] of tickets) if (t.used || now >= t.expiresAt) tickets.delete(k);
}

export const sign = (id: string, ip: string, exp: number): string =>
  createHmac('sha256', SECRET).update(`${id}|${ip}|${exp}`).digest('hex');

const TICKET_ID_RE = /^[a-f0-9]{16,64}$/;
export const NONCE_RE = /^\d{1,10}$/;



type Decoded = { ticket: Ticket } | { error: string };

function decode(req: Request, raw: unknown): Decoded {
  if (typeof raw !== 'string' || raw.length > 200) return { error: 'robot_required' };
  const parts = raw.split('.');
  if (parts.length !== 3) return { error: 'robot_required' };
  const [id, expRaw, mac] = parts;
  const exp = Number(expRaw);
  if (!TICKET_ID_RE.test(id) || !/^\d{1,16}$/.test(expRaw) || !Number.isFinite(exp)) {
    return { error: 'robot_required' };
  }
  const ip = clientIp(req);
  const expected = Buffer.from(sign(id, ip, exp), 'hex');
  const given = Buffer.from(mac, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { error: 'robot_failed' };
  }
  const ticket = tickets.get(id);
  if (!ticket || ticket.ip !== ip) return { error: 'robot_failed' };
  if (Date.now() >= ticket.expiresAt) return { error: 'robot_expired' };
  return { ticket };
}

// '' when the ticket is good, else the code the client should show. Nothing is
// consumed: a wrong password should not force another human check.
export function robotError(req: Request, raw: unknown): string | null {
  const decoded = decode(req, raw);
  if ('error' in decoded) return decoded.error;
  return decoded.ticket.used ? 'robot_expired' : null;
}

// Account creation spends its ticket (call this only once the account is really
// being written, so a taken username doesn't burn the check).
export function consumeRobotTicket(raw: unknown): void {
  if (typeof raw !== 'string') return;
  const ticket = tickets.get(raw.split('.')[0]);
  if (ticket) ticket.used = true;
}
