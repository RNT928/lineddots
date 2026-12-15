// Lined — standalone server.
//
// One lined-run process hosts everything on a single port:
//   • the built web client (dist/, in production)
//   • the stats API           ->  /api/stats
//   • the authoritative game   ->  /ws/lined  (WebSocket)
//
// In development this process only serves /api and /ws/lined; the Vite dev
// server hosts the client and proxies those paths here (see vite.config.ts), so
// the browser always talks to a single origin — same as production.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { WebSocketServer, type WebSocket } from 'ws';
import { releaseRouter } from './release';
import { mountSeoPages, NOT_FOUND_HTML } from './seo-pages';
import { mountTicketPages } from './tickets';
import { accountId, adminUsernamesFromEnv } from './auth';
// Lined Plus: the Stripe subscription, its webhook and the customer portal.
import { subscriptionRouter } from './subscription';
import { friendsRouter, setFriendPresenceSource } from './friends';
import { mountProfilePages } from './profile-pages';
import { adminApiTokenEnabled, adminRouter, setLiveCountsSource } from './admin';
import { syncAdminsFromEnv } from './db';
import { attachLinedWs, createRoomForNode } from './lined-game';
import { nodeSecretMatches, startNodeHeartbeat } from './nodes';
import { allowCors, allowedOrigin, clientIp, pageOrigins, protectApi } from './security';
import { attackGate, attackRouter, startAttackAutoDetector } from './attack-mode';
import { markdownNegotiation } from './markdown';
import { apiCatalogRouter, discoveryLinkHeaders } from './api-catalog';
import { agentEndpointsRouter } from './agent-endpoints';
import { createOAuthRouter } from './oauth';
import { CDN, setCdnCache } from './cdn';

const LINED_WS_PATH = '/ws/lined';
const CHAT_WS_PATH = '/ws/chat';

// Which parts of the system this process runs. `all` (the default) is the
// single-container server: site, API, game socket and chat in one process.
// docker-compose.yml splits them into containers, one list each:
//   site       → web,api,game   pages + shell + core API + its own matches
//   auth       → auth           sign in, register, 2FA, passkeys, email, robot
//   player     → player         stats, profile, season, shop, leaderboard, ranked
//   economy    → economy        inventory, cases, inbox, market, trades
//   moderation → moderation     verdict queue, anti-cheat reports, telemetry, feedback
//   provider   → provider       Cloudflare One custom device posture endpoint (POST /)
//   chat       → chat           /api/chat and /ws/chat
//   replays    → replays        /api/replays and /api/match-replays (big files)
//   game       → game           /api/node/room and /ws/lined, placed by the site
const SERVICES = new Set(
  (process.env.LINED_SERVICES ?? 'all')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);
type Part =
  | 'web'
  | 'api'
  | 'game'
  | 'chat'
  | 'replays'
  | 'auth'
  | 'player'
  | 'economy'
  | 'moderation'
  | 'provider';
const PARTS: readonly Part[] = [
  'web',
  'api',
  'game',
  'chat',
  'replays',
  'auth',
  'player',
  'economy',
  'moderation',
  'provider',
];
const runs = (part: Part): boolean => SERVICES.has('all') || SERVICES.has(part);
const RUN_WEB = runs('web');
const RUN_API = runs('api');
const RUN_GAME = runs('game');
const RUN_CHAT = runs('chat');
const RUN_REPLAYS = runs('replays');
const RUN_AUTH = runs('auth');
const RUN_PLAYER = runs('player');
const RUN_ECONOMY = runs('economy');
const RUN_MODERATION = runs('moderation');
const RUN_PROVIDER = runs('provider');
if (PARTS.every((part) => !runs(part))) {
  throw new Error(
    `LINED_SERVICES=${[...SERVICES].join(',')} starts nothing: use ${PARTS.join(', ')} or all`,
  );
}

