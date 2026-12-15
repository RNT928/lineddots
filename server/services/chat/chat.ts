// Community chat — Discord's shape, at this project's weight.
//
// A server holds channels, a channel holds messages, and every signed-in account
// is a member of every server: the alpha has one community, so there is no join
// flow, no role hierarchy and no membership table to keep consistent. Creating a
// server or a channel is rate-limited and owner-gated; the defaults are seeded on
// first boot so /chat is never an empty shell.
//
// History and bootstrap are ordinary HTTP (so a dropped socket never loses a
// message and every error is a status code); the WebSocket at /ws/chat is only
// the live delivery path — new messages, typing and who is online. Posts go over
// HTTP and are fanned out to the sockets watching that channel.

import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { WebSocket, WebSocketServer } from 'ws';
import { sqlite } from '../../sqlite';
import { accountId, accountIdFromCookieHeader } from '../../auth';
import { findUserById, isAdminId, logEvent } from '../../db';
import { clientIp, RateLimiter } from '../../security';
import { containsProfanity } from '../../profanity';
import { decryptDbText, encryptDbText, encryptLegacyColumns } from '../../db-crypto';

const MAX_BODY = 2000;
const PAGE = 50;
const KEEP_PER_CHANNEL = 5000;

sqlite.exec(`
CREATE TABLE IF NOT EXISTS lined_chat_servers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner_id   TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lined_chat_channels (
  id         TEXT PRIMARY KEY,
  server_id  TEXT NOT NULL,
  name       TEXT NOT NULL,
  topic      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_channels_server ON lined_chat_channels(server_id, created_at);
CREATE TABLE IF NOT EXISTS lined_chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  user_name  TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_channel ON lined_chat_messages(channel_id, id);
`);
encryptLegacyColumns('lined_chat_messages', 'id', ['body']);

export type ChatChannel = { id: string; name: string; topic: string };
export type ChatServer = {
  id: string;
  name: string;
  ownerId: string;
  channels: ChatChannel[];
  mine?: boolean; // the viewer owns this server (or is staff) — can add channels
};
export type ChatMessage = {
  id: number;
  channelId: string;
  userId: string;
  name: string;
  body: string;
  at: number;
};

type ServerRow = { id: string; name: string; owner_id: string };
type ChannelRow = { id: string; server_id: string; name: string; topic: string };
type MessageRow = {
  id: number;
  channel_id: string;
  user_id: string;
  user_name: string;
  body: string;
  created_at: number;
};

const listServersStmt = sqlite.prepare(
  `SELECT id, name, owner_id FROM lined_chat_servers ORDER BY created_at ASC, id ASC`,
);
const listChannelsStmt = sqlite.prepare(
  `SELECT id, server_id, name, topic FROM lined_chat_channels ORDER BY created_at ASC, id ASC`,
);
const channelStmt = sqlite.prepare(
  `SELECT id, server_id, name, topic FROM lined_chat_channels WHERE id = ?`,
);
const serverStmt = sqlite.prepare(`SELECT id, name, owner_id FROM lined_chat_servers WHERE id = ?`);
const insertServerStmt = sqlite.prepare(
  `INSERT INTO lined_chat_servers (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)`,
);
const insertChannelStmt = sqlite.prepare(
  `INSERT INTO lined_chat_channels (id, server_id, name, topic, created_at) VALUES (?, ?, ?, ?, ?)`,
);
const insertMessageStmt = sqlite.prepare(
  `INSERT INTO lined_chat_messages (channel_id, user_id, user_name, body, created_at)
   VALUES (?, ?, ?, ?, ?)`,
);
const pageStmt = sqlite.prepare(
  `SELECT id, channel_id, user_id, user_name, body, created_at
     FROM lined_chat_messages WHERE channel_id = ? AND id < ? ORDER BY id DESC LIMIT ?`,
);
const trimStmt = sqlite.prepare(
  `DELETE FROM lined_chat_messages WHERE channel_id = ?
     AND id <= (SELECT MAX(id) - ? FROM lined_chat_messages WHERE channel_id = ?)`,
);

// ── Seed ────────────────────────────────────────────────────────────────────
// One community server with a handful of channels, created once. A fresh DB is
// immediately usable; existing installs keep whatever they have.
(function seed() {
  const existing = listServersStmt.all() as ServerRow[];
  if (existing.some((s) => s.id === 'lined')) return;
  if (existing.length > 0) return;
  const now = Date.now();
  sqlite.transaction(() => {
    insertServerStmt.run('lined', 'Lined', '', now);
    const channels: Array<[string, string]> = [
      ['general', 'Everything and anything about Lined.'],
      ['looking-for-group', 'Find a squad, post an invite code, queue up.'],
      ['clips', 'Your best shots, plays and grenade crimes.'],
      ['off-topic', 'Not about the game. Keep it civil.'],
    ];
    channels.forEach(([name, topic], i) => {
      insertChannelStmt.run(channelId(name), 'lined', name, topic, now + i);
    });
  })();
})();

function channelId(slug: string): string {
  return `ch_${slug}`;
}

function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

