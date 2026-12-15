// Lined — in-container supervisor: self-updating blue/green launcher.
//
// The container is no longer replaced on every app change. This process owns the
// public port and keeps running for the life of the container. It runs the app
// in "slots" (one process each) and swaps them without touching live matches:
//
//   public : $PORT ──► supervisor ──► active slot   (127.0.0.1:9100, 9101, …)
//                          │
//                          └────────► retiring slot (until its last socket closes)
//
// * HTTP requests go to the active slot.
// * A new WebSocket (/ws/lined, /ws/chat) also goes to the active slot. Once
//   open, a socket is pinned to the slot that accepted it, so a player in a
//   match keeps playing on the old process after an update.
// * When a slot is replaced it is "retired": it keeps its connections, takes no
//   new ones, and is stopped as soon as it has no WebSockets left (a match needs
//   live sockets, so no sockets means no match in progress). A hard cap stops a
//   forgotten slot after DRAIN_MAX_MS.
//
// Updates come from GitHub release assets built by .github/workflows/image.yml
// (one per image: dist/server for the site, or the service/server/game files for
// the other images). The supervisor detects which image it runs in, polls the
// `app-latest` release, downloads that image's asset named after its commit,
// unpacks it in a scratch dir, runs `linedx server/index.ts` there, waits for
// /api/health, then switches. A missing asset (CI is still building) just means
// the next poll has nothing to do.
//
// Env:
//   PORT                 public port (default 8787; Railway injects it)
//   APP_DIR              baked app dir (default /app)
//   RELEASES_DIR         scratch dir for unpacked releases (default /tmp/lined-releases)
//   SELF_UPDATE          set to 0 to start with polling off; on by default
//                        (staff can also turn it on/off from Admin → Update)
//   UPDATE_FEED_URL      JSON with a `sha`, or a GitHub release with `assets`
//                        (default: the app-latest release for REPO)
//   RELEASES_BASE_URL    dir the release assets live under
//   UPDATE_TAG           release tag holding the asset (default app-latest)
//   POLL_MS              poll interval (default 300000)
//   DRAIN_MAX_MS         hard cap on a retiring slot (default 1800000)
//   BOOT_TIMEOUT_MS      health-check wait for a new slot (default 90000)
//   TUNNEL_TOKEN         set by a Cloudflare Tunnel deployment; the supervisor
//                        then also listens on TUNNEL_PORT for cloudflared
//   TUNNEL_PORT          fixed tunnel origin port (default 8787)
//
// Run: linedx scripts/supervisor.mjs

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = parseInt(process.env.PORT || '8787', 10);
// The tunnel origin is a fixed local port: cloudflared (in this container) points
// at it, and the platform's injected PORT can change between deploys.
const TUNNEL_PORT = parseInt(process.env.TUNNEL_PORT || '8787', 10);
const APP_DIR = path.resolve(process.env.APP_DIR || '/app');
const RELEASES_DIR = path.resolve(process.env.RELEASES_DIR || path.join(os.tmpdir(), 'lined-releases'));
let selfUpdate = process.env.SELF_UPDATE !== '0';
const REPO = process.env.UPDATE_REPO || 'lineddots/lineddots';
const UPDATE_TAG = process.env.UPDATE_TAG || 'app-latest';
const UPDATE_FEED_URL =
  process.env.UPDATE_FEED_URL || `https://api.github.com/repos/${REPO}/releases/tags/${UPDATE_TAG}`;
const RELEASES_BASE_URL =
  process.env.RELEASES_BASE_URL || `https://github.com/${REPO}/releases/download`;
