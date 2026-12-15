// Account email: set an address, confirm it, reset a forgotten password.
//
// Two kinds of single-use token (server/db.ts), both delivered by server/mail.ts:
//   verify — 24 h, sent when an address is added or changed
//   reset  — 30 min, sent by "forgot password"
// The client receives the token in a URL query string and posts it back, so a
// mail scanner that opens the link does not spend it. Responses never say
// whether an address belongs to an account.

import { Router } from 'express';
import { accountId, resetUserPassword } from '../../auth';
import {
  clearEmailTokens,
  consumeEmailToken,
  findUserById,
  logEvent,
  markEmailVerified,
  setUserEmail,
  userIdForEmail,
  userContact,
} from '../../db';
import {
  hashEmailToken,
  mailConfigured,
  normalizeEmail,
  sendResetEmail,
  sendVerifyEmail,
} from '../../mail';
import { clientIp, RateLimiter, requestOrigin } from '../../security';

export const mailRouter = Router();

// Sends are expensive (and a way to annoy strangers): cap per account and per
// IP. Token redemptions get their own, looser cap.
const sendsPerUser = new RateLimiter(4, 10 * 60_000);
const sendsPerIp = new RateLimiter(8, 10 * 60_000);
const redeemsPerIp = new RateLimiter(20, 10 * 60_000);

const body = (req: { body?: unknown }): Record<string, unknown> =>
  (req.body ?? {}) as Record<string, unknown>;

const tokenFrom = (raw: unknown): string =>
  typeof raw === 'string' && raw.length >= 20 && raw.length <= 200 ? raw : '';

// What address this account has, and whether the owner confirmed it.
mailRouter.get('/auth/email', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const contact = userContact(id);
  res.json({ email: contact.email, verified: contact.emailVerified, configured: mailConfigured() });
});

// Set or change the address, then send the confirmation link to it.
mailRouter.post('/auth/email', async (req, res, next) => {
  try {
    const id = accountId(req);
    const user = id ? findUserById(id) : undefined;
    if (!user) {
      res.status(401).json({ error: 'login_required' });
      return;
    }
    const ip = clientIp(req);
    if (!sendsPerUser.allow(id) || !sendsPerIp.allow(ip)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const email = normalizeEmail(body(req).email);
    if (!email) {
      res.status(400).json({ error: 'bad_email' });
      return;
    }
    setUserEmail(id, email);
    const sent = await sendVerifyEmail(id, user.username, email, requestOrigin(req));
    logEvent({
      event: 'email.set',
      actorId: id,
      actorName: user.username,
      detail: { email, sent },
      ip,
    });
    res.json({ email, verified: false, sent, configured: mailConfigured() });
  } catch (err) {
    next(err);
  }
});

// Send the confirmation link again to the address already on file.
mailRouter.post('/auth/email/resend', async (req, res, next) => {
  try {
    const id = accountId(req);
    const user = id ? findUserById(id) : undefined;
    if (!user) {
      res.status(401).json({ error: 'login_required' });
      return;
    }
    const contact = userContact(id);
    if (!contact.email) {
      res.status(400).json({ error: 'no_email' });
      return;
    }
    const ip = clientIp(req);
    if (!sendsPerUser.allow(id) || !sendsPerIp.allow(ip)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const sent = await sendVerifyEmail(id, user.username, contact.email, requestOrigin(req));
    logEvent({ event: 'email.resend', actorId: id, actorName: user.username, ip });
    res.json({ email: contact.email, verified: contact.emailVerified, sent, configured: mailConfigured() });
  } catch (err) {
    next(err);
  }
});

// Redeem a confirmation link. The token is the secret, so no session is needed:
// a player may confirm from a different browser than the one they signed up on.
mailRouter.post('/auth/email/verify', (req, res) => {
  if (!redeemsPerIp.allow(clientIp(req))) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const token = tokenFrom(body(req).token);
  if (!token) {
    res.status(400).json({ error: 'bad_token' });
    return;
  }
  const consumed = consumeEmailToken(hashEmailToken(token), 'verify');
  if (!consumed) {
    res.status(400).json({ error: 'bad_token' });
    return;
  }
  markEmailVerified(consumed.userId);
  const user = findUserById(consumed.userId);
  logEvent({
    event: 'email.verify',
    actorId: consumed.userId,
    actorName: user?.username ?? '',
    detail: { email: consumed.email },
    ip: clientIp(req),
  });
  res.json({ ok: true, email: consumed.email });
});

// Ask for a reset link. Always the same answer, whether or not the address is
// on an account — otherwise this endpoint would enumerate emails.
mailRouter.post('/auth/email/forgot', async (req, res, next) => {
  try {
    const ip = clientIp(req);
    if (!sendsPerIp.allow(ip)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const email = normalizeEmail(body(req).email);
    if (email && mailConfigured()) {
      const userId = userIdForEmail(email);
      const user = userId ? findUserById(userId) : undefined;
      if (user) {
        const sent = await sendResetEmail(user.id, user.username, email, requestOrigin(req));
        logEvent({ event: 'email.forgot', actorId: user.id, actorName: user.username, ip });
        if (!sent) console.warn('[mail] reset link not delivered for', user.id);
      }
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Redeem a reset link: store a new password and revoke every old session.
mailRouter.post('/auth/email/reset', async (req, res, next) => {
  try {
    const ip = clientIp(req);
    if (!redeemsPerIp.allow(ip)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const token = tokenFrom(body(req).token);
    const password = typeof body(req).password === 'string' ? (body(req).password as string) : '';
    if (!token) {
      res.status(400).json({ error: 'bad_token' });
      return;
    }
    if (password.length < 6 || password.length > 200) {
      res.status(400).json({ error: 'bad_password' });
      return;
    }
    const consumed = consumeEmailToken(hashEmailToken(token), 'reset');
    if (!consumed) {
      res.status(400).json({ error: 'bad_token' });
      return;
    }
    const user = findUserById(consumed.userId);
    if (!user) {
      res.status(400).json({ error: 'bad_token' });
      return;
    }
    if (user.isBanned) {
      res.status(403).json({ error: 'banned' });
      return;
    }
    if (!(await resetUserPassword(user.id, password))) {
      res.status(503).json({ error: 'auth_busy' });
      return;
    }
    clearEmailTokens(user.id);
    logEvent({ event: 'email.reset', actorId: user.id, actorName: user.username, ip });
    res.json({ ok: true, username: user.username });
  } catch (err) {
    next(err);
  }
});