// The public origins of the other containers. The site serves the shell and
// tells the browser where the chat and match sockets are (server + client read
// the endpoint file below), so one image works for any set of subdomains.
const trimOrigin = (value: string | undefined): string => (value ?? '').trim().replace(/\/+$/, '');
const CHAT_ORIGIN = trimOrigin(process.env.LINED_CHAT_ORIGIN);
const GAME_ORIGIN = trimOrigin(process.env.LINED_GAME_ORIGIN);
const REPLAYS_ORIGIN = trimOrigin(process.env.LINED_REPLAYS_ORIGIN);
const AUTH_ORIGIN = trimOrigin(process.env.LINED_AUTH_ORIGIN);
const PLAYER_ORIGIN = trimOrigin(process.env.LINED_PLAYER_ORIGIN);
const ECONOMY_ORIGIN = trimOrigin(process.env.LINED_ECONOMY_ORIGIN);
const MODERATION_ORIGIN = trimOrigin(process.env.LINED_MODERATION_ORIGIN);

// Service routes live under server/services. The site image does not copy that
// folder, so these imports run only for the part a container serves.
const authRoutes = RUN_AUTH ? await import('./services/auth/auth-routes') : null;
const authFactorRoutes = RUN_AUTH ? await import('./services/auth/auth-factors') : null;
const mailRoutes = RUN_AUTH ? await import('./services/auth/mail-routes') : null;
const mailboxRoutes = RUN_AUTH ? await import('./services/auth/mailbox') : null;
const robotRoutes = RUN_AUTH ? await import('./services/auth/robot-routes') : null;
const playerRoutes = RUN_PLAYER
  ? await Promise.all([
      import('./services/player/stats'),
      import('./services/player/leaderboard'),
      import('./services/player/ranked'),
      import('./services/player/challenge'),
    ])
  : null;
const economyRoutes = RUN_ECONOMY ? await import('./services/economy/economy-routes') : null;
const tradeRoutes = RUN_ECONOMY ? await import('./services/economy/trades') : null;
const moderationRoutes = RUN_MODERATION
  ? await Promise.all([
      import('./services/moderation/feedback'),
      import('./services/moderation/telemetry'),
      import('./services/moderation/anticheat-reports'),
      import('./services/moderation/verdict-routes'),
    ])
  : null;
const chatRoutes = RUN_CHAT ? await import('./services/chat/chat') : null;
const replayRoutes = RUN_REPLAYS
  ? await Promise.all([
      import('./services/replays/replays'),
      import('./services/replays/match-replays'),
    ])
  : null;
const providerRoutes = RUN_PROVIDER ? await import('./services/provider/provider') : null;

// Process-level safety net: a single uncaught throw (a `ws` internal error, a
// timer callback, an unexpected exception) must NOT take the whole server — and
// every connected player — down. Log and keep serving; the alpha favors uptime.
process.on('uncaughtException', (err) => console.error('[fatal] uncaughtException', err));
process.on('unhandledRejection', (reason) => console.error('[fatal] unhandledRejection', reason));

const dev = process.env.NODE_ENV !== 'production';
const host = process.env.HOST || (dev ? 'localhost' : '0.0.0.0');
const port = parseInt(process.env.PORT || '8787', 10);

const distDir = path.join(process.cwd(), 'dist');
const indexHtml = path.join(distDir, 'index.html');
const hasBuild = fs.existsSync(indexHtml);

const app = express();
app.disable('x-powered-by');
// Forwarded identity is resolved by clientIp() for both HTTP and WebSockets.
// Keep Express's independent XFF trust disabled on Railway's variable edge chain.
app.set('trust proxy', false);

