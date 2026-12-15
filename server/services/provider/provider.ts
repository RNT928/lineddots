// Cloudflare One service provider: a custom device posture integration.
//
// Cloudflare One polls this endpoint and expects a posture score for each
// device it sends. Lined scores the *account behind the device*: a verified
// Lined address is worth more than an unverified one, and an address with no
// account is worth nothing. That lets an administrator gate a Cloudflare Access
// application on "this person has a verified Lined account" (score 100).
//
// The contract (Cloudflare: Custom device posture integration):
//
//   POST /            { "devices": [ { "device_id", "email", "hostname", … } ] }
//   200               { "result": { "<device_id>": { "s2s_id": "", "score": 0-100 } } }
//
// Authentication: the endpoint sits behind a Cloudflare Access application with
// a Service Auth policy, so Cloudflare validates the service token at the edge
// and forwards the visitor's Access JWT in `Cf-Access-Jwt-Assertion`. The origin
// verifies that JWT itself (signature against the team's certificates, audience,
// issuer, expiry), so a request that bypasses Access — a direct hit on the
// container, a network misconfiguration — is refused. That is what Cloudflare's
// documentation asks of a custom provider.

import { createPublicKey, verify as verifySignature, type JsonWebKey, type KeyObject } from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import { userContact, userIdForEmail } from '../../db';
import { clientIp, RateLimiter } from '../../security';

const SCORE_VERIFIED = 100;
const SCORE_UNVERIFIED = 50;
const SCORE_UNKNOWN = 0;

// 1,000 devices per request is Cloudflare's cap; the body stays far below 1 MB.
const MAX_DEVICES = 1000;
const MAX_POLLS_PER_MINUTE = 12;

// `myteam.cloudflareaccess.com` or `https://myteam.cloudflareaccess.com`.
const teamDomain = (): string => {
  const raw = (process.env.CF_ACCESS_TEAM_DOMAIN ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
};
const audience = (process.env.CF_ACCESS_AUD ?? '').trim();

// A provider with no Access team configured cannot tell a real poll from a
// stranger's POST, so it refuses every request instead of guessing. The one
// exception is an explicit opt-in for local development.
const insecure = process.env.LINED_PROVIDER_INSECURE === '1';

type Device = {
  device_id: string;
  email?: string;
  serial_number?: string;
  mac_address?: string;
  virtual_ipv4?: string;
  hostname?: string;
};

// ── Access JWT ───────────────────────────────────────────────────────────────

type Certs = { keys: Map<string, KeyObject>; at: number };
let certs: Certs = { keys: new Map(), at: 0 };
const CERTS_TTL_MS = 60 * 60_000;

async function accessKeys(now: number): Promise<Map<string, KeyObject>> {
  if (certs.keys.size && now - certs.at < CERTS_TTL_MS) return certs.keys;
  const url = `${teamDomain()}/cdn-cgi/access/certs`;
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`certs ${response.status}`);
  const body = (await response.json()) as { keys?: unknown; public_certs?: unknown };
  const list = Array.isArray(body.keys)
    ? body.keys
    : Array.isArray(body.public_certs)
      ? body.public_certs
      : [];
  const keys = new Map<string, KeyObject>();
  for (const entry of list as Record<string, unknown>[]) {
    const kid = typeof entry.kid === 'string' ? entry.kid : '';
    if (!kid) continue;
    try {
      // Cloudflare publishes the signing keys as JWKs; Node imports a JWK
      // straight into a public key.
      keys.set(kid, createPublicKey({ key: entry as unknown as JsonWebKey, format: 'jwk' }));
    } catch {
      // A key this runtime cannot read is skipped; a token signed with it fails
      // closed below.
    }
  }
  if (!keys.size) throw new Error('certs empty');
  certs = { keys, at: now };
  return keys;
}

const decode = (part: string): Buffer => Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// True when the header carries a valid Access JWT for this team and audience.
async function accessTokenOk(req: Request, now: number): Promise<boolean> {
  const header = req.get('cf-access-jwt-assertion') ?? '';
  const parts = header.split('.');
  if (parts.length !== 3) return false;
  let head: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number };
  try {
    head = JSON.parse(decode(parts[0]!).toString('utf8')) as typeof head;
    payload = JSON.parse(decode(parts[1]!).toString('utf8')) as typeof payload;
  } catch {
    return false;
  }
  if (head.alg !== 'RS256' || !head.kid) return false;
  const key = await accessKeys(now).then((keys) => keys.get(head.kid!)).catch(() => undefined);
  if (!key) return false;
  if (!verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, decode(parts[2]!))) {
    return false;
  }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud ?? ''];
  if (audience && !aud.includes(audience)) return false;
  const team = teamDomain().replace(/^https:\/\//i, '');
  if (team && payload.iss !== team) return false;
  const exp = Number(payload.exp ?? 0) * 1000;
  if (!exp || now >= exp + 30_000) return false; // small clock skew, never far
  return true;
}

