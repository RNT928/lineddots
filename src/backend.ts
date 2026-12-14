// Portal builds host the client separately from the authoritative game server.
// The regular website keeps using relative, same-origin URLs.
//
// The split deployment (docker-compose.yml) goes further: the site, the chat and
// the matches can each answer on their own subdomain behind their own Cloudflare
// tunnel. The site container serves /lined-endpoints.js, which this module reads
// at startup, so one build runs against any set of subdomains. With nothing set
// every URL stays same-origin, exactly as before.
type Endpoints = {
  api?: string;
  game?: string;
  chat?: string;
  replays?: string;
  auth?: string;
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

// Where signing in, registering, 2FA, passkeys and the email links answer. They
// can have their own origin (and their own tunnel); the session cookie still
// belongs to COOKIE_DOMAIN, so the site stays signed in.
export const authOrigin = origin(runtimeEndpoints.auth) || backendOrigin;

function apiRequest(path: string, options: RequestInit | undefined, base: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...options,
    credentials: base ? 'include' : options?.credentials ?? 'same-origin',
  });
}

export function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (!path.startsWith('/api/')) throw new Error('Expected an API path');
  return apiRequest(path, options, backendOrigin);
}

// The chat's HTTP endpoints (history, posting, servers): /api/chat/*. They live
// with the chat container, which may be a different origin from the API.
export function chatApiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (!path.startsWith('/api/chat/')) throw new Error('Expected a chat API path');
  return apiRequest(path, options, chatOrigin);
}

// The account endpoints: /api/auth/*, which is sign in, register, logout,
// password, 2FA, passkeys, email links and the robot check.
export function authApiFetch(path: string, options?: RequestInit): Promise<Response> {
  if (path !== '/api/auth' && !path.startsWith('/api/auth/')) {
    throw new Error('Expected an auth API path');
  }
  return apiRequest(path, options, authOrigin);
}

// The replay endpoints: /api/replays and /api/match-replays, both the uploads
// and the downloads. They follow the replays origin, which may be its own
// container.
export function replayApiFetch(path: string, options?: RequestInit): Promise<Response> {
  const isReplay =
    path === '/api/replays' ||
    path.startsWith('/api/replays/') ||
    path === '/api/match-replays' ||
    path.startsWith('/api/match-replays/');
  if (!isReplay) throw new Error('Expected a replay API path');
  return apiRequest(path, options, replaysOrigin);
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
