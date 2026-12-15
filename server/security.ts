import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { RequestHandler } from 'express';
import { CDN, setCdnCache } from './cdn';

const production = process.env.NODE_ENV === 'production';

// One public domain for the project. Every split-stack origin comes from it.
export const SITE_DOMAIN = 'lineddots.win';
export const SITE_ORIGIN = `https://${SITE_DOMAIN}`;
const subOrigin = (label: string): string => `https://${label}.${SITE_DOMAIN}`;
export const serviceOrigins = {
  auth: subOrigin('auth'),
  player: subOrigin('player'),
  economy: subOrigin('economy'),
  moderation: subOrigin('moderation'),
  chat: subOrigin('chat'),
  replays: subOrigin('replays'),
  game: subOrigin('server1'),
  game2: subOrigin('server2'),
} as const;

const hops = Number(process.env.TRUST_PROXY_HOPS ?? (process.env.RAILWAY_PROJECT_ID ? '1' : '0'));
if (!Number.isInteger(hops) || hops < 0 || hops > 8) throw new Error('Invalid TRUST_PROXY_HOPS');
export const trustedProxyHops = hops;

const normalizeIp = (ip: string): string => ip.trim().replace(/^::ffff:/, '');

const header = process.env.TRUST_PROXY_HEADER ?? (process.env.RAILWAY_PROJECT_ID ? 'x-real-ip' : 'x-forwarded-for');
if (!['x-real-ip', 'x-forwarded-for'].includes(header)) throw new Error('Invalid TRUST_PROXY_HEADER');
if (header === 'x-real-ip' && hops > 1) throw new Error('X-Real-IP requires exactly one trusted ingress');
export const trustedProxyHeader = header;

// The in-container supervisor (scripts/supervisor.mjs) resolves the visitor IP
// for Cloudflare Tunnel traffic and passes it in this header. It deletes any
// client-supplied copy first, and the value is accepted only from the loopback
// peer the supervisor connects from, so a public caller cannot forge it.
const SUPERVISOR_IP_HEADER = 'x-lined-client-ip';
const loopback = (ip: string): boolean => ip === '127.0.0.1' || ip === '::1';

// Railway overwrites X-Real-IP on both its public URL and Cloudflare custom
// domain (verified on production 2026-09-29). Its XFF chain contains extra edge
// addresses. Other proxies use an explicitly configured right-to-left XFF chain.
// Never accept CF-Connecting-IP from a publicly reachable origin.
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, proxyHops = trustedProxyHops, proxyHeader = trustedProxyHeader): string {
  const remote = normalizeIp(req.socket.remoteAddress ?? '');
  const fallback = isIP(remote) ? remote : 'unknown';
  const fromSupervisor = req.headers[SUPERVISOR_IP_HEADER];
  if (typeof fromSupervisor === 'string' && loopback(remote)) {
    const ip = normalizeIp(fromSupervisor);
    if (isIP(ip)) return ip;
  }
  if (!proxyHops) return fallback;
  const forwarded = req.headers[proxyHeader];
  if (typeof forwarded !== 'string') return fallback;
  const ip = proxyHeader === 'x-real-ip' ? normalizeIp(forwarded) :
    forwarded.split(',').map(normalizeIp).at(-proxyHops);
  return ip && isIP(ip) ? ip : fallback;
}

function privateHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]' || host.endsWith('.local')) return true;
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// What the origin helpers read: an Express request, or the raw WebSocket
// upgrade request. Nothing else is needed, so a test can pass a stub.
type OriginRequest = Pick<IncomingMessage, 'headers' | 'socket'>;

const one = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] ?? '' : value ?? '').split(',')[0].trim();

// The origin the browser is on, rebuilt from the request itself: the Host the
// ingress passed through, and the scheme it terminated. No configuration, so a
// tunnel, a PaaS domain or localhost all work as they are.
//
// X-Forwarded-* is read only from a peer already trusted for the visitor IP: the
// in-container supervisor on loopback, or a configured proxy hop. A direct
// caller controls its own headers, so it cannot choose the host or the scheme.
export function requestOrigin(req: OriginRequest): string {
  const trusted = trustedProxyHops > 0 || loopback(normalizeIp(req.socket.remoteAddress ?? ''));
  const host = (trusted ? one(req.headers['x-forwarded-host']) : '') || one(req.headers.host);
  const protoHeader = trusted ? one(req.headers['x-forwarded-proto']).toLowerCase() : '';
  const tls = (req.socket as { encrypted?: boolean }).encrypted === true;
  const proto = protoHeader === 'https' || (!protoHeader && tls) ? 'https' : 'http';
  try {
    const url = new URL(`${proto}://${host}`);
    return url.host === host ? url.origin : '';
  } catch {
    return '';
  }
}