// Polling the unauthenticated GitHub API costs a request each time; 12/hour
// stays far under the 60/hour limit. A five-minute delay after a push is fine.
const POLL_MS = Math.max(15_000, parseInt(process.env.POLL_MS || '300000', 10));
// A retired slot with a socket that never closes cleanly (a dead peer) must not
// hold memory for the life of the container; a match is minutes, not hours.
const DRAIN_MAX_MS = Math.max(60_000, parseInt(process.env.DRAIN_MAX_MS || String(30 * 60_000), 10));
const BOOT_TIMEOUT_MS = Math.max(10_000, parseInt(process.env.BOOT_TIMEOUT_MS || '90000', 10));
const DATA_DIR = process.env.DATA_DIR || path.join(APP_DIR, 'data');
const INTERNAL_HOST = '127.0.0.1';
// The app child asks for an immediate poll through the control route below. The
// token is handed to the child only, so an outside caller cannot make the
// container swap in a release. In the split stack every app container shares
// LINED_NODE_SECRET, so the site's admin dashboard can control the other
// containers' supervisors too.
const CONTROL_TOKEN = process.env.SUPERVISOR_TOKEN || process.env.LINED_NODE_SECRET || crypto.randomUUID();
const PORT_BASE = parseInt(process.env.SLOT_PORT_BASE || '9100', 10);

const APP_FILES = ['server', 'src/game', 'package.json', 'tsconfig.json', 'tsconfig.server.json'];

// Which release asset this image uses. The image files say which image it is:
// a service or provider image has one folder under server/services, the site
// image has dist/, and the game image has neither services nor dist.
const ASSET_MARKERS = [
  ['lined-auth', 'server/services/auth/auth-routes.ts'],
  ['lined-player', 'server/services/player/ranked.ts'],
  ['lined-economy', 'server/services/economy/economy-routes.ts'],
  ['lined-moderation', 'server/services/moderation/verdict-routes.ts'],
  ['lined-chat', 'server/services/chat/chat.ts'],
  ['lined-replays', 'server/services/replays/replays.ts'],
  ['lined-provider', 'server/services/provider/provider.ts'],
];
function detectAssetPrefix() {
  for (const [prefix, rel] of ASSET_MARKERS) {
    if (fs.existsSync(path.join(APP_DIR, rel))) return prefix;
  }
  if (!fs.existsSync(path.join(APP_DIR, 'server/services'))) {
    return fs.existsSync(path.join(APP_DIR, 'dist/index.html')) ? 'lined-app' : 'lined-game';
  }
  return 'lined-app';
}
const ASSET_PREFIX = detectAssetPrefix();
const APP_HAS_DIST = fs.existsSync(path.join(APP_DIR, 'dist/index.html'));

// Visitor identity for tunnel traffic. The Cloudflare edge sets CF-Connecting-IP
// and drops any value the player sent; cloudflared forwards it here. Only
// cloudflared reaches the tunnel listener (loopback), so this is the real
// address. The app trusts this header from the loopback peer only (see
// clientIp in server/security.ts), and a client copy is stripped below on both
// listeners. Tunnel traffic never uses Railway's X-Real-IP: Railway is not in
// that path, and the peer would otherwise be cloudflared itself.
const VISITOR_IP_HEADER = 'x-lined-client-ip';

function singleHeader(value) {
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] || '' : '';
}

/** @param {import('node:http').IncomingMessage} req */
function tunnelIp(req) {
  const cf = singleHeader(req.headers['cf-connecting-ip']).trim();
  if (net.isIP(cf)) return cf;
  const chain = singleHeader(req.headers['x-forwarded-for']);
  const last = chain.split(',').map((s) => s.trim()).filter(Boolean).at(-1) || '';
  return net.isIP(last) ? last : '';
}

/** Headers for the app slot: a client copy of the internal header never passes. */
function upstreamHeaders(req, tunnel) {
  const headers = { ...req.headers };
  delete headers[VISITOR_IP_HEADER];
  const ip = tunnel ? tunnelIp(req) : '';
  if (ip) headers[VISITOR_IP_HEADER] = ip;
  return headers;
}

const log = (...args) => console.log('[supervisor]', ...args);
const fail = (...args) => console.error('[supervisor]', ...args);