// Security headers on every response. The app is a single same-origin bundle —
// Vite-built JS/CSS under /assets, game assets (.glb/.ogg) and the /ws/lined
// socket are all same-origin — so a tight CSP costs nothing: scripts and
// connections (incl. the same-origin WebSocket) are 'self'; styles allow inline
// (React style props + the Play-of-the-Match <style> tag) and Google Fonts;
// images allow data:/blob: for three.js canvas textures. frame-ancestors 'none'
// + X-Frame-Options block clickjacking. HSTS is prod-only (TLS lives at the
// platform edge); sending it in local http dev would poison the browser.
// Multi-region (docs/MULTI-SERVER.md): a page on one node opens its match
// socket on a sibling node, which same-origin connect-src would block. Name
// those origins explicitly: LINED_NETWORK_ORIGINS=https://eu.example.com,https://na.example.com
// Unset = the same-origin socket only, exactly as before.
const NETWORK_ORIGINS = (process.env.LINED_NETWORK_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter((s) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s));
// The split containers answer on their own origins (LINED_CHAT_ORIGIN,
// LINED_GAME_ORIGIN, and the site's own LINED_WEB_ORIGINS): the page opens those
// sockets, so connect-src has to name them.
const CONNECT_ORIGINS = [
  ...new Set(
    [
      ...NETWORK_ORIGINS,
      ...pageOrigins,
      CHAT_ORIGIN,
      GAME_ORIGIN,
      REPLAYS_ORIGIN,
      AUTH_ORIGIN,
      PLAYER_ORIGIN,
      ECONOMY_ORIGIN,
      MODERATION_ORIGIN,
    ].filter(Boolean),
  ),
];
const networkSources = CONNECT_ORIGINS.flatMap((o) => {
  const secure = o.startsWith('https:');
  return [o, secure ? `wss://${o.slice('https://'.length)}` : `ws://${o.slice('http://'.length)}`];
}).join(' ');

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob:",
  "media-src 'self'",
  // Cloudflare Web Analytics: the edge injects its beacon script, which reports
  // to cloudflareinsights.com. Nothing else third-party runs.
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  // blob:/data: are needed by three.js: GLTFLoader decodes GLB-embedded textures
  // (e.g. the character model) by creating a blob: URL and fetch()-ing it, which
  // connect-src governs — without blob: those textures silently fail to load.
  `connect-src 'self' blob: data: https://cloudflareinsights.com${networkSources ? ' ' + networkSources : ''}`,
  "worker-src 'self' blob:",
  "form-action 'self'",
].join('; ');
app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'geolocation=(), camera=(), microphone=(), payment=(), usb=()',
  );
  if (!dev) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use(cookieParser());
// Pages of the split deployment reach this container from their own origin
// (LINED_WEB_ORIGINS): CORS headers and the JSON preflight go first.
app.use(allowCors);
if (PARTS.some((part) => part !== 'web' && runs(part))) app.use('/api', protectApi);
// The posture endpoint takes up to 1,000 devices, so it parses its own body.
const jsonBody = express.json({ limit: '16kb', inflate: false });
const providerPath = (pathname: string): boolean => pathname === '/' || pathname === '/posture';
app.use((req, res, next) => {
  if (RUN_PROVIDER && providerPath(req.path)) {
    next();
    return;
  }
  jsonBody(req, res, next);
});
if (RUN_WEB) {
  // Under-attack challenge endpoints + the browser-side solver (server/attack-mode.ts).
  app.use(attackRouter);
  // The switch can also work itself from page-request rate. Manual toggles always
  // win, and ATTACK_AUTO=0 disables the detector without disabling the mode.
  startAttackAutoDetector();
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, build: hasBuild });
});
// Live concurrency for the lobby/landing "N playing now" readout (set after the
// game WS is attached below).
let liveCounts: () => {
  online: number;
  inMatch: number;
  rooms: number;
  loopLagMs: number;
  loopLagMaxMs: number;
} = () => ({
  online: 0,
  inMatch: 0,
  rooms: 0,
  loopLagMs: 0,
  loopLagMaxMs: 0,
});
if (RUN_API) app.get('/api/live', (_req, res) => {
  // Public aggregate counts, polled by every open lobby — the one API read worth
  // a short shared cache at the edge.
  setCdnCache(res, CDN.live);
  res.json(liveCounts());
});