// Multi-region (docs/MULTI-SERVER.md) and the split stack: a page served by the
// site opens its socket on a lineddots.win subdomain, so the Origin is a known
// project origin, not this request's own. Only these origins are accepted, and
// only for WebSocket upgrades — never for a state-changing HTTP request.
export const networkOrigins: ReadonlySet<string> = new Set([
  SITE_ORIGIN,
  serviceOrigins.auth,
  serviceOrigins.player,
  serviceOrigins.economy,
  serviceOrigins.moderation,
  serviceOrigins.chat,
  serviceOrigins.replays,
  serviceOrigins.game,
  serviceOrigins.game2,
]);

// The split deployment (docker-compose.yml) serves the pages on one hostname and
// the API and the sockets on others, so a browser request is cross-origin. The
// site origin may call this container with the session cookie. It is same-site
// (one registrable domain), so SameSite=Lax still stops other sites from forging
// a request.
export const pageOrigins: ReadonlySet<string> = new Set([SITE_ORIGIN]);

// A cross-origin request that carries credentials needs an exact
// Access-Control-Allow-Origin (never `*`), Allow-Credentials, and a preflight
// answer for the JSON POSTs. Unlisted origins get no CORS headers at all, so the
// browser blocks the response.
export const allowCors: RequestHandler = (req, res, next) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin || !(pageOrigins.has(origin) || networkOrigins.has(origin))) {
    next();
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.append('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-lined-node-secret');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
};

// A state-changing request is same-origin: the Origin must be the origin this
// request arrived on. Behind the tunnel the scheme comes from the edge's
// X-Forwarded-Proto, so the check holds while the app sees plain HTTP. The
// lineddots.win page origin counts as the project's own.
export function allowedOrigin(origin: string | undefined, req: OriginRequest, websocket = false): boolean {
  if (!origin) return !websocket || !production;
  try {
    const url = new URL(origin);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || origin !== url.origin) return false;
    if (!production && privateHost(url.hostname)) return true;
    const expected = requestOrigin(req);
    if (!expected) return false;
    if (url.origin === expected) return true;
    // A sibling region node's page joining a room hosted here, or the site
    // container's page reaching this container's socket (split deployment).
    if (websocket && (networkOrigins.has(url.origin) || pageOrigins.has(url.origin))) return true;
    // An ingress that sets no scheme header leaves the app on http while the
    // browser is on https: accept that one upgrade, never the downgrade.
    return url.protocol === 'https:' && url.host === new URL(expected).host;
  } catch {
    return false;
  }
}

// Fixed windows with a hard key budget; expired keys are evicted lazily.
export class RateLimiter {
  private hits = new Map<string, { until: number; n: number }>();
  constructor(private max: number, private windowMs: number, private maxKeys = 10_000) {}
  allow(key: string, now = Date.now()): boolean {
    const hit = this.hits.get(key);
    if (hit && now < hit.until) return ++hit.n <= this.max;
    if (!hit && this.hits.size >= this.maxKeys) {
      for (const [k, h] of this.hits) if (now >= h.until) this.hits.delete(k);
      if (this.hits.size >= this.maxKeys) return false;
    }
    this.hits.set(key, { until: now + this.windowMs, n: 1 });
    return true;
  }
}

const apiHits = new RateLimiter(120, 10_000);
export const protectApi: RequestHandler = (req, res, next) => {
  // API responses are per-session or mutate state: no browser or edge cache.
  setCdnCache(res, CDN.private);
  if (req.path === '/health') return next();
  if (!apiHits.allow(clientIp(req))) {
    res.setHeader('Retry-After', '10');
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (req.get('sec-fetch-site') === 'cross-site' ||
        !(allowedOrigin(req.get('origin'), req) || pageOrigins.has(req.get('origin') ?? '')))) {
    res.status(403).json({ error: 'origin_forbidden' });
    return;
  }
  next();
};