/** @typedef {{ id: string, dir: string, port: number, child: import('node:child_process').ChildProcess | null, sockets: Set<import('node:net').Socket>, inFlight: number, active: boolean, retiring: boolean, used: boolean, startedAt: number, retireAt: number }} Slot */

/** @type {Slot[]} */
const slots = [];
/** @type {Slot | null} */
let active = null;
let nextPort = PORT_BASE;
let runningSha = '';
let updating = false;
let stopping = false;

// ── Slots ────────────────────────────────────────────────────────────────────

function allocatePort() {
  for (let i = 0; i < 100; i += 1) {
    const port = nextPort;
    nextPort += 1;
    if (!slots.some((s) => s.port === port)) return port;
  }
  throw new Error('no free slot port');
}

function appCommand(dir) {
  // The release dir carries its own server/, src/game and dist; node_modules is
  // a link to the image's production tree (native modules match the platform).
  return { command: 'linedx', args: ['server/index.ts'], cwd: dir };
}

/** @param {string} dir @param {string} id @returns {Slot} */
function spawnSlot(dir, id) {
  const port = allocatePort();
  const { command, args, cwd } = appCommand(dir);
  // The slot serves the client from its own dist; the supervisor's APP_DIR is
  // not part of the app's environment.
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    HOST: INTERNAL_HOST,
    DATA_DIR,
    // Where the child reaches this supervisor (status + update control).
    SUPERVISOR_PORT: String(PORT),
    SUPERVISOR_TOKEN: CONTROL_TOKEN,
  };
  delete env.APP_DIR;
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  /** @type {Slot} */
  const slot = {
    id,
    dir,
    port,
    child,
    sockets: new Set(),
    inFlight: 0,
    active: false,
    retiring: false,
    used: false,
    startedAt: Date.now(),
    retireAt: 0,
  };
  slots.push(slot);
  child.on('exit', (code, signal) => {
    log(`slot ${id} exited (code ${code ?? '-'}, signal ${signal ?? '-'})`);
    slot.child = null;
    slot.active = false;
    removeSlot(slot);
    // A promoted release that dies must not leave the port dead: fall back to
    // the newest process that is still alive (the old build, if it is draining).
    if (active === slot || active === null) {
      const fallback = slots
        .filter((s) => s.child)
        .sort((a, b) => Number(a.retiring) - Number(b.retiring) || b.startedAt - a.startedAt)[0];
      active = fallback || null;
      if (fallback) log(`serving slot ${fallback.id} after ${id} exited`);
    }
  });
  child.on('error', (err) => fail(`slot ${id} failed to start:`, err.message));
  log(`slot ${id} started on :${port} (${dir})`);
  return slot;
}

/** @param {Slot} slot */
function stopSlot(slot) {
  const child = slot.child;
  if (!child) return;
  slot.child = null;
  try {
    child.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  const killer = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }, 10_000);
  killer.unref();
}

/** @param {Slot} slot */
function removeSlot(slot) {
  const i = slots.indexOf(slot);
  if (i >= 0) slots.splice(i, 1);
  if (active === slot) active = null;
  // Only scratch releases are deleted; the baked app dir is part of the image.
  if (slot.used && path.resolve(slot.dir).startsWith(RELEASES_DIR + path.sep)) {
    fs.rm(slot.dir, { recursive: true, force: true }, () => {});
  }
}

// ── Health ───────────────────────────────────────────────────────────────────