// ── Parsing ─────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex -- intentionally stripping control chars
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function cleanMessageBody(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_RE, '')
    .trim()
    .slice(0, MAX_BODY);
}

function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').replace(CONTROL_RE, '').trim().slice(0, 32);
}

// Channel names are Discord-style slugs: lowercase, dashes, no spaces.
function channelSlug(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 _-]+/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
}

function titleUsable(name: string): boolean {
  return name.length >= 2 && name.length <= 32 && !containsProfanity(name);
}

// ── Reads ───────────────────────────────────────────────────────────────────

export function listServers(): ChatServer[] {
  const servers = listServersStmt.all() as ServerRow[];
  const channels = listChannelsStmt.all() as ChannelRow[];
  const byServer = new Map<string, ChatChannel[]>();
  for (const c of channels) {
    const list = byServer.get(c.server_id) ?? [];
    list.push({ id: c.id, name: c.name, topic: c.topic });
    byServer.set(c.server_id, list);
  }
  return servers.map((s) => ({
    id: s.id,
    name: s.name,
    ownerId: s.owner_id,
    channels: byServer.get(s.id) ?? [],
  }));
}

function toMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    channelId: r.channel_id,
    userId: r.user_id,
    name: r.user_name,
    body: decryptDbText(r.body),
    at: r.created_at,
  };
}

export function channelMessages(channelIdIn: string, before = 0): ChatMessage[] {
  const rows = pageStmt.all(channelIdIn, before > 0 ? before : Number.MAX_SAFE_INTEGER, PAGE) as MessageRow[];
  return rows.reverse().map(toMessage);
}

export function postMessage(
  channelIdIn: string,
  user: { id: string; name: string },
  body: string,
  now = Date.now(),
): ChatMessage | null {
  const channel = channelStmt.get(channelIdIn) as ChannelRow | undefined;
  if (!channel) return null;
  const clean = cleanMessageBody(body);
  if (!clean) return null;
  const info = insertMessageStmt.run(channelIdIn, user.id, user.name, encryptDbText(clean), now);
  const id = Number(info.lastInsertRowid);
  if (id % 50 === 0) trimStmt.run(channelIdIn, KEEP_PER_CHANNEL, channelIdIn);
  return { id, channelId: channelIdIn, userId: user.id, name: user.name, body: clean, at: now };
}

export function createServer(owner: { id: string; name: string }, rawName: unknown): ChatServer | null {
  const name = cleanTitle(rawName);
  if (!titleUsable(name)) return null;
  const id = newId('sv');
  const now = Date.now();
  sqlite.transaction(() => {
    insertServerStmt.run(id, name, owner.id, now);
    insertChannelStmt.run(newId('ch'), id, 'general', `Welcome to ${name}.`, now);
  })();
  logEvent({ event: 'chat.server_create', actorId: owner.id, actorName: owner.name, detail: { id, name } });
  return { id, name, ownerId: owner.id, channels: listServers().find((s) => s.id === id)?.channels ?? [] };
}

export function createChannel(
  user: { id: string; name: string },
  serverIdIn: string,
  rawName: unknown,
  rawTopic: unknown,
): { channel?: ChatChannel; error?: 'unknown_server' | 'forbidden' | 'bad_name' | 'taken' } {
  const server = serverStmt.get(serverIdIn) as ServerRow | undefined;
  if (!server) return { error: 'unknown_server' };
  if (server.owner_id !== user.id && !isAdminId(user.id)) return { error: 'forbidden' };
  const name = channelSlug(rawName);
  if (!name) return { error: 'bad_name' };
  const existing = listChannelsStmt.all() as ChannelRow[];
  if (existing.some((c) => c.server_id === serverIdIn && c.name === name)) return { error: 'taken' };
  const topic = cleanTitle(rawTopic);
  const id = newId('ch');
  insertChannelStmt.run(id, serverIdIn, name, topic, Date.now());
  logEvent({
    event: 'chat.channel_create',
    actorId: user.id,
    actorName: user.name,
    detail: { server: serverIdIn, channel: name },
  });
  return { channel: { id, name, topic } };
}

// ── Routes ──────────────────────────────────────────────────────────────────

export const chatRouter = Router();

const serverCreates = new RateLimiter(3, 60 * 60_000);
const channelCreates = new RateLimiter(6, 10 * 60_000);
const messagePosts = new RateLimiter(8, 10_000);

chatRouter.get('/chat/bootstrap', (req, res) => {
  const id = accountId(req);
  const user = id ? findUserById(id) : undefined;
  res.json({
    servers: listServers().map((s) => ({
      ...s,
      mine: !!user && (user.isAdmin || s.ownerId === user.id),
    })),
    me: user
      ? { username: user.username, isAdmin: user.isAdmin, isVerified: user.isVerified }
      : null,
  });
});

chatRouter.get('/chat/channels/:id/messages', (req, res) => {
  const id = req.params.id;
  if (!channelStmt.get(id)) {
    res.status(404).json({ error: 'unknown_channel' });
    return;
  }
  const before = Number(req.query.before);
  res.json({ messages: channelMessages(id, Number.isFinite(before) ? before : 0) });
});