// ── Scoring ──────────────────────────────────────────────────────────────────

// The account behind the address decides the score. `s2s_id` stays empty: Lined
// has no third-party device id to hand back.
function scoreFor(email: string): number {
  const address = email.trim().toLowerCase();
  if (!address) return SCORE_UNKNOWN;
  const account = userIdForEmail(address);
  if (!account) return SCORE_UNKNOWN;
  return userContact(account).emailVerified ? SCORE_VERIFIED : SCORE_UNVERIFIED;
}

function readDevices(body: unknown): Device[] {
  const record = (body ?? {}) as { devices?: unknown };
  const list = Array.isArray(record.devices) ? record.devices : Array.isArray(body) ? body : [];
  const devices: Device[] = [];
  for (const entry of list.slice(0, MAX_DEVICES)) {
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    const id = typeof value.device_id === 'string' ? value.device_id : '';
    if (!id) continue;
    devices.push({
      device_id: id,
      email: typeof value.email === 'string' ? value.email : '',
      serial_number: typeof value.serial_number === 'string' ? value.serial_number : '',
      mac_address: typeof value.mac_address === 'string' ? value.mac_address : '',
      virtual_ipv4: typeof value.virtual_ipv4 === 'string' ? value.virtual_ipv4 : '',
      hostname: typeof value.hostname === 'string' ? value.hostname : '',
    });
  }
  return devices;
}

// ── Routes ───────────────────────────────────────────────────────────────────

const polls = new RateLimiter(MAX_POLLS_PER_MINUTE, 60_000);

// A poll, at `/` or `/posture` (both are accepted so a trailing path in the
// dashboard's REST API URL still works).
const poll = async (req: Request, res: Response): Promise<void> => {
  const now = Date.now();
  if (!polls.allow(clientIp(req), now)) {
    res.setHeader('Retry-After', '60');
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  if (!audience || !teamDomain()) {
    if (!insecure) {
      res.status(503).json({ error: 'provider_not_configured' });
      return;
    }
  } else if (!(await accessTokenOk(req, now))) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }

  const devices = readDevices(req.body);
  const result: Record<string, { s2s_id: string; score: number }> = {};
  const counts = { verified: 0, unverified: 0, unknown: 0 };
  for (const device of devices) {
    const score = scoreFor(device.email ?? '');
    if (score === SCORE_VERIFIED) counts.verified++;
    else if (score === SCORE_UNVERIFIED) counts.unverified++;
    else counts.unknown++;
    result[device.device_id] = { s2s_id: '', score };
  }
  // No addresses in the log: a poll is only a count per outcome.
  console.log(
    `[provider] poll: ${devices.length} device(s) — ${counts.verified} verified, ` +
      `${counts.unverified} unverified, ${counts.unknown} unknown`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.json({ result });
};

// What this endpoint is, for a human with curl and for Cloudflare's "Test and
// save": a GET must answer, not 404.
const describe = (_req: Request, res: Response): void => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    provider: 'lined',
    kind: 'cloudflare-one-custom-device-posture',
    endpoint: 'POST /',
    auth: 'Cloudflare Access JWT (Cf-Access-Jwt-Assertion)',
    scores: {
      '100': 'the address belongs to a verified Lined account',
      '50': 'the address belongs to a Lined account that is not verified yet',
      '0': 'no Lined account for the address',
    },
  });
};

// `root` is true when this container serves nothing else, so the poll answers at
// `/`. A single container that also serves the site keeps it at `/posture`: a
// bare `GET /` there is the home page.
export function createProviderRouter(options: { root?: boolean } = {}): Router {
  const router = Router();
  const json = express.json({ limit: '1mb' });
  const handle = (req: Request, res: Response, next: (err?: unknown) => void): void => {
    poll(req, res).catch(next);
  };
  router.post('/posture', json, handle);
  router.get('/posture', describe);
  if (options.root) {
    router.post('/', json, handle);
    router.get('/', describe);
  }
  return router;
}
