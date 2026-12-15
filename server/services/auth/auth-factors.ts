// Second factors: an authenticator-app code (TOTP, RFC 6238) and WebAuthn
// passkeys (Face ID, Touch ID, Windows Hello, security keys).
//
// No dependency is used. TOTP is HMAC-SHA1 over node:crypto. The WebAuthn
// ceremony is verified here from the raw client data: the challenge, origin and
// rpIdHash must match, and the signature over authenticatorData ||
// SHA-256(clientDataJSON) must check out against the stored COSE public key
// (converted to a JWK). Attestation statements are not evaluated — this binds a
// key to an account, which is all a login factor needs — and the credential's
// signature counter can only move forward.
//
// A password login on an account with TOTP enabled answers with a short-lived
// single-use ticket instead of a session (see server/auth.ts). A passkey login
// needs no password at all.

import { Router, type Request, type Response } from 'express';
import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
import {
  claimTotpStep,
  consumeLoginTicket,
  deletePasskey,
  deleteTotp,
  enableTotp,
  findUserById,
  findUserByName,
  getTotp,
  isPlus,
  insertPasskey,
  listPasskeys,
  logEvent,
  passkeyById,
  peekLoginTicket,
  setTotpSecret,
  storeChallenge,
  takeChallenge,
  touchPasskey,
  type PasskeyRecord,
} from '../../db';
import { accountId, mintSession, publicUser, verifyUserPassword } from '../../auth';
import { clientIp, RateLimiter, pageOrigins, requestOrigin } from '../../security';

const RP_NAME = 'Lined';
const CHALLENGE_TTL_MS = 5 * 60_000;
const LOGIN_TICKET_TTL_MS = 5 * 60_000;
const LOGIN_TICKET_MAX_TRIES = 6;

const factors = new RateLimiter(30, 60_000);
const codeAttempts = new RateLimiter(10, 60_000);

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

// ── TOTP ────────────────────────────────────────────────────────────────────

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_MS = 30_000;
const TOTP_DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpStepAt(now: number): number {
  return Math.floor(now / TOTP_STEP_MS);
}

// RFC 6238 HOTP value for one time step (6 digits, SHA-1 — what every
// authenticator app defaults to).
export function totpCode(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(step / 2 ** 32), 0);
  msg.writeUInt32BE(step >>> 0, 4);
  const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

// The matching time step, or 0. Accepts one step of clock drift either way.
export function verifyTotpCode(secret: string, code: string, now: number): number {
  const clean = code.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(clean)) return 0;
  const step = totpStepAt(now);
  const got = Buffer.from(clean);
  for (const candidate of [step - 1, step, step + 1]) {
    if (candidate < 0) continue;
    const want = Buffer.from(totpCode(secret, candidate));
    if (want.length === got.length && timingSafeEqual(want, got)) return candidate;
  }
  return 0;
}

