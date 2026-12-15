// Account auth routes: register, login, logout, recovery, password.
// The session helpers live in server/auth.ts so the site and the other services
// can read the same cookie.

import { Router } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createLoginTicket,
  createSession,
  createUser,
  deleteSession,
  findUserById,
  findUserByName,
  getTotp,
  hasRecoveryCode,
  isPlus,
  logEvent,
  recoveryUserForCode,
  setRecoveryCode,
} from '../../db';
import { normalizeEmail, sendVerifyEmail } from '../../mail';
import { containsProfanity, isReservedName } from '../../profanity';
import { clientIp, RateLimiter, requestOrigin } from '../../security';
import { consumeRobotTicket, robotError } from '../../robot';
import {
  SESSION_COOKIE,
  USERNAME_RE,
  activeHashes,
  genId,
  accountId,
  adminUsernamesFromEnv,
  cookieOptsFor,
  genRecoveryCode,
  genToken,
  hashPw,
  hashRecoveryCode,
  mintSession,
  normalizeRecoveryCode,
  publicUser,
  rateLimited,
  recoveryIssues,
  recoveryRedeems,
  RECOVERY_CODE_LEN,
  resetUserPassword,
  sessionTokens,
  TWO_FACTOR_TICKET_MS,
  verifyUserPassword,
} from '../../auth';

export const authRouter = Router();

// Who am I? → the account behind the session, or null (guest).
authRouter.get('/auth/me', (req, res) => {
  const id = accountId(req);
  const user = id ? findUserById(id) : undefined;
  // A banned account has no usable session. Revocation happens when the ban is
  // applied; this is the defense-in-depth check for a session minted concurrently.
  if (user?.isBanned) {
    for (const token of sessionTokens(req)) deleteSession(token);
    res.json({ user: null });
    return;
  }
  res.json({ user: user ? publicUser(user, isPlus(user.id)) : null });
});

// Does this account already have a live recovery code? (The code itself is only
// ever returned once, at creation, so the UI can say "replace" vs "create".)
authRouter.get('/auth/recovery', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  res.json({ hasCode: hasRecoveryCode(id) });
});

// Mint a new code, replacing any previous one. Returned in plaintext exactly
// once; only its hash is stored.
authRouter.post('/auth/recovery/code', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  if (!recoveryIssues.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const user = findUserById(id);
  if (!user) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const code = genRecoveryCode();
  setRecoveryCode(id, hashRecoveryCode(normalizeRecoveryCode(code)));
  logEvent({ event: 'recovery.issue', actorId: id, actorName: user.username, ip: clientIp(req) });
  res.json({ code });
});

