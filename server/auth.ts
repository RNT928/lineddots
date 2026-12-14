// Account auth: guest-by-default, optional username/password account (Krunker
// model). Progression keys off the account id — guests save nothing. Passwords
// are scrypt-hashed (runtime built-in, no dependency) with a per-user salt and
// compared in constant time. The session is an opaque httpOnly cookie token.

import { Router, type Request, type Response } from 'express';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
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
  SESSION_MAX_AGE,
  setRecoveryCode,
  setUserPassword,
  userIdFromSession,
  userContact,
} from './db';
import { normalizeEmail, sendVerifyEmail } from './mail';
import { containsProfanity, isReservedName } from './profanity';
import { clientIp, RateLimiter, requestOrigin } from './security';
import { consumeRobotTicket, robotError } from './robot';
import { verifyAccessToken } from './oauth';

// Usernames designated as admins via the ADMIN_USERNAMES env var (comma- or
// space-separated, case-insensitive). Only existing accounts are promoted at
// boot; configured names are reserved against public registration.
export function adminUsernamesFromEnv(): string[] {
  return (process.env.ADMIN_USERNAMES ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const SESSION_COOKIE = 'igsession';
const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

// Session cookie shape. `secure` follows NODE_ENV: a Secure cookie on a plain
// http origin is dropped by the browser, which looks like "login works, a
// refresh logs me out", so production must be served over https.
const cookieBase = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  maxAge: SESSION_MAX_AGE,
  path: '/',
};

// COOKIE_DOMAIN shares one login across sibling hostnames (docs/MULTI-SERVER.md):
// the main server at lined.win and a match server at server1.lined.win. It is
// applied only when the request's own host is inside that domain. A value left
// over from an older host, or `localhost`/an IP, then falls back to a host-only
// cookie instead of one the browser rejects — a rejected cookie is a login that
// does not survive a refresh.
const COOKIE_DOMAIN = (process.env.COOKIE_DOMAIN ?? '').trim().replace(/^\.+/, '').toLowerCase();
let cookieDomainWarned = false;

function cookieDomainFor(req: Request): string | undefined {
  if (!COOKIE_DOMAIN) return undefined;
  const host = String(req.headers.host ?? '').toLowerCase().split(':')[0];
  if (host && (host === COOKIE_DOMAIN || host.endsWith(`.${COOKIE_DOMAIN}`))) {
    return `.${COOKIE_DOMAIN}`;
  }
  if (!cookieDomainWarned) {
    cookieDomainWarned = true;
    console.warn(
      `[auth] COOKIE_DOMAIN=${COOKIE_DOMAIN} does not cover the host ${host || '(unknown)'}; using a host-only session cookie`,
    );
  }
  return undefined;
}

let secureOnPlainHttpWarned = false;

function cookieOptsFor(req: Request): {
  httpOnly: boolean;
  sameSite: 'lax';
  secure: boolean;
  maxAge: number;
  path: string;
  domain?: string;
} {
  const domain = cookieDomainFor(req);
  // A Secure cookie is dropped on a plain http origin: the session would never
  // be stored, so a login would not survive a refresh. Say it once instead of
  // leaving it a mystery.
  if (cookieBase.secure && !secureOnPlainHttpWarned) {
    const origin = requestOrigin(req);
    if (origin.startsWith('http://')) {
      secureOnPlainHttpWarned = true;
      console.warn(
        `[auth] serving the session cookie as Secure over ${origin}; the browser drops it. Put https in front of the server.`,
      );
    }
  }
  return domain ? { ...cookieBase, domain } : { ...cookieBase };
}

// Every value of the session cookie on this request. A browser keeps more than
// one when COOKIE_DOMAIN changed (an old host-only cookie plus the new shared
// one), and the live session can be in either, so all are tried.
function sessionTokensFromHeader(header: string | undefined): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== SESSION_COOKIE) continue;
    let value = part.slice(i + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep the raw value
    }
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

function sessionTokens(req: Request): string[] {
  return sessionTokensFromHeader(req.headers.cookie);
}

let activeHashes = 0;
async function hashPw(password: string, salt: string): Promise<Buffer> {
  activeHashes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (err, hash) => err ? reject(err) : resolve(hash));
    });
  } finally {
    activeHashes--;
  }
}
function genId(): string {
  return randomBytes(12).toString('hex');
}
function genToken(): string {
  return randomBytes(32).toString('base64url');
}

