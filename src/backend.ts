// Portal builds host the client separately from the authoritative game server.
// The regular website keeps using relative, same-origin URLs.
const configuredBackend = import.meta.env.VITE_BACKEND_URL as string | undefined;
export const backendOrigin = configuredBackend ? new URL(configuredBackend).origin : '';

// Every part of the app answers on the same origin.
export const chatOrigin = backendOrigin;
export const replaysOrigin = backendOrigin;
export const authOrigin = backendOrigin;
export const playerOrigin = backendOrigin;
export const economyOrigin = backendOrigin;
export const moderationOrigin = backendOrigin;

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
// online.
export function chatServerUrl(): string {
  const url = new URL('/ws/chat', chatOrigin || window.location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