// Every JSON page of the site runs here. A split container that runs only the
// chat or only matches skips the rest.
if (RUN_API) {
  // Latest desktop installer for the landing page's download buttons.
  app.use('/api', releaseRouter);
  app.use('/api', subscriptionRouter);
  app.use('/api', friendsRouter);
  app.use('/api/admin', adminRouter);
}
// The player's own data: career stats, profile, season, shop, leaderboard, ranked
// and the weekly challenge. Reads and writes the store, no live socket state.
if (RUN_PLAYER && playerRoutes) {
  const [stats, leaderboard, ranked, challenge] = playerRoutes;
  app.use('/api', stats.statsRouter);
  app.use('/api', leaderboard.leaderboardRouter);
  app.use('/api', ranked.rankedRouter);
  app.use('/api', challenge.challengeRouter);
}
// Credits and items: inventory, cases, inbox, market, trades.
if (RUN_ECONOMY && economyRoutes) app.use('/api', economyRoutes.economyRouter);
// Trust and safety: the verdict queue, anti-cheat reports, telemetry, feedback.
if (RUN_MODERATION && moderationRoutes) {
  const [feedback, telemetry, reports, verdict] = moderationRoutes;
  app.use('/api', verdict.verdictRouter);
  app.use('/api', reports.guardReportRouter);
  app.use('/api', telemetry.telemetryRouter);
  app.use('/api', feedback.feedbackRouter);
}
// Sign in, register, 2FA, passkeys, email links and the robot check. They share
// one process because a login ticket and a robot ticket live in memory: the
// login that mints one and the step that consumes it must be the same container.
if (RUN_AUTH && authRoutes && authFactorRoutes && mailRoutes && mailboxRoutes && robotRoutes) {
  app.use('/api', authRoutes.authRouter);
  app.use('/api', authFactorRoutes.authFactorsRouter);
  app.use('/api', mailRoutes.mailRouter);
  // Player mailboxes: claim an address, read, send. Same container as auth
  // because every call either needs the session or the inbound mail secret.
  app.use('/api', mailboxRoutes.mailboxRouter);
  app.use('/api', robotRoutes.robotRouter);
}
// Cloudflare One service provider: the device posture endpoint Cloudflare polls.
// It answers at this container's root when the container serves nothing else,
// and at /posture when the site shares the process.
if (RUN_PROVIDER && providerRoutes) app.use(providerRoutes.createProviderRouter({ root: !RUN_WEB }));
// Community chat: its own container in the split deployment, local with `all`.
if (RUN_CHAT && chatRoutes) app.use('/api', chatRoutes.chatRouter);
// Replays are the big uploads and downloads, so they get their own container
// (and their own tunnel): the game socket never queues behind a 12 MB file.
if (RUN_REPLAYS && replayRoutes) {
  const [replays, matchReplays] = replayRoutes;
  app.use('/api', replays.replaysRouter);
  app.use('/api', matchReplays.matchReplaysRouter);
}

// Main server → game server: create a placed match (docs/MULTI-SERVER.md). Only
// a caller holding LINED_NODE_SECRET may use it. The answer names the room the
// browser must join; the match socket itself opens on this game server.
if (RUN_GAME) app.post('/api/node/room', (req, res) => {
  if (!nodeSecretMatches(req.headers['x-lined-node-secret'])) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const room = createRoomForNode({
    name: typeof body.name === 'string' ? body.name : undefined,
    mapId: typeof body.mapId === 'string' ? body.mapId : undefined,
    mode: typeof body.mode === 'string' ? body.mode : undefined,
    isPublic: body.isPublic !== false,
    capacity: typeof body.capacity === 'number' ? body.capacity : undefined,
  });
  if (!room) {
    res.status(503).json({ error: 'busy' });
    return;
  }
  res.json(room);
});

// Promote configured ADMIN_USERNAMES only after their accounts exist.
// Register your account first, then configure its name on Railway and redeploy.
// One container does it: the site, which owns the accounts.
if (RUN_WEB) {
  const admins = adminUsernamesFromEnv();
  const n = syncAdminsFromEnv(admins);
  if (admins.length) console.log(`[admin] ADMIN_USERNAMES=[${admins.join(', ')}] — ${n} synced`);
}

// Agent discovery: the RFC 9727 API catalog and the OpenAPI document it points
// at. JSON, so it answers before the page gate and the Markdown negotiation.
// Page responses also carry the discovery links in a Link header.
if (RUN_WEB) {
  app.use(discoveryLinkHeaders);
  app.use(apiCatalogRouter);
  // MCP, A2A, the skills index and the ARD manifest, plus the two JSON-RPC
  // endpoints those documents point at.
  app.use(agentEndpointsRouter);
  // OAuth 2.0 for agents: discovery metadata, registration, consent, token. The
  // consent step reads the site's own session cookie, so it lives here.
  app.use(createOAuthRouter({ accountId }));
}

// The site container owns every page route.
if (RUN_WEB) {
  // Markdown for agents: a page asked for with `Accept: text/markdown` answers as
  // Markdown, and every page response says `Vary: Accept`. Before any page route.
  app.use(markdownNegotiation);
  // Under-attack mode gates every page route registered after this point — the
  // content/support/profile pages and the SPA shell — before they render.
  app.use(attackGate);

  // Server-rendered content pages for search (server/seo-pages.ts) and public
  // player profiles (server/profile-pages.ts).
  mountSeoPages(app);
  mountProfilePages(app);
  // Support tickets: the form POST + the public ticket page (/support/ticket*).
  mountTicketPages(app);
}

