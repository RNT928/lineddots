// Native-client guard reports: the Lined client's anti-cheat posts a lifecycle
// event ("guard_start", "guard_refused") so the audit log can show which
// installs are actually running protected, and why a guard refused to start.
//
// This is install health, not match detection — those live in ./anticheat.ts
// (recordDetection, /admin/metrics/anticheat). Nothing here is trusted: the
// payload is an allowlisted event name plus a short string, it never touches
// stats, XP or bans, and it is rate-limited per IP. No hardware id, MAC address
// or hostname is accepted from the client.

import { Router } from 'express';
import { logEvent } from '../../db';
import { clientIp } from '../../security';

export const GUARD_EVENTS = ['guard_start', 'guard_refused'] as const;
export type GuardEvent = (typeof GUARD_EVENTS)[number];

export const guardReportRouter = Router();

// A real session emits one event; this only blunts a spamming client.
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_MAX_POSTS = 20;
const postHits = new Map<string, number[]>();

function allowPost(identity: string, now: number): boolean {
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (postHits.get(identity) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_MAX_POSTS) {
    postHits.set(identity, recent);
    return false;
  }
  recent.push(now);
  postHits.set(identity, recent);
  return true;
}

const rateSweep = setInterval(() => {
  const cutoff = Date.now() - RATE_WINDOW_MS;
  for (const [id, hits] of postHits) {
    if (hits.length === 0 || hits[hits.length - 1] <= cutoff) postHits.delete(id);
  }
}, RATE_WINDOW_MS);
rateSweep.unref?.();

guardReportRouter.post('/anticheat/report', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const event =
    typeof body.event === 'string' && (GUARD_EVENTS as readonly string[]).includes(body.event)
      ? (body.event as GuardEvent)
      : null;
  if (!event) {
    res.status(400).json({ error: 'bad_event' });
    return;
  }

  const ip = clientIp(req);
  if (!allowPost(ip, Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }

  logEvent({
    event: 'anticheat',
    detail: {
      event,
      detail: typeof body.detail === 'string' ? body.detail.slice(0, 200) : '',
    },
    ip,
  });
  res.status(204).end();
});
