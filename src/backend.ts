// Portal builds host the client separately from the authoritative game server.
// The regular website keeps using relative, same-origin URLs.
//
// The split deployment (docker-compose.yml) goes further: each part of the
// system answers on its own subdomain behind its own Cloudflare tunnel. The site
// container serves /lined-endpoints.js, which this module reads at startup, so
// one build runs against any set of subdomains. With nothing set every URL stays
// same-origin, exactly as before.
type Endpoints = {
  api?: string;
  game?: string;
  chat?: string;
  replays?: string;
  auth?: string;
  player?: string;
  economy?: string;
  moderation?: string;
};

const runtimeEndpoints: Endpoints =
  (globalThis as { __LINED_ENDPOINTS__?: Endpoints }).__LINED_ENDPOINTS__ ?? {};

const origin = (value: string | undefined): string => (value ?? '').trim().replace(/\/+$/, '');

const configuredBackend = import.meta.env.VITE_BACKEND_URL as string | undefined;
export const backendOrigin =
  origin(runtimeEndpoints.api) || (configuredBackend ? new URL(configuredBackend).origin : '');

// Where the community chat answers. Empty = this origin.
export const chatOrigin = origin(runtimeEndpoints.chat) || backendOrigin;

// Where replays are stored and served. They are the biggest files the site
// moves, so they can have their own origin (and their own tunnel).
export const replaysOrigin = origin(runtimeEndpoints.replays) || backendOrigin;

// Where signing in, registering, 2FA, passkeys and the email links answer.
export const authOrigin = origin(runtimeEndpoints.auth) || backendOrigin;

// The player's own data: stats, profile, season, shop, leaderboard, ranked.
export const playerOrigin = origin(runtimeEndpoints.player) || backendOrigin;

// Credits and items: inventory, cases, inbox, market, trades.
export const economyOrigin = origin(runtimeEndpoints.economy) || backendOrigin;

// Trust and safety: verdict queue, anti-cheat reports, telemetry, feedback.
export const moderationOrigin = origin(runtimeEndpoints.moderation) || backendOrigin;

// Which origin answers which path. One table, so a call site only names the path
// and the split deployment is a configuration change, not a code change.
const ROUTES: { root: string; origin: string }[] = [
  { root: '/api/auth', origin: authOrigin },
  { root: '/api/mail', origin: authOrigin },
  { root: '/api/chat', origin: chatOrigin },
  { root: '/api/replays', origin: replaysOrigin },
  { root: '/api/match-replays', origin: replaysOrigin },
  { root: '/api/stats', origin: playerOrigin },
  { root: '/api/profile', origin: playerOrigin },
  { root: '/api/season', origin: playerOrigin },
  { root: '/api/equip', origin: playerOrigin },
  { root: '/api/shop', origin: playerOrigin },
  { root: '/api/challenges', origin: playerOrigin },
  { root: '/api/challenge', origin: playerOrigin },
  { root: '/api/leaderboard', origin: playerOrigin },
  { root: '/api/ranked', origin: playerOrigin },
  { root: '/api/inventory', origin: economyOrigin },
  { root: '/api/cases', origin: economyOrigin },
  { root: '/api/inbox', origin: economyOrigin },
  { root: '/api/codes', origin: economyOrigin },
  { root: '/api/market', origin: economyOrigin },
  { root: '/api/trades', origin: economyOrigin },
  { root: '/api/players', origin: economyOrigin },
  { root: '/api/verdict', origin: moderationOrigin },
  { root: '/api/anticheat', origin: moderationOrigin },
  { root: '/api/telemetry', origin: moderationOrigin },
  { root: '/api/feedback', origin: moderationOrigin },
];

function originFor(path: string): string {
  for (const route of ROUTES) {
    if (path === route.root || path.startsWith(`${route.root}/`)) return route.origin;
  }
  return backendOrigin;
}

function apiRequest(path: string, options: RequestInit | undefined, base: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...options,
    credentials: base ? 'include' : options?.credentials ?? 'same-origin',
  });
}

export function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (!path.startsWith('/api/')) throw new Error('Expected an API path');
  return apiRequest(path, options, originFor(path));
}

// The account endpoints: /api/auth/*, which is sign in, register, logout,
// password, 2FA, passkeys, email links and the robot check.
export function authApiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (path !== '/api/auth' && !path.startsWith('/api/auth/')) {
    throw new Error('Expected an auth API path');
  }
  return apiFetch(path, options);
}

// The chat's HTTP endpoints (history, posting, servers): /api/chat/*.
export function chatApiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (!path.startsWith('/api/chat/')) throw new Error('Expected a chat API path');
  return apiFetch(path, options);
}

// The replay endpoints: /api/replays and /api/match-replays, both the uploads
// and the downloads.
export function replayApiFetch(path: string, options?: RequestInit): Promise<Response> {
  const isReplay =
    path === '/api/replays' ||
    path.startsWith('/api/replays/') ||
    path === '/api/match-replays' ||
    path.startsWith('/api/match-replays/');
  if (!isReplay) throw new Error('Expected a replay API path');
  return apiFetch(path, options);
}

// The game socket at a given public origin. A room listed by another node
// carries that node's origin, and a match must join the node that hosts it.
export function gameServerUrlAt(origin: string): string {
  const url = new URL('/ws/lined', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

export function gameServerUrl(): string {
  return gameServerUrlAt(backendOrigin || window.location.origin);
}

// The community chat's live socket (server/chat.ts): messages, typing and who is
// online. It follows the chat origin, which may be its own container.
export function chatServerUrl(): string {
  const url = new URL('/ws/chat', chatOrigin || window.location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