// Where the other containers of the split deployment answer, as a file: the CSP
// forbids an inline script, so the shell loads this one same-origin asset.
const ENDPOINTS_PATH = '/lined-endpoints.js';
if (RUN_WEB) {
  app.get(ENDPOINTS_PATH, (_req, res) => {
    res.type('text/javascript');
    res.setHeader('Cache-Control', 'no-store');
    res.send(
      `self.__LINED_ENDPOINTS__=${JSON.stringify({
        ...(CHAT_ORIGIN ? { chat: CHAT_ORIGIN } : {}),
        ...(GAME_ORIGIN ? { game: GAME_ORIGIN } : {}),
        ...(REPLAYS_ORIGIN ? { replays: REPLAYS_ORIGIN } : {}),
        ...(AUTH_ORIGIN ? { auth: AUTH_ORIGIN } : {}),
        ...(PLAYER_ORIGIN ? { player: PLAYER_ORIGIN } : {}),
        ...(ECONOMY_ORIGIN ? { economy: ECONOMY_ORIGIN } : {}),
        ...(MODERATION_ORIGIN ? { moderation: MODERATION_ORIGIN } : {}),
      })};`,
    );
  });
}

if (hasBuild && RUN_WEB) {
  // Long-cache fingerprinted assets; never cache the HTML shell.
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          setCdnCache(res, CDN.shell);
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          // Vite fingerprints these (content-hashed filenames) → safe forever.
          setCdnCache(res, CDN.asset);
        } else {
          // Stable-named public files: models/*.glb, sounds/**/*.{ogg,mp3},
          // og-image.png, fonts. Previously sent with NO Cache-Control, so every
          // visit revalidated (304 round-trips) or cold-downloaded multi-MB files
          // through the Node origin — which shares its egress with the realtime
          // game socket. A player surge cold-loading these (soldier.glb is 2.1MB)
          // is what starved the WS traffic and spiked everyone's ping. Cache them:
          // a day fresh + a week serving stale while revalidating. Names don't
          // change, so NOT immutable — bust by renaming or a ?v= query if needed.
          setCdnCache(res, CDN.file);
        }
      },
    }),
  );
  // SPA fallback: every non-API GET serves index.html so client routes
  // (e.g. /play) deep-link and reload correctly.
  //
  // Per-route canonical: the shell hardcodes `canonical: https://lineddots.up.railway.app/`,
  // but a page that self-canonicalizes to a DIFFERENT url gets folded into it
  // by Google ("Alternate page with proper canonical tag") — which conflicts
  // with the sitemap listing /play as indexable. For the small allowlist of
  // indexable routes, rewrite the canonical + og:url to the route itself.
  // Variants are built once per process (the shell only changes on deploy).
  const CANONICAL_ROUTES = ['/play', '/download'];
  const shellHtml = fs
    .readFileSync(indexHtml, 'utf8')
    .replace('</head>', `    <script src="${ENDPOINTS_PATH}"></script>\n  </head>`);
  const shellByRoute = new Map<string, string>();
  for (const route of CANONICAL_ROUTES) {
    shellByRoute.set(
      route,
      shellHtml
        .replaceAll('href="https://lineddots.up.railway.app/"', `href="https://lineddots.up.railway.app${route}"`)
        .replaceAll('content="https://lineddots.up.railway.app/"', `content="https://lineddots.up.railway.app${route}"`),
    );
  }
  // Client routes (src/main.tsx). The dev labs and admin stay reachable but
  // out of the index; anything else is a real 404 rather than a soft-404 shell.
  const INDEXED_ROUTES = new Set(['/', '/play', '/download']);
  const NOINDEX_ROUTES = new Set([
    '/admin',
    '/editor',
    '/podiumlab',
    '/lockerlab',
    '/rewardslab',
    '/gunlab',
    '/fxlab',
    '/customgunlab',
    // Community chat: signed-in only and private, so it never goes in the index.
    '/chat',
    // Verdict review queue: a trust role behind an exam, never indexed.
    '/verdict',
    // Player mailbox: signed-in only and private, so it never goes in the index.
    '/mail',
  ]);
  // Shared replay links (/r/<id>) are per-link, unlisted pages: the client route
  // renders the rewatch, so the shell must answer for them too.
  const SHARE_ROUTE_RE = /^\/r\/[A-Za-z0-9_-]{8,32}$/;
  // app.get also answers HEAD (Express sends the headers without the body).
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    setCdnCache(res, CDN.shell);
    const route = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
    const isShare = SHARE_ROUTE_RE.test(route);
    if (!INDEXED_ROUTES.has(route) && !NOINDEX_ROUTES.has(route) && !isShare) {
      res.status(404).type('html').send(NOT_FOUND_HTML);
      return;
    }
    if (NOINDEX_ROUTES.has(route) || isShare) res.setHeader('X-Robots-Tag', 'noindex');
    res.type('html').send(shellByRoute.get(route) ?? shellHtml);
  });
} else if (!dev && RUN_WEB) {
  console.warn(
    '[server] No dist/ build found. Run `lined run build` before `lined run start`.',
  );
}