export function otpauthUrl(username: string, secret: string): string {
  const label = encodeURIComponent(`${RP_NAME}:${username}`);
  const params = new URLSearchParams({
    secret,
    issuer: RP_NAME,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_MS / 1000),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ── WebAuthn: minimal CBOR, COSE keys, ceremony checks ──────────────────────

type CborValue = number | string | boolean | null | Uint8Array | CborValue[] | Map<number | string, CborValue>;

function cborDecode(buf: Buffer, offset = 0): { value: CborValue; offset: number } {
  if (offset >= buf.length) throw new Error('cbor: out of range');
  const first = buf[offset];
  const major = first >> 5;
  const info = first & 0x1f;
  let o = offset + 1;
  let len = info;
  if (info === 24) {
    len = buf[o];
    o += 1;
  } else if (info === 25) {
    len = buf.readUInt16BE(o);
    o += 2;
  } else if (info === 26) {
    len = buf.readUInt32BE(o);
    o += 4;
  } else if (info === 27) {
    len = Number(buf.readBigUInt64BE(o));
    o += 8;
  } else if (info === 31) {
    throw new Error('cbor: indefinite length');
  }
  switch (major) {
    case 0:
      return { value: len, offset: o };
    case 1:
      return { value: -1 - len, offset: o };
    case 2: {
      if (o + len > buf.length) throw new Error('cbor: short bytes');
      return { value: new Uint8Array(buf.subarray(o, o + len)), offset: o + len };
    }
    case 3: {
      if (o + len > buf.length) throw new Error('cbor: short text');
      return { value: buf.subarray(o, o + len).toString('utf8'), offset: o + len };
    }
    case 4: {
      const arr: CborValue[] = [];
      let p = o;
      for (let i = 0; i < len; i++) {
        const r = cborDecode(buf, p);
        arr.push(r.value);
        p = r.offset;
      }
      return { value: arr, offset: p };
    }
    case 5: {
      const map = new Map<number | string, CborValue>();
      let p = o;
      for (let i = 0; i < len; i++) {
        const k = cborDecode(buf, p);
        p = k.offset;
        const v = cborDecode(buf, p);
        p = v.offset;
        if (typeof k.value === 'number' || typeof k.value === 'string') map.set(k.value, v.value);
      }
      return { value: map, offset: p };
    }
    default: {
      if (info === 20) return { value: false, offset: o };
      if (info === 21) return { value: true, offset: o };
      if (info === 22) return { value: null, offset: o };
      if (info === 26) return { value: buf.readFloatBE(o - 4), offset: o };
      if (info === 27) return { value: buf.readDoubleBE(o - 8), offset: o };
      throw new Error('cbor: unsupported value');
    }
  }
}

const asBytes = (v: CborValue | undefined): Buffer | null =>
  v instanceof Uint8Array ? Buffer.from(v) : null;

type CoseKey = { alg: number; jwk: JsonWebKey; key: KeyObject };

// COSE_Key (RFC 8152 §7) → JWK. Supports the three algorithms browsers offer:
// ES256 (-7), RS256 (-257) and EdDSA over Ed25519 (-8).
function coseToKey(cose: Buffer): CoseKey | null {
  let decoded: CborValue;
  try {
    decoded = cborDecode(cose).value;
  } catch {
    return null;
  }
  if (!(decoded instanceof Map)) return null;
  const kty = decoded.get(1);
  const alg = typeof decoded.get(3) === 'number' ? (decoded.get(3) as number) : 0;
  const build = (jwk: JsonWebKey, fallbackAlg: number): CoseKey | null => {
    try {
      return { alg: alg || fallbackAlg, jwk, key: createPublicKey({ key: jwk, format: 'jwk' }) };
    } catch {
      return null;
    }
  };
  if (kty === 2) {
    const crv = decoded.get(-1);
    const x = asBytes(decoded.get(-2));
    const y = asBytes(decoded.get(-3));
    if (crv !== 1 || !x || !y) return null; // 1 = P-256
    return build({ kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url') }, -7);
  }
  if (kty === 3) {
    const n = asBytes(decoded.get(-1));
    const e = asBytes(decoded.get(-2));
    if (!n || !e) return null;
    return build({ kty: 'RSA', n: n.toString('base64url'), e: e.toString('base64url') }, -257);
  }
  if (kty === 1) {
    const crv = decoded.get(-1);
    const x = asBytes(decoded.get(-2));
    if (crv !== 6 || !x) return null; // 6 = Ed25519
    return build({ kty: 'OKP', crv: 'Ed25519', x: x.toString('base64url') }, -8);
  }
  return null;
}

type ParsedAuthData = {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  credId?: Buffer;
  coseKey?: Buffer;
};

const FLAG_UP = 0x01;
const FLAG_AT = 0x40;

function parseAuthData(buf: Buffer): ParsedAuthData | null {
  if (buf.length < 37) return null;
  const out: ParsedAuthData = {
    rpIdHash: buf.subarray(0, 32),
    flags: buf[32],
    counter: buf.readUInt32BE(33),
  };
  if (out.flags & FLAG_AT) {
    // flags + counter + AAGUID(16) + credentialIdLength(2)
    if (buf.length < 55) return null;
    const credLen = buf.readUInt16BE(53);
    const start = 55;
    if (credLen === 0 || buf.length < start + credLen + 1) return null;
    out.credId = buf.subarray(start, start + credLen);
    out.coseKey = buf.subarray(start + credLen);
  }
  return out;
}

const b64json = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function clientDataOk(
  b64: string,
  expectedType: string,
  expectedChallenge: string,
  expectedOrigin: string,
): boolean {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return false;
  }
  return (
    d.type === expectedType &&
    d.challenge === expectedChallenge &&
    d.origin === expectedOrigin &&
    d.crossOrigin === false
  );
}

type CredentialResponse = {
  id?: unknown;
  type?: unknown;
  response?: Record<string, unknown>;
};

export type RegistrationResult = {
  id: string;
  publicKey: string;
  alg: number;
  counter: number;
  transports: string;
};
export type FactorError =
  | 'bad_response'
  | 'bad_challenge'
  | 'bad_key'
  | 'bad_signature'
  | 'replayed';

function verifyRegistration(
  raw: unknown,
  expectedChallenge: string,
  rpId: string,
  origin: string,
): RegistrationResult | FactorError {
  const cred = (raw ?? null) as CredentialResponse | null;
  if (!cred || typeof cred !== 'object' || cred.type !== 'public-key' || !cred.response) {
    return 'bad_response';
  }
  const clientDataJSON = b64json(cred.response.clientDataJSON);
  const attestationObject = b64json(cred.response.attestationObject);
  if (!clientDataJSON || !attestationObject) return 'bad_response';
  if (!clientDataOk(clientDataJSON, 'webauthn.create', expectedChallenge, origin)) {
    return 'bad_challenge';
  }
  let att: CborValue;
  try {
    att = cborDecode(Buffer.from(attestationObject, 'base64url')).value;
  } catch {
    return 'bad_response';
  }
  if (!(att instanceof Map)) return 'bad_response';
  const authDataRaw = asBytes(att.get('authData'));
  if (!authDataRaw) return 'bad_response';
  const authData = parseAuthData(authDataRaw);
  if (!authData) return 'bad_response';
  if (!authData.rpIdHash.equals(createHash('sha256').update(rpId).digest())) return 'bad_challenge';
  if (!(authData.flags & FLAG_UP)) return 'bad_response';
  if (!authData.credId || !authData.coseKey) return 'bad_response';
  const cose = coseToKey(authData.coseKey);
  if (!cose) return 'bad_key';
  const transports = Array.isArray(cred.response.transports)
    ? cred.response.transports.filter((t): t is string => typeof t === 'string').join(',')
    : '';
  return {
    id: authData.credId.toString('base64url'),
    publicKey: authData.coseKey.toString('base64url'),
    alg: cose.alg,
    counter: authData.counter,
    transports,
  };
}

// Check an assertion and return the new signature counter. The signature covers
// authenticatorData || SHA-256(clientDataJSON).
function verifyAssertion(
  raw: unknown,
  expectedChallenge: string,
  rpId: string,
  origin: string,
  record: PasskeyRecord,
): { counter: number } | FactorError {
  const cred = (raw ?? null) as CredentialResponse | null;
  if (!cred || typeof cred !== 'object' || cred.type !== 'public-key' || !cred.response) {
    return 'bad_response';
  }
  const resp = cred.response;
  const clientDataJSON = b64json(resp.clientDataJSON);
  const authenticatorData = b64json(resp.authenticatorData);
  const signature = b64json(resp.signature);
  if (!clientDataJSON || !authenticatorData || !signature) return 'bad_response';
  if (!clientDataOk(clientDataJSON, 'webauthn.get', expectedChallenge, origin)) {
    return 'bad_challenge';
  }
  const authDataRaw = Buffer.from(authenticatorData, 'base64url');
  const authData = parseAuthData(authDataRaw);
  if (!authData) return 'bad_response';
  if (!authData.rpIdHash.equals(createHash('sha256').update(rpId).digest())) return 'bad_challenge';
  if (!(authData.flags & FLAG_UP)) return 'bad_response';

  const cose = coseToKey(Buffer.from(record.publicKey, 'base64url'));
  if (!cose) return 'bad_key';
  const signed = Buffer.concat([
    authDataRaw,
    createHash('sha256').update(Buffer.from(clientDataJSON, 'base64url')).digest(),
  ]);
  const sig = Buffer.from(signature, 'base64url');
  let ok = false;
  try {
    if (cose.alg === -7) {
      ok = verifySignature('sha256', signed, { key: cose.key, dsaEncoding: 'der' }, sig);
    } else if (cose.alg === -257) {
      ok = verifySignature('sha256', signed, cose.key, sig);
    } else if (cose.alg === -8) {
      ok = verifySignature(null, signed, cose.key, sig);
    }
  } catch {
    ok = false;
  }
  if (!ok) return 'bad_signature';
  // A counter that goes backwards is the cloned-authenticator signal. Many
  // platform authenticators always send 0, so a zero is not an error.
  if (record.counter > 0 && authData.counter > 0 && authData.counter <= record.counter) {
    return 'replayed';
  }
  return { counter: authData.counter };
}

// The relying party this request belongs to: the origin the request arrived on,
// so a tunnel, a PaaS domain and localhost all work with no configuration.
//
// A split deployment serves login on its own subdomain (auth.example.com) while
// the page runs on the site (example.com). A passkey ceremony belongs to the
// PAGE: the browser signs the page's origin, and the id must be a domain that
// covers it. LINED_RP_ID names that id, and the first LINED_WEB_ORIGINS is the
// page's origin.
const CONFIGURED_RP_ID = (process.env.LINED_RP_ID ?? '').trim().toLowerCase();
function rpFor(req: Request): { id: string; origin: string } {
  const url = new URL(requestOrigin(req) || `http://localhost:${process.env.PORT || '8787'}`);
  if (!CONFIGURED_RP_ID) return { id: url.hostname, origin: url.origin };
  const siteOrigin = [...pageOrigins][0];
  return { id: CONFIGURED_RP_ID, origin: siteOrigin ? new URL(siteOrigin).origin : url.origin };
}

const newChallenge = (): string => randomBytes(32).toString('base64url');
const newNonce = (): string => randomBytes(18).toString('base64url');

// ── Routes ──────────────────────────────────────────────────────────────────

export const authFactorsRouter = Router();

const userJson = (u: { username: string; isAdmin: boolean; isVerified: boolean }) => u;

function passkeysJson(userId: string) {
  return listPasskeys(userId).map((p) => ({
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt,
  }));
}

// What this account has turned on — never the TOTP secret.
authFactorsRouter.get('/auth/security', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const totp = getTotp(id);
  res.json({
    totp: !!totp?.enabled,
    totpPending: !!totp && !totp.enabled,
    passkeys: passkeysJson(id),
  });
});

// Start TOTP enrolment: mint a secret and hand back the otpauth:// URL. Nothing
// is enforced until a correct code proves the app holds it.
authFactorsRouter.post('/auth/totp/setup', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  if (!factors.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const user = findUserById(id);
  if (!user) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const secret = base32Encode(randomBytes(20));
  setTotpSecret(id, secret);
  logEvent({ event: '2fa.setup', actorId: id, actorName: user.username, ip: clientIp(req) });
  res.json({ secret, uri: otpauthUrl(user.username, secret) });
});

authFactorsRouter.post('/auth/totp/enable', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  if (!codeAttempts.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const totp = getTotp(id);
  if (!totp) {
    res.status(400).json({ error: 'no_setup' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = typeof body.code === 'string' ? body.code : '';
  const step = verifyTotpCode(totp.secret, code, Date.now());
  if (!step) {
    res.status(401).json({ error: 'bad_totp' });
    return;
  }
  // No step claim here: proving the app works must not burn the code the user
  // may want to sign in with a moment later.
  enableTotp(id);
  const user = findUserById(id);
  if (user) logEvent({ event: '2fa.enable', actorId: id, actorName: user.username, ip: clientIp(req) });
  res.json({ ok: true, totp: true });
});

// Turning it off needs the password: a stolen session alone must not be able to
// remove the second factor.
authFactorsRouter.post('/auth/totp/disable', async (req, res, next) => {
  try {
    const id = accountId(req);
    if (!id) {
      res.status(401).json({ error: 'login_required' });
      return;
    }
    if (!factors.allow(clientIp(req), Date.now())) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : '';
    if (!(await verifyUserPassword(id, password))) {
      res.status(403).json({ error: 'invalid' });
      return;
    }
    deleteTotp(id);
    const user = findUserById(id);
    if (user) logEvent({ event: '2fa.disable', actorId: id, actorName: user.username, ip: clientIp(req) });
    res.json({ ok: true, totp: false });
  } catch (err) {
    next(err);
  }
});

// Registration ceremony, step 1: options + a stored challenge for this account.
authFactorsRouter.post('/auth/passkeys/options', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  if (!factors.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const user = findUserById(id);
  if (!user) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const rp = rpFor(req);
  const challenge = newChallenge();
  const challengeId = newNonce();
  storeChallenge(challengeId, challenge, id, 'register', Date.now(), CHALLENGE_TTL_MS);
  res.json({
    challengeId,
    publicKey: {
      challenge,
      rp: { id: rp.id, name: RP_NAME },
      user: {
        id: Buffer.from(id).toString('base64url'),
        name: user.username,
        displayName: user.username,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
        { type: 'public-key', alg: -8 },
      ],
      timeout: CHALLENGE_TTL_MS,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        requireResidentKey: false,
        userVerification: 'preferred',
      },
      excludeCredentials: listPasskeys(id).map((p) => ({ type: 'public-key', id: p.id })),
    },
  });
});

// Registration ceremony, step 2: verify and store the new public key.
authFactorsRouter.post('/auth/passkeys', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  if (!factors.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId : '';
  const stored = takeChallenge(challengeId, 'register');
  if (!stored || stored.userId !== id) {
    res.status(400).json({ error: 'challenge_expired' });
    return;
  }
  const name = (typeof body.name === 'string' ? body.name.trim() : '').slice(0, 40) || 'Passkey';
  const rp = rpFor(req);
  const result = verifyRegistration(body.response, stored.challenge, rp.id, rp.origin);
  if (typeof result === 'string') {
    res.status(result === 'bad_challenge' ? 400 : 401).json({ error: result });
    return;
  }
  if (passkeyById(result.id)) {
    res.status(409).json({ error: 'exists' });
    return;
  }
  const user = findUserById(id);
  if (!user) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const now = Date.now();
  insertPasskey({
    id: result.id,
    userId: id,
    name,
    publicKey: result.publicKey,
    alg: result.alg,
    counter: result.counter,
    transports: result.transports,
    createdAt: now,
    lastUsedAt: 0,
  });
  logEvent({ event: 'passkey.add', actorId: id, actorName: user.username, ip: clientIp(req) });
  res.json({ ok: true, passkeys: passkeysJson(id) });
});

authFactorsRouter.delete('/auth/passkeys/:id', (req, res) => {
  const id = accountId(req);
  if (!id) {
    res.status(401).json({ error: 'login_required' });
    return;
  }
  const removed = deletePasskey(String(req.params.id ?? ''), id);
  if (!removed) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const user = findUserById(id);
  if (user) logEvent({ event: 'passkey.remove', actorId: id, actorName: user.username, ip: clientIp(req) });
  res.json({ ok: true, passkeys: passkeysJson(id) });
});

// Login with a passkey, step 1. With no username this is a discoverable
// credential ("usernameless") request: the authenticator picks the account.
authFactorsRouter.post('/auth/passkeys/login/options', (req, res) => {
  if (!factors.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  let userId = '';
  let allow: { type: string; id: string }[] = [];
  if (username) {
    const u = findUserByName(username);
    if (u) {
      userId = u.id;
      allow = listPasskeys(u.id).map((p) => ({ type: 'public-key', id: p.id }));
    }
  }
  const rp = rpFor(req);
  const challenge = newChallenge();
  const challengeId = newNonce();
  storeChallenge(challengeId, challenge, userId, 'login', Date.now(), CHALLENGE_TTL_MS);
  res.json({
    challengeId,
    publicKey: {
      challenge,
      rpId: rp.id,
      timeout: CHALLENGE_TTL_MS,
      userVerification: 'preferred',
      allowCredentials: allow,
    },
  });
});

// Login with a passkey, step 2: verify, then issue the same session cookie a
// password login would.
authFactorsRouter.post('/auth/passkeys/login', (req, res) => {
  if (!factors.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const challengeId = typeof body.challengeId === 'string' ? body.challengeId : '';
  const stored = takeChallenge(challengeId, 'login');
  if (!stored) {
    res.status(400).json({ error: 'challenge_expired' });
    return;
  }
  const cred = (body.response ?? null) as CredentialResponse | null;
  const credId = cred && typeof cred.id === 'string' ? cred.id : '';
  const record = credId ? passkeyById(credId) : undefined;
  if (!record) {
    res.status(401).json({ error: 'invalid' });
    return;
  }
  if (stored.userId && stored.userId !== record.userId) {
    res.status(401).json({ error: 'invalid' });
    return;
  }
  const rp = rpFor(req);
  const checked = verifyAssertion(body.response, stored.challenge, rp.id, rp.origin, record);
  if (typeof checked === 'string') {
    res.status(401).json({ error: checked });
    return;
  }
  const user = findUserById(record.userId);
  if (!user) {
    res.status(401).json({ error: 'invalid' });
    return;
  }
  if (user.isBanned) {
    res.status(403).json({ error: 'banned' });
    return;
  }
  touchPasskey(record.id, checked.counter);
  mintSession(req, res, user.id);
  logEvent({ event: 'passkey.login', actorId: user.id, actorName: user.username, ip: clientIp(req) });
  res.json({ user: userJson(publicUser(user, isPlus(user.id))) });
});

// Password login step 2: the ticket proves the password already checked out, so
// only the code has to be verified here.
authFactorsRouter.post('/auth/login/totp', (req, res) => {
  if (!codeAttempts.allow(clientIp(req), Date.now())) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const ticket = typeof body.ticket === 'string' ? body.ticket : '';
  const code = typeof body.code === 'string' ? body.code : '';
  if (!ticket) {
    res.status(401).json({ error: 'twofa_expired' });
    return;
  }
  const hash = sha256Hex(ticket);
  const pending = peekLoginTicket(hash);
  if (!pending) {
    res.status(401).json({ error: 'twofa_expired' });
    return;
  }
  const user = findUserById(pending.userId);
  if (!user) {
    res.status(401).json({ error: 'twofa_expired' });
    return;
  }
  if (user.isBanned) {
    consumeLoginTicket(hash);
    res.status(403).json({ error: 'banned' });
    return;
  }
  const totp = getTotp(user.id);
  if (!totp?.enabled) {
    // The factor was turned off between the two steps: finish the login.
    consumeLoginTicket(hash);
    mintSession(req, res, user.id);
    res.json({ user: userJson(publicUser(user, isPlus(user.id))) });
    return;
  }
  const step = verifyTotpCode(totp.secret, code, Date.now());
  // A wrong code keeps the ticket alive for a retry, but only a few times.
  if (!step) {
    if (pending.attempts + 1 >= LOGIN_TICKET_MAX_TRIES) {
      consumeLoginTicket(hash);
      res.status(401).json({ error: 'twofa_expired' });
      return;
    }
    res.status(401).json({ error: 'bad_totp' });
    return;
  }
  if (!claimTotpStep(user.id, step)) {
    // Same code presented twice: refuse it.
    res.status(401).json({ error: 'bad_totp' });
    return;
  }
  consumeLoginTicket(hash);
  mintSession(req, res, user.id);
  logEvent({ event: 'login', actorId: user.id, actorName: user.username, ip: clientIp(req), detail: { twoFactor: 'totp' } });
  res.json({ user: userJson(publicUser(user, isPlus(user.id))) });
});

export { LOGIN_TICKET_TTL_MS, LOGIN_TICKET_MAX_TRIES, sha256Hex };
export type { Response };