function healthOnce(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: INTERNAL_HOST, port, path: '/api/health', timeout: 3000 },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          try {
            resolve(res.statusCode === 200 && JSON.parse(body).ok === true);
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

async function waitHealthy(slot, timeoutMs = BOOT_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!slot.child) return false;
    if (await healthOnce(slot.port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// ── Update feed ──────────────────────────────────────────────────────────────

function fetchText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http:') ? http : https;
    const req = mod.get(
      url,
      {
        timeout: 20_000,
        headers: { 'user-agent': 'lined-supervisor', accept: 'application/vnd.github+json' },
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirects < 4
        ) {
          res.resume();
          resolve(fetchText(new URL(res.headers.location, url).toString(), redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => resolve(body));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http:') ? http : https;
    const req = mod.get(url, { timeout: 120_000, headers: { 'user-agent': 'lined-supervisor' } }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307) {
        res.resume();
        if (!res.headers.location) {
          reject(new Error('redirect without location'));
          return;
        }
        download(new URL(res.headers.location, url).toString(), dest).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
  });
}

// The feed is either a plain `{ sha }` (tests, custom setups) or a GitHub
// release whose asset name carries the commit it was built from.
async function releaseSha() {
  const data = JSON.parse(await fetchText(UPDATE_FEED_URL));
  let sha = typeof data.sha === 'string' ? data.sha : '';
  if (!sha && Array.isArray(data.assets)) {
    const pattern = new RegExp(`^${ASSET_PREFIX}-([0-9a-f]{7,40})\\.tar\\.gz$`);
    for (const asset of data.assets) {
      const m = pattern.exec(String(asset?.name || ''));
      if (m) {
        sha = m[1];
        break;
      }
    }
  }
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error('update feed has no release asset for a commit');
  return sha;
}

async function applyUpdate(sha) {
  if (updating || stopping) return;
  updating = true;
  const short = sha.slice(0, 12);
  let dir = '';
  try {
    log(`update available: ${short}`);
    const asset = `${ASSET_PREFIX}-${short}.tar.gz`;
    const url = `${RELEASES_BASE_URL.replace(/\/$/, '')}/${UPDATE_TAG}/${asset}`;
    fs.mkdirSync(RELEASES_DIR, { recursive: true });
    dir = path.join(RELEASES_DIR, short);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const archive = path.join(RELEASES_DIR, `${short}.tar.gz`);
    await download(url, archive);
    await run('tar', ['-xzf', archive, '-C', dir], RELEASES_DIR);
    fs.rmSync(archive, { force: true });

    const missing = APP_FILES.filter((p) => !fs.existsSync(path.join(dir, p)));
    if (APP_HAS_DIST && !fs.existsSync(path.join(dir, 'dist/index.html'))) missing.push('dist/index.html');
    if (missing.length) throw new Error(`release ${short} is missing ${missing.join(', ')}`);

    // Dependencies are shared: the image already installed production-only
    // modules, and their native build matches this platform.
    const modules = path.join(APP_DIR, 'node_modules');
    if (fs.existsSync(modules) && !fs.existsSync(path.join(dir, 'node_modules'))) {
      fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'dir');
    }

    const slot = spawnSlot(dir, short);
    slot.used = true;
    if (!slot.child) throw new Error('release process did not start');
    if (!(await waitHealthy(slot))) {
      fail(`release ${short} did not become healthy; keeping the current slot`);
      stopSlot(slot);
      return;
    }

    const previous = active;
    slot.active = true;
    active = slot;
    runningSha = sha;
    log(`now serving ${short}`);
    if (previous) retire(previous);
  } catch (err) {
    fail('update failed:', err instanceof Error ? err.message : String(err));
    if (dir) fs.rm(dir, { recursive: true, force: true }, () => {});
  } finally {
    updating = false;
  }
}

/** @param {Slot} slot */
function retire(slot) {
  slot.retiring = true;
  slot.active = false;
  slot.retireAt = Date.now();
  log(`retiring slot ${slot.id}; ${slot.sockets.size} socket(s) still open`);
  checkDrain(slot);
}

/** @param {Slot} slot */
function checkDrain(slot) {
  if (!slot.retiring) return;
  // A live match needs an open game socket. No sockets and no request in flight
  // means nothing can still depend on this process.
  if (slot.sockets.size === 0 && slot.inFlight === 0) {
    log(`slot ${slot.id} drained; stopping it`);
    stopSlot(slot);
    return;
  }
  if (Date.now() - slot.retireAt > DRAIN_MAX_MS) {
    log(`slot ${slot.id} hit the drain cap; stopping it`);
    stopSlot(slot);
  }
}

// ── Proxy ────────────────────────────────────────────────────────────────────

const agent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15_000 });

function sendJSON(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

function controlAllowed(req, res) {
  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, error: 'post_required' });
    return false;
  }
  const given = typeof req.headers['x-supervisor-token'] === 'string' ? req.headers['x-supervisor-token'] : '';
  const a = Buffer.from(given);
  const b = Buffer.from(CONTROL_TOKEN);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    sendJSON(res, 403, { ok: false, error: 'forbidden' });
    return false;
  }
  return true;
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function handleRequest(req, res, tunnel = false) {
  // The admin console's Update tab asks for a poll now instead of waiting for
  // the next tick, and can turn automatic self-update on or off. POST only, and
  // only with the token the child was handed.
  if (req.url === '/__supervisor/update') {
    req.resume();
    if (!controlAllowed(req, res)) return;
    if (!selfUpdate || stopping) {
      sendJSON(res, 409, { ok: false, error: 'self_update_off', updating });
      return;
    }
    schedulePoll(0);
    log('update requested from the app');
    sendJSON(res, 200, { ok: true, updating });
    return;
  }
  if (req.url === '/__supervisor/self-update') {
    if (!controlAllowed(req, res)) {
      req.resume();
      return;
    }
    void readBody(req)
      .then((text) => {
        let enabled;
        try {
          enabled = JSON.parse(text || '{}').enabled;
        } catch {
          enabled = undefined;
        }
        if (typeof enabled !== 'boolean') {
          sendJSON(res, 400, { ok: false, error: 'enabled_required', selfUpdate });
          return;
        }
        selfUpdate = enabled;
        if (!selfUpdate && pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (selfUpdate) schedulePoll(0);
        log(`self-update ${selfUpdate ? 'on' : 'off'} from the admin dashboard`);
        sendJSON(res, 200, { ok: true, selfUpdate });
      })
      .catch(() => sendJSON(res, 400, { ok: false, error: 'bad_request', selfUpdate }));
    return;
  }
  if (req.url === '/__supervisor/status') {
    sendJSON(res, 200, {
      commit: runningSha,
      active: active ? { id: active.id, port: active.port, sockets: active.sockets.size } : null,
      slots: slots.map((s) => ({
        id: s.id,
        port: s.port,
        pid: s.child?.pid ?? null,
        active: s.active,
        retiring: s.retiring,
        sockets: s.sockets.size,
      })),
      updating,
      selfUpdate,
    });
    return;
  }
  const slot = active;
  if (!slot || !slot.child) {
    res.writeHead(503, { 'content-type': 'text/plain', 'retry-after': '3' });
    res.end('server starting');
    return;
  }
  slot.inFlight += 1;
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    slot.inFlight = Math.max(0, slot.inFlight - 1);
    if (slot.retiring) checkDrain(slot);
  };
  const upstream = http.request(
    {
      host: INTERNAL_HOST,
      port: slot.port,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req, tunnel),
      agent,
    },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
      up.on('end', finish);
      up.on('close', finish);
    },
  );
  // A client that walks away must not leave a request open on a draining slot.
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  upstream.on('error', () => {
    finish();
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
    } else {
      res.end();
    }
  });
  req.pipe(upstream);
}

