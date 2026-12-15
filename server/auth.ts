// Account auth: guest-by-default, optional username/password account (Krunker
// model). Progression keys off the account id — guests save nothing. Passwords
// are scrypt-hashed (runtime built-in, no dependency) with a per-user salt and
// compared in constant time. The session is an opaque httpOnly cookie token.

import type { Request, Response } from 'express';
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
import { clientIp, RateLimiter, requestOrigin, SITE_DOMAIN } from './security';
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

export const SESSION_COOKIE = 'igsession';
export const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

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

// The production split stack shares one login across sibling hostnames
// (docs/MULTI-SERVER.md): the site at lineddots.win and a match server at
// server1.lineddots.win. It is applied only when the request's own host is
// inside that domain. A value left over from an older host, or `localhost`/an
// IP, then falls back to a host-only cookie instead of one the browser rejects —
// a rejected cookie is a login that does not survive a refresh.
const COOKIE_DOMAIN = process.env.NODE_ENV === 'production' ? SITE_DOMAIN : '';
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
      `[auth] cookie domain ${COOKIE_DOMAIN} does not cover the host ${host || '(unknown)'}; using a host-only session cookie`,
    );
  }
  return undefined;
}

let secureOnPlainHttpWarned = false;

export function cookieOptsFor(req: Request): {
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
// one when the cookie domain changed (an old host-only cookie plus the new shared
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

export function sessionTokens(req: Request): string[] {
  return sessionTokensFromHeader(req.headers.cookie);
}

export let activeHashes = 0;
export async function hashPw(password: string, salt: string): Promise<Buffer> {
  activeHashes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (err, hash) => err ? reject(err) : resolve(hash));
    });
  } finally {
    activeHashes--;
  }
}
export function genId(): string {
  return randomBytes(12).toString('hex');
}
export function genToken(): string {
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
export function rateLimited(ip: string, now: number): boolean {
  return !attempts.allow(ip, now);
}
// Recovery codes are high-entropy (80 bits) but still a bearer secret: cap
// redemption attempts per IP harder than logins, and cap code issuances too.
export const recoveryRedeems = new RateLimiter(6, 60_000);
export const recoveryIssues = new RateLimiter(6, 60_000);

// No 0/O/1/I — the alphabet is meant to be read aloud and typed from paper. It
// is exactly 32 symbols, so the byte→symbol map is uniform (no modulo bias).
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_LEN = 16;

export function genRecoveryCode(): string {
  const bytes = randomBytes(RECOVERY_CODE_LEN);
  let out = '';
  for (let i = 0; i < RECOVERY_CODE_LEN; i++) out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}
export const normalizeRecoveryCode = (raw: string): string =>
  raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashRecoveryCode = (normalized: string): string =>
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
export const TWO_FACTOR_TICKET_MS = 5 * 60_000;