// The account id behind a request's session cookie ('' = guest). This IS the
// progression identity used by the stats API.
export function accountId(req: Request): string {
  for (const token of sessionTokens(req)) {
    const id = userIdFromSession(token);
    if (id) return id;
  }
  // An OAuth access token reads as the account that granted it, and only on a
  // safe method: an agent may read what the player can read, never write.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const header = req.get('authorization') ?? '';
    if (header.slice(0, 7).toLowerCase() === 'bearer ') {
      const claims = verifyAccessToken(header.slice(7).trim());
      if (claims) return claims.sub;
    }
  }
  return '';
}

// Same, but from a raw `Cookie:` header — for the game WebSocket upgrade, which
// doesn't go through Express's cookie parser.
export function accountIdFromCookieHeader(header: string | undefined): string {
  for (const token of sessionTokensFromHeader(header)) {
    const id = userIdFromSession(token);
    if (id) return id;
  }
  return '';
}

// Lightweight per-IP attempt limiter so register/login can't be brute-forced.
const attempts = new RateLimiter(12, 60_000);
function rateLimited(ip: string, now: number): boolean {
  return !attempts.allow(ip, now);
}
// Recovery codes are high-entropy (80 bits) but still a bearer secret: cap
// redemption attempts per IP harder than logins, and cap code issuances too.
const recoveryRedeems = new RateLimiter(6, 60_000);
const recoveryIssues = new RateLimiter(6, 60_000);

// No 0/O/1/I — the alphabet is meant to be read aloud and typed from paper. It
// is exactly 32 symbols, so the byte→symbol map is uniform (no modulo bias).
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_LEN = 16;

function genRecoveryCode(): string {
  const bytes = randomBytes(RECOVERY_CODE_LEN);
  let out = '';
  for (let i = 0; i < RECOVERY_CODE_LEN; i++) out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}
const normalizeRecoveryCode = (raw: string): string =>
  raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashRecoveryCode = (normalized: string): string =>
  createHash('sha256').update(normalized).digest('hex');
// The account flags a client may see. `plus` is the paid membership badge
// (server/subscription.ts); the billing details themselves never leave the API.
// `email` is the address on the account and `emailVerified` says whether its
// owner confirmed it — never the same thing as `isVerified` (staff badge).
export const publicUser = (
  u: { id: string; username: string; isAdmin: boolean; isVerified: boolean },
  plus = false,
) => {
  const contact = userContact(u.id);
  return {
    username: u.username,
    isAdmin: u.isAdmin,
    isVerified: u.isVerified,
    isPlus: plus,
    email: contact.email,
    emailVerified: contact.emailVerified,
  };
};

// Start a session for an account and hand the browser its cookie. Shared by the
// password path, the TOTP second step and passkey logins (server/auth-factors).
export function mintSession(req: Request, res: Response, userId: string): void {
  const token = genToken();
  createSession(token, userId, Date.now());
  res.cookie(SESSION_COOKIE, token, cookieOptsFor(req));
}

// Replace a forgotten password from an email reset link. A fresh salt is used
// and every existing session is revoked (db.setUserPassword), so a cookie from
// before the reset cannot keep playing as the account.
export async function resetUserPassword(userId: string, password: string): Promise<boolean> {
  if (!password || password.length < 6 || password.length > 200) return false;
  if (!findUserById(userId)) return false;
  if (activeHashes >= 4) return false;
  const salt = randomBytes(16).toString('hex');
  const pwHash = (await hashPw(password, salt)).toString('hex');
  setUserPassword(userId, pwHash, salt);
  return true;
}

// Re-check an account's password (disabling a second factor asks for it again).
// Same scrypt parameters as login, so the cost is identical.
export async function verifyUserPassword(userId: string, password: string): Promise<boolean> {
  if (!password || password.length > 200) return false;
  const user = findUserById(userId);
  if (!user) return false;
  const row = findUserByName(user.username.toLowerCase());
  if (!row) return false;
  if (activeHashes >= 4) return false;
  const calc = await hashPw(password, row.pw_salt);
  const stored = Buffer.from(row.pw_hash, 'hex');
  return calc.length === stored.length && timingSafeEqual(calc, stored);
}

// How long the "password was right, now prove the second factor" ticket lives.
const TWO_FACTOR_TICKET_MS = 5 * 60_000;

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