const server = http.createServer((req, res) => handleRequest(req, res, false));
server.on('error', (err) => fail('http server error:', err.message));
/** @type {import('node:http').Server | null} */
let tunnelServer = null;

function handleUpgrade(req, socket, head, tunnel = false) {
  const slot = active;
  if (!slot || !slot.child) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    return;
  }
  // The socket is pinned to this slot for its whole life, which is what lets a
  // match outlive the update that replaced this process.
  slot.sockets.add(socket);
  const upstream = net.connect(slot.port, INTERNAL_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === VISITOR_IP_HEADER) continue;
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    const ip = tunnel ? tunnelIp(req) : '';
    if (ip) lines.push(`${VISITOR_IP_HEADER}: ${ip}`);
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const drop = () => {
    slot.sockets.delete(socket);
    if (slot.retiring) checkDrain(slot);
  };
  socket.on('close', drop);
  socket.on('error', drop);
  upstream.on('error', () => {
    drop();
    socket.destroy();
  });
}
server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, false));

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  fs.mkdirSync(RELEASES_DIR, { recursive: true });
  if (ASSET_PREFIX === 'lined-app' && !APP_HAS_DIST) {
    fail(`no built client in ${APP_DIR}/dist — run this from the app image`);
  }
  const slot = spawnSlot(APP_DIR, 'image');
  if (await waitHealthy(slot)) {
    slot.active = true;
    active = slot;
    log(`serving the image build on :${PORT}`);
  } else {
    fail('the image build did not become healthy; staying on 503 until an update lands');
  }
  server.listen(PORT, '0.0.0.0', () => log(`listening on :${PORT}`));
  // With a Cloudflare tunnel, cloudflared dials a fixed local port from inside
  // this container. Serve that port too when the platform's PORT differs, so
  // the tunnel's configured origin never has to track a changing PORT. The
  // tunnel listener is loopback-only: it is not a second public port.
  if (process.env.TUNNEL_TOKEN && TUNNEL_PORT !== PORT) {
    tunnelServer = http.createServer((req, res) => handleRequest(req, res, true));
    tunnelServer.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, true));
    tunnelServer.on('error', (err) => fail('tunnel listener error:', err.message));
    tunnelServer.listen(TUNNEL_PORT, INTERNAL_HOST, () =>
      log(`tunnel origin on ${INTERNAL_HOST}:${TUNNEL_PORT}`),
    );
  }
}