// Terminal error handler — a malformed/oversized JSON body (express.json throws)
// returns a clean 4xx instead of Express's default 500 + stack-trace leak.
app.use((err: Error & { type?: string; status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'payload_too_large' });
    return;
  }
  if (err?.status === 415) {
    res.status(415).json({ error: 'unsupported_encoding' });
    return;
  }
  if (err?.type === 'entity.parse.failed' || err?.status === 400) {
    res.status(400).json({ error: 'bad_request' });
    return;
  }
  console.error('[http] unhandled route error', err);
  res.status(500).json({ error: 'server_error' });
});

const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, app);
server.maxHeadersCount = 64;
server.on('error', (err) => console.error('[server] error', err));

// Game socket runs on the same HTTP server so it shares the port (and any TLS
// terminator / tunnel in front of it). `maxPayload` caps a single inbound frame
// (legit game messages are a few hundred bytes) so a modified client can't OOM
// the process with one giant frame; perMessageDeflate off avoids decompression
// amplification.
// A null socket server means the part runs on another container
// (LINED_SERVICES): an upgrade for it is refused here, not proxied.
let linedWss: WebSocketServer | null = null;
if (RUN_GAME) {
  linedWss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    perMessageDeflate: false,
  });
  const linedApi = attachLinedWs(linedWss);
  liveCounts = linedApi.liveCounts;
  // Friends read live lobby presence out of the game server's socket table.
  setFriendPresenceSource(linedApi.accountPresence);
  // Let the token-gated metrics API report live concurrency too (one-call /report).
  setLiveCountsSource(liveCounts);
  // A game server (docs/MULTI-SERVER.md) reports its load so the main server can
  // place matches here. No-op on any other role.
  startNodeHeartbeat(() => {
    const counts = linedApi.liveCounts();
    return { players: counts.inMatch, rooms: counts.rooms };
  });
  linedWss.on('error', (err) => console.error('[ws] server error', err));
}

// Community chat's live socket (server/chat.ts). Its own server + caps: a chat
// tab is not a game client and must not eat the game's connection budget.
let chatWss: WebSocketServer | null = null;
if (RUN_CHAT && chatRoutes) {
  chatWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024,
    perMessageDeflate: false,
  });
  chatRoutes.attachChatWs(chatWss);
  chatWss.on('error', (err) => console.error('[chat ws] server error', err));
}