chatRouter.post('/chat/channels/:id/messages', (req, res) => {
  const userId = accountId(req);
  const user = userId ? findUserById(userId) : undefined;
  if (!user) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  const key = `${user.id}:${clientIp(req)}`;
  if (!messagePosts.allow(key)) {
    res.setHeader('Retry-After', '10');
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = cleanMessageBody((req.body as { body?: unknown } | undefined)?.body);
  if (!body) {
    res.status(400).json({ error: 'empty' });
    return;
  }
  const message = postMessage(req.params.id, { id: user.id, name: user.username }, body);
  if (!message) {
    res.status(404).json({ error: 'unknown_channel' });
    return;
  }
  broadcast(message.channelId, { t: 'msg', message });
  res.json({ message });
});

chatRouter.post('/chat/servers', (req, res) => {
  const id = accountId(req);
  const user = id ? findUserById(id) : undefined;
  if (!user) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  if (!serverCreates.allow(`${user.id}:${clientIp(req)}`)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const server = createServer({ id: user.id, name: user.username }, (req.body as { name?: unknown })?.name);
  if (!server) {
    res.status(400).json({ error: 'bad_name' });
    return;
  }
  res.json({ server });
});

chatRouter.post('/chat/servers/:id/channels', (req, res) => {
  const id = accountId(req);
  const user = id ? findUserById(id) : undefined;
  if (!user) {
    res.status(401).json({ error: 'sign_in' });
    return;
  }
  if (!channelCreates.allow(`${user.id}:${clientIp(req)}`)) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  const body = (req.body ?? {}) as { name?: unknown; topic?: unknown };
  const out = createChannel({ id: user.id, name: user.username }, req.params.id, body.name, body.topic);
  if (out.error) {
    const status = out.error === 'unknown_server' ? 404 : out.error === 'forbidden' ? 403 : 400;
    res.status(status).json({ error: out.error });
    return;
  }
  res.json({ channel: out.channel });
});

// ── Live socket ─────────────────────────────────────────────────────────────
// One socket per tab, subscribed to one channel at a time (what the page shows).
// `ready` carries the name, `presence` the signed-in people connected right now,
// `msg` a posted message, `typing` a keystroke hint — nothing else is sent.

type ChatSocket = WebSocket & {
  userId?: string;
  name?: string;
  verified?: boolean;
  channel?: string;
  lastTypingAt?: number;
};

const sockets = new Set<ChatSocket>();
const typingHits = new RateLimiter(30, 60_000);

function send(ws: ChatSocket, payload: unknown): void {
  if (ws.readyState !== 1) return; // OPEN
  if (ws.bufferedAmount > 64 * 1024) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    /* closing */
  }
}

function broadcast(channelIdIn: string, payload: unknown): void {
  const data = JSON.stringify(payload);
  for (const ws of sockets) {
    if (ws.channel !== channelIdIn || ws.readyState !== 1) continue;
    if (ws.bufferedAmount > 64 * 1024) continue;
    try {
      ws.send(data);
    } catch {
      /* closing */
    }
  }
}

function broadcastPresence(): void {
  const seen = new Map<string, { name: string; verified: boolean }>();
  for (const ws of sockets) {
    if (!ws.userId || !ws.name) continue;
    seen.set(ws.userId, { name: ws.name, verified: !!ws.verified });
  }
  const online = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  const data = JSON.stringify({ t: 'presence', online });
  for (const ws of sockets) {
    if (ws.readyState !== 1 || ws.bufferedAmount > 64 * 1024) continue;
    try {
      ws.send(data);
    } catch {
      /* closing */
    }
  }
}

export function attachChatWs(wss: WebSocketServer): void {
  wss.on('connection', (raw: WebSocket, req) => {
    const ws = raw as ChatSocket;
    const userId = accountIdFromCookieHeader(req.headers.cookie);
    const user = userId ? findUserById(userId) : undefined;
    if (!user || user.isBanned) {
      ws.close(4001, 'sign in');
      return;
    }
    ws.userId = user.id;
    ws.name = user.username;
    ws.verified = user.isVerified;
    sockets.add(ws);
    send(ws, { t: 'ready', name: user.username });

    ws.on('message', (raw_) => {
      let data: { t?: unknown; channel?: unknown } | null = null;
      try {
        data = JSON.parse(String(raw_).slice(0, 1024)) as { t?: unknown; channel?: unknown };
      } catch {
        return;
      }
      const channel = typeof data?.channel === 'string' ? data.channel.slice(0, 64) : '';
      if (data?.t === 'sub') {
        ws.channel = channel && channelStmt.get(channel) ? channel : undefined;
        return;
      }
      if (data?.t === 'typing' && channel && channelStmt.get(channel)) {
        const now = Date.now();
        if ((ws.lastTypingAt ?? 0) > now - 2000) return;
        if (!typingHits.allow(ws.userId ?? '', now)) return;
        ws.lastTypingAt = now;
        broadcast(channel, { t: 'typing', channelId: channel, name: ws.name });
      }
    });

    ws.on('close', () => {
      sockets.delete(ws);
      broadcastPresence();
    });
    ws.on('error', () => {
      /* close follows */
    });

    broadcastPresence();
  });
}