/** @type {NodeJS.Timeout | null} */
let pollTimer = null;

/** Run a poll in `ms` unless one is already queued. */
function schedulePoll(ms) {
  if (pollTimer || stopping || !selfUpdate) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void poll();
  }, ms);
  pollTimer.unref();
}

let pollRunning = false;

async function poll() {
  if (!selfUpdate || stopping) return;
  // A control request can land during a poll (or a swap); keep one in flight and
  // let the next tick carry on, so the loop never runs twice or stops early.
  if (pollRunning) {
    schedulePoll(POLL_MS);
    return;
  }
  pollRunning = true;
  try {
    const sha = await releaseSha();
    if (sha !== runningSha) await applyUpdate(sha);
  } catch {
    // A flaky network or the API rate limit is not an outage: try again next tick.
  } finally {
    pollRunning = false;
  }
  schedulePoll(POLL_MS);
}

process.on('SIGTERM', () => {
  log('stopping');
  stopping = true;
  for (const slot of slots.slice()) stopSlot(slot);
  server.close();
  tunnelServer?.close();
  setTimeout(() => process.exit(0), 8_000).unref();
});
process.on('SIGINT', () => process.kill(process.pid, 'SIGTERM'));

// A supervisor that dies takes every player with it, and Railway then replaces
// the whole container. Log and keep going instead.
process.on('uncaughtException', (err) => fail('uncaughtException', err));
process.on('unhandledRejection', (reason) => fail('unhandledRejection', reason));

// The drain check runs on a timer as well: a socket can close without an event
// we see (a killed peer), and the hard cap must fire even when it does not.
setInterval(() => {
  for (const slot of slots.slice()) if (slot.retiring) checkDrain(slot);
}, 15_000).unref();

await boot();
if (selfUpdate) schedulePoll(5_000);