// Connection caps so a flood can't exhaust slots/memory on a public alpha.
// Env-overridable so load/stress tests can raise them from a single host (and so
// ops can retune without a code change); the defaults are the production values.
const MAX_WS_TOTAL = parseInt(process.env.MAX_WS_TOTAL || '600', 10);
const MAX_WS_PER_IP = parseInt(process.env.MAX_WS_PER_IP || '12', 10);
let wsTotal = 0;
const wsPerIp = new Map<string, number>();
const MAX_CHAT_WS_TOTAL = parseInt(process.env.MAX_CHAT_WS_TOTAL || '400', 10);
const MAX_CHAT_WS_PER_IP = parseInt(process.env.MAX_CHAT_WS_PER_IP || '4', 10);
let chatWsTotal = 0;
const chatWsPerIp = new Map<string, number>();
server.on('upgrade', (req, socket, head) => {
  const { url } = req;
  const pathname = url ? url.split('?')[0] : '';
  // The socket of a part that runs on another container (LINED_SERVICES), or an
  // unknown path: refuse it here.
  const target =
    pathname === CHAT_WS_PATH ? chatWss : pathname === LINED_WS_PATH ? linedWss : null;
  if (!target) {
    socket.destroy();
    return;
  }
  if (!allowedOrigin(req.headers.origin, req, true)) {
    socket.destroy();
    return;
  }
  const ip = clientIp(req);
  if (pathname === CHAT_WS_PATH) {
    if (chatWsTotal >= MAX_CHAT_WS_TOTAL || (chatWsPerIp.get(ip) ?? 0) >= MAX_CHAT_WS_PER_IP) {
      socket.destroy();
      return;
    }
    target.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      chatWsTotal++;
      chatWsPerIp.set(ip, (chatWsPerIp.get(ip) ?? 0) + 1);
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
      ws.on('pong', () => {
        (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
      });
      ws.on('error', (err) => console.error('[chat ws] socket error', err));
      ws.on('close', () => {
        chatWsTotal = Math.max(0, chatWsTotal - 1);
        const n = (chatWsPerIp.get(ip) ?? 1) - 1;
        if (n <= 0) chatWsPerIp.delete(ip);
        else chatWsPerIp.set(ip, n);
      });
      target.emit('connection', ws, req);
    });
    return;
  }
  if (wsTotal >= MAX_WS_TOTAL || (wsPerIp.get(ip) ?? 0) >= MAX_WS_PER_IP) {
    socket.destroy(); // over capacity — drop before allocating a game slot
    return;
  }
  // Disable Nagle's algorithm on the game socket. Our hot path is many small
  // frames (64Hz position upload + 64Hz snapshots, ~100 bytes each); with Nagle
  // on, the kernel can hold a small write waiting to coalesce it with the next
  // one (interacting badly with delayed-ACK), adding up to ~40ms of latency and
  // jitter to every update. A realtime game wants frames out immediately. (The
  // upgrade event types the stream as a bare Duplex; the runtime object is a
  // net/TLS Socket that has setNoDelay — guard so it's a no-op if it ever isn't.)
  (socket as { setNoDelay?: (on: boolean) => void }).setNoDelay?.(true);
  target.handleUpgrade(req, socket, head, (ws: WebSocket) => {
    wsTotal++;
    wsPerIp.set(ip, (wsPerIp.get(ip) ?? 0) + 1);
    (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    ws.on('pong', () => {
      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
    });
    ws.on('error', (err) => console.error('[ws] socket error', err));
    ws.on('close', () => {
      wsTotal = Math.max(0, wsTotal - 1);
      const n = (wsPerIp.get(ip) ?? 1) - 1;
      if (n <= 0) wsPerIp.delete(ip);
      else wsPerIp.set(ip, n);
    });
    target.emit('connection', ws, req);
  });
});

// Heartbeat: terminate sockets that stop answering pings (half-open TCP, yanked
// network) so dead peers don't hold game slots until the app-level stale sweep.
const wsHeartbeat = setInterval(() => {
  for (const wss of [linedWss, chatWss]) {
    if (!wss) continue;
    for (const ws of wss.clients) {
      const w = ws as WebSocket & { isAlive?: boolean };
      if (w.isAlive === false) {
        w.terminate();
        continue;
      }
      w.isAlive = false;
      try {
        w.ping();
      } catch {
        /* socket already closing */
      }
    }
  }
}, 15_000);
wsHeartbeat.unref();
if (RUN_ECONOMY && tradeRoutes) tradeRoutes.startTradeSweep(); // expire stale trade offers (48 h)
if (RUN_MODERATION && moderationRoutes) moderationRoutes[3].startVerdictSweeper(); // close due review cases and grade the votes

server.listen(port, host, () => {
  const parts = PARTS.filter((part) => runs(part));
  console.log(`> Lined server ready on http://${host}:${port} (${parts.join(' + ')})`);
  console.log(`>   game socket:  ws://${host}:${port}${LINED_WS_PATH}`);
  console.log(`>   stats api:    http://${host}:${port}/api/stats`);
  console.log(
    `>   metrics api:  http://${host}:${port}/api/admin/metrics/report ` +
      `(token auth ${adminApiTokenEnabled ? 'ENABLED' : 'disabled — set ADMIN_API_TOKEN'})`,
  );
  if (!hasBuild && dev) {
    console.log('>   dev mode: run `lined run dev:web` for the client.');
  }
});