// Redeem a code on a new browser: issues a normal session cookie for that
// account, so all progression/ranked/social state comes back. No email or
// password is involved (an account may not have an email at all).
authRouter.post('/auth/recovery/redeem', (req, res) => {
  if (!recoveryRedeems.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw = typeof body.code === 'string' ? body.code.slice(0, 64) : '';
  const normalized = normalizeRecoveryCode(raw);
  if (normalized.length !== RECOVERY_CODE_LEN) {
    res.status(400).json({ error: 'bad_code' });
    return;
  }
  const userId = recoveryUserForCode(hashRecoveryCode(normalized));
  const user = userId ? findUserById(userId) : undefined;
  if (!user) {
    res.status(401).json({ error: 'invalid' });
    return;
  }
  if (user.isBanned) {
    res.status(403).json({ error: 'banned' });
    return;
  }
  const token = genToken();
  createSession(token, user.id, Date.now());
  res.cookie(SESSION_COOKIE, token, cookieOptsFor(req));
  logEvent({
    event: 'recovery.redeem',
    actorId: user.id,
    actorName: user.username,
    ip: clientIp(req),
  });
  res.json({ user: publicUser(user, isPlus(user.id)) });
});

authRouter.post('/auth/register', async (req, res, next) => {
  try {
    if (rateLimited(clientIp(req), Date.now())) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
    const email = normalizeEmail(rawEmail);
    // An address is optional, but a typo would make recovery impossible: reject
    // anything that is not a usable address instead of storing it.
    if (rawEmail && !email) {
      res.status(400).json({ error: 'bad_email' });
      return;
    }
    // The robot check comes before anything is validated or written: no ticket,
    // no account. It is spent once the account is actually created (below), so a
    // taken username doesn't cost the visitor another hold.
    const robot = body.robot;
    const robotIssue = robotError(req, robot);
    if (robotIssue) {
      res.status(400).json({ error: robotIssue });
      return;
    }
    if (!USERNAME_RE.test(username)) {
      res.status(400).json({ error: 'bad_username' });
      return;
    }
    // Block slurs/profanity (this is the only place a name is human-chosen — see
    // server/profanity.ts) and names reserved for staff / the guest slot.
    if (isReservedName(username) || adminUsernamesFromEnv().includes(username.toLowerCase())) {
      res.status(400).json({ error: 'reserved' });
      return;
    }
    if (containsProfanity(username)) {
      res.status(400).json({ error: 'profane' });
      return;
    }
    if (password.length < 6 || password.length > 200) {
      res.status(400).json({ error: 'bad_password' });
      return;
    }
    const lower = username.toLowerCase();
    if (findUserByName(lower)) {
      res.status(409).json({ error: 'taken' });
      return;
    }
    const salt = randomBytes(16).toString('hex');
    const id = genId();
    if (activeHashes >= 4) {
      res.status(503).json({ error: 'auth_busy' });
      return;
    }
    const pwHash = (await hashPw(password, salt)).toString('hex');
    // Another registration may have completed while hashing ran in a worker.
    if (findUserByName(lower)) {
      res.status(409).json({ error: 'taken' });
      return;
    }
    createUser({
      id,
      username,
      usernameLower: lower,
      pwHash,
      pwSalt: salt,
      email,
      createdAt: Date.now(),
    });
    consumeRobotTicket(robot);
    const token = genToken();
    createSession(token, id, Date.now());
    res.cookie(SESSION_COOKIE, token, cookieOptsFor(req));
    logEvent({ event: 'register', actorId: id, actorName: username, ip: clientIp(req) });
    // The first account on a fresh DB is promoted to admin by createUser, so
    // report the stored flags rather than assuming a fresh account is a player.
    const acct = findUserById(id);
    // Send the confirmation link in the background: a mail hiccup must not fail
    // the registration itself.
    if (email) void sendVerifyEmail(id, username, email, requestOrigin(req));
    res.json({
      user: publicUser(
        { id, username, isAdmin: !!acct?.isAdmin, isVerified: !!acct?.isVerified },
        isPlus(id),
      ),
    });
  } catch (err) {
    next(err);
  }
});

// Change the password from a signed-in session. The current password must
// match, so a borrowed cookie cannot lock the owner out. setUserPassword
// revokes every session, so a fresh one is minted for this browser; other
// devices are signed out.
const passwordChanges = new RateLimiter(6, 60_000);
authRouter.post('/auth/password', async (req, res, next) => {
  try {
    const id = accountId(req);
    if (!id) {
      res.status(401).json({ error: 'login_required' });
      return;
    }
    if (!passwordChanges.allow(id, Date.now())) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = typeof body.current === 'string' ? body.current : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 6 || password.length > 200) {
      res.status(400).json({ error: 'bad_password' });
      return;
    }
    if (activeHashes >= 4) {
      res.status(503).json({ error: 'auth_busy' });
      return;
    }
    if (!(await verifyUserPassword(id, current))) {
      logEvent({ event: 'password.change_failed', actorId: id, ip: clientIp(req) });
      res.status(403).json({ error: 'wrong_password' });
      return;
    }
    if (!(await resetUserPassword(id, password))) {
      res.status(503).json({ error: 'auth_busy' });
      return;
    }
    mintSession(req, res, id);
    logEvent({
      event: 'password.change',
      actorId: id,
      actorName: findUserById(id)?.username ?? '',
      ip: clientIp(req),
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/login', async (req, res, next) => {
  try {
    if (rateLimited(clientIp(req), Date.now())) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    // Logging in needs a robot check too. The ticket is not spent here: a wrong
    // password shouldn't make someone pass another check to correct a typo.
    const robotIssue = robotError(req, body.robot);
    if (robotIssue) {
      res.status(400).json({ error: robotIssue });
      return;
    }
    if (!USERNAME_RE.test(username) || password.length < 6 || password.length > 200) {
      res.status(401).json({ error: 'invalid' });
      return;
    }
    if (activeHashes >= 4) {
      res.status(503).json({ error: 'auth_busy' });
      return;
    }
    const user = findUserByName(username.toLowerCase());
    // Always run the hash even on unknown users so timing doesn't leak existence.
    const salt = user?.pw_salt ?? 'x';
    const calc = await hashPw(password, salt);
    const stored = user ? Buffer.from(user.pw_hash, 'hex') : Buffer.alloc(calc.length);
    const ok = !!user && calc.length === stored.length && timingSafeEqual(calc, stored);
    if (!ok) {
      res.status(401).json({ error: 'invalid' });
      return;
    }
    const acct = findUserById(user!.id);
    // Checked after the password so a banned account can't be probed without it.
    if (acct?.isBanned) {
      res.status(403).json({ error: 'banned' });
      return;
    }
    // An enabled authenticator app turns the password into a first step: no
    // session yet, just a short-lived single-use ticket for /auth/login/totp.
    if (getTotp(user!.id)?.enabled) {
      const ticket = genToken();
      createLoginTicket(
        createHash('sha256').update(ticket).digest('hex'),
        user!.id,
        Date.now(),
        TWO_FACTOR_TICKET_MS,
      );
      res.json({ twoFactor: 'totp', ticket });
      return;
    }
    mintSession(req, res, user!.id);
    logEvent({ event: 'login', actorId: user!.id, actorName: user!.username, ip: clientIp(req) });
    res.json({
      user: publicUser(
        {
          id: user!.id,
          username: user!.username,
          isAdmin: !!acct?.isAdmin,
          isVerified: !!acct?.isVerified,
        },
        isPlus(user!.id),
      ),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/logout', (req, res) => {
  for (const token of sessionTokens(req)) deleteSession(token);
  // Drop the cookie in both scopes: the one this request would get, and the
  // host-only one an earlier COOKIE_DOMAIN setting may have left behind. No
  // maxAge here — with it Express sends Max-Age, which outranks the expiry that
  // deletes a cookie.
  const { maxAge: _maxAge, domain, ...hostOnly } = cookieOptsFor(req);
  res.clearCookie(SESSION_COOKIE, domain ? { ...hostOnly, domain } : hostOnly);
  res.clearCookie(SESSION_COOKIE, hostOnly);
  res.json({ ok: true });
});
