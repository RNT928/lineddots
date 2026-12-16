import { clientIp } from './security';
// Admin / moderation + metrics API. Mounted at /api/admin. Two ways to authorize:
//   1) a logged-in session whose account has is_admin = 1 (designate admins via
//      the ADMIN_USERNAMES env var — see server/auth.ts). The browser dashboard /
//      mod-tool path; can do everything.
//   2) a bearer token equal to the ADMIN_API_TOKEN env var (Authorization: Bearer
//      <token>, or an X-Admin-Token header). The headless/script/agent path for
//      pulling metrics + traffic. READ-ONLY: state-changing routes (verify/grant)
//      reject token auth and require a real session, so a leaked read token can
//      never mutate accounts. If ADMIN_API_TOKEN is unset, token auth is disabled
//      entirely (session-only). All mutations are audit-logged.

import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { accountId } from './auth';
import {
  FEEDBACK_STATUSES,
  feedbackCounts,
  feedbackTypeCounts,
  findAccountByName,
  findUserById,
  getAuditLog,
  getMetricsOverview,
  getMetricsTimeseries,
  getPlayersTable,
  getRecentMatches,
  getRetention,
  getWeeklyChallengeStats,
  listAllNodes,
  forgetNode,
  setAllNodesDraining,
  setNodeCapacity,
  listBannedAccounts,
  listFeedback,
  adminCount,
  logEvent,
  NODE_TTL_MS,
  setNodeDraining,
  setAdmin,
  setBanned,
  setFeedbackStatus,
  setVerified,
  type AccountInfo,
  type FeedbackStatus,
} from './db';
import { adminGrant, adminInventory, adminMint, adminRevoke, itemHistory } from './economy';
import { adminCodeRedemptions, adminCreateCode, adminListCodes, adminSendGift, adminSetCodeActive, prepareBundle, sendSystemMessage } from './rewards';
import { listTickets, replyTicket, setTicketStatus, ticketCounts, TICKET_STATUSES, type TicketStatus } from './tickets';
import { WEEKLY_CHALLENGE_FRAG_LIMIT, WEEKLY_CHALLENGE_MAP } from '../src/game/constants';
import {
  getConcurrency,
  getEconomyMetrics,
  getEngagementMetrics,
  getFunnel,
  getMatchById,
  getWeeklyCohorts,
  playerCard,
  recentMatchesByTime,
  searchPlayers,
  startConcurrencySampler,
} from './admin-metrics';
import { adminEndMatch, adminKickFromMatch, adminUpdateMatch, kickAccount, liveAdminMatches } from './lined-game';
import { anticheatSnapshot } from './anticheat';
import { enforcementDefault, enforcementSnapshot, setEnforcementEnabled } from './anticheat-enforce';
import { analysePlayer } from './player-analysis';
import { attackModeState, setAttackMode } from './attack-mode';
import { cdnPolicySummary } from './cdn';

export const adminRouter = Router();

type AdminVia = 'session' | 'token';
type AdminRequest = Request & { admin: AccountInfo; adminVia: AdminVia };

// Live concurrency source. The WS layer owns the real counts; index.ts injects
// them via setLiveCountsSource after attaching the socket. Default zeros so the
// report is well-formed even before the socket attaches.
type LiveCounts = {
  online: number;
  inMatch: number;
  rooms: number;
  loopLagMs: number;
  loopLagMaxMs: number;
};
let liveSource: () => LiveCounts = () => ({
  online: 0,
  inMatch: 0,
  rooms: 0,
  loopLagMs: 0,
  loopLagMaxMs: 0,
});
export function setLiveCountsSource(fn: () => LiveCounts): void {
  liveSource = fn;
  startConcurrencySampler(fn); // once-a-minute ring for the concurrency chart
}

const API_TOKEN = process.env.ADMIN_API_TOKEN || '';
export const adminApiTokenEnabled = API_TOKEN.length > 0;

// Constant-time check of the request's bearer/header token against ADMIN_API_TOKEN.
// Disabled (always false) when no token is configured.
function tokenOk(req: Request): boolean {
  if (!API_TOKEN) return false;
  const auth = req.get('authorization') ?? '';
  const bearer = auth.slice(0, 7).toLowerCase() === 'bearer ';
  const provided = (bearer ? auth.slice(7) : req.get('x-admin-token') ?? '').trim();
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(API_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Synthetic identity for a token caller (never used to mutate — denyToken blocks
// that — so it never lands in an audit row).
const TOKEN_ADMIN: AccountInfo = {
  id: 'api-token',
  username: 'api-token',
  isAdmin: true,
  isVerified: false,
  isBanned: false,
  banReason: '',
  bannedAt: 0,
};

// The current request's admin account, or null if the caller isn't an admin.
function currentAdmin(req: Request): AccountInfo | null {
  const id = accountId(req);
  if (!id) return null;
  const u = findUserById(id);
  return u?.isAdmin ? u : null;
}

const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  const admin = currentAdmin(req);
  if (admin) {
    (req as AdminRequest).admin = admin;
    (req as AdminRequest).adminVia = 'session';
    next();
    return;
  }
  if (tokenOk(req) && ['GET', 'HEAD'].includes(req.method) && req.path.startsWith('/metrics/')) {
    (req as AdminRequest).admin = TOKEN_ADMIN;
    (req as AdminRequest).adminVia = 'token';
    next();
    return;
  }
  res.status(403).json({ error: 'forbidden' });
};
adminRouter.use(requireAdmin);

// Guard for state-changing routes: a read-only API token may not mutate — only a
// real logged-in admin session can. Returns true (and responds 403) when blocked.
function denyToken(req: Request, res: Response): boolean {
  if ((req as AdminRequest).adminVia === 'token') {
    res.status(403).json({ error: 'session_required' });
    return true;
  }
  return false;
}

const cleanUsername = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const intParam = (v: unknown, fallback: number): number => {
  const n = typeof v === 'string' ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

// Set/clear a player's verified blue-check (Krunker-style), by username.
adminRouter.post('/verify', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const target = findAccountByName(cleanUsername(body.username).toLowerCase());
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const value = body.verified !== false; // default true
  setVerified(target.id, value);
  const admin = (req as AdminRequest).admin;
  logEvent({
    event: value ? 'admin.verify' : 'admin.unverify',
    actorId: admin.id,
    actorName: admin.username,
    targetId: target.id,
    detail: { username: target.username },
    ip: clientIp(req),
  });
  res.json({ ok: true, username: target.username, verified: value });
});

// Promote/demote an admin, by username. (A body carrying `credits` / `rolls`
// is the economy grant instead — see grantEconomy below.)
adminRouter.post('/grant', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.credits != null || body.rolls != null) {
    grantEconomy(req, res);
    return;
  }
  const target = findAccountByName(cleanUsername(body.username).toLowerCase());
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const value = body.admin !== false; // default true
  const admin = (req as AdminRequest).admin;
  // Prom/"demote" guard: staff can't strip their own access (which could lock a
  // one-admin install out) or remove the last remaining admin.
  if (!value && target.id === admin.id) {
    res.status(400).json({ error: 'self' });
    return;
  }
  if (!value && adminCount() <= 1) {
    res.status(409).json({ error: 'last_admin' });
    return;
  }
  setAdmin(target.id, value);
  logEvent({
    event: value ? 'admin.grant' : 'admin.revoke',
    actorId: admin.id,
    actorName: admin.username,
    targetId: target.id,
    detail: { username: target.username },
    ip: clientIp(req),
  });
  res.json({ ok: true, username: target.username, admin: value });
});

// ── Economy (docs/economy.md §7) ─────────────────────────────────────────────
// Resolve `player` (username, case-insensitive; or an account id) to an account.
function resolvePlayer(v: unknown): AccountInfo | undefined {
  const s = cleanUsername(v);
  if (!s) return undefined;
  return findAccountByName(s.toLowerCase()) ?? findUserById(s);
}

// Grant (or take, with negatives) credits / free rolls. Session-only, audit-logged.
function grantEconomy(req: Request, res: Response): void {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const target = resolvePlayer(body.player ?? body.username);
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as AdminRequest).admin;
  const r = adminGrant(admin.id, target.id, Number(body.credits) || 0, Number(body.rolls) || 0);
  res.status(r.ok ? 200 : 400).json(r.ok ? { ...r, username: target.username } : r);
}
adminRouter.post('/economy/grant', (req, res) => {
  if (denyToken(req, res)) return;
  grantEconomy(req, res);
});

// Mint any def (optionally a custom one-off: customName / customDesc / tint /
// effect / tier incl. unobtainable, bound or not) into a player's inventory.
adminRouter.post('/items/mint', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const target = resolvePlayer(body.player);
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as AdminRequest).admin;
  const r = adminMint(admin.id, {
    player: target.id,
    def: cleanUsername(body.def),
    quality: body.quality,
    attrs: body.attrs,
    tier: body.tier,
    bound: body.bound,
    count: body.count,
  });
  res.status(r.ok ? 200 : 400).json(r);
});

// ── Redeem codes + inbox gifts ───────────────────────────────────────────────
adminRouter.get('/codes', (_req, res) => {
  res.json({ codes: adminListCodes() });
});
adminRouter.get('/codes/:code/redemptions', (req, res) => {
  res.json({ redemptions: adminCodeRedemptions(req.params.code) });
});
adminRouter.post('/codes', (req, res) => {
  if (denyToken(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const r = adminCreateCode((req as AdminRequest).admin.id, { code: b.code, reward: b.reward, maxUses: b.maxUses, expiresAt: b.expiresAt, minLevel: b.minLevel, note: b.note });
  res.status(r.ok ? 200 : 400).json(r);
});
adminRouter.post('/codes/:code/active', (req, res) => {
  if (denyToken(req, res)) return;
  const r = adminSetCodeActive((req as unknown as AdminRequest).admin.id, String(req.params.code), ((req.body ?? {}) as Record<string, unknown>).active);
  res.status(r.ok ? 200 : r.error === 'not_found' ? 404 : 400).json(r);
});
// Validate a reward bundle without saving (the GUI's live check).
adminRouter.post('/rewards/validate', (req, res) => {
  const r = prepareBundle(((req.body ?? {}) as Record<string, unknown>).reward);
  res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : r);
});
adminRouter.post('/gifts', (req, res) => {
  if (denyToken(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  let playerId: string | undefined;
  if (b.all !== true) {
    const target = resolvePlayer(b.player);
    if (!target) {
      res.status(404).json({ ok: false, error: 'not_found' });
      return;
    }
    playerId = target.id;
  }
  const r = adminSendGift((req as AdminRequest).admin.id, { playerId, all: b.all === true, title: b.title, body: b.body, reward: b.reward, expiresAt: b.expiresAt });
  res.status(r.ok ? 200 : 400).json(r);
});

adminRouter.post('/items/revoke', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const admin = (req as AdminRequest).admin;
  const r = adminRevoke(admin.id, cleanUsername(body.uid), typeof body.reason === 'string' ? body.reason : '');
  res.status(r.ok ? 200 : r.error === 'not_found' ? 404 : 400).json(r);
});

adminRouter.get('/items/:uid/history', (req, res) => {
  const h = itemHistory(String(req.params.uid));
  if (!h) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json(h);
});

adminRouter.get('/inventory/:player', (req, res) => {
  const target = resolvePlayer(req.params.player);
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ player: target.username, id: target.id, ...adminInventory(target.id, req.query.all === '1') });
});

// Player combobox typeahead: accounts by name (exact → prefix → substring,
// most recently seen first); an empty ?q= lists recently seen accounts.
// Session-only (not under /metrics/), read-only.
adminRouter.get('/players/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  res.json({ players: searchPlayers(q, intParam(req.query.limit, 20)) });
});

// One account's summary card (by username or id) — the "who did I pick" card.
adminRouter.get('/players/:player/card', (req, res) => {
  const card = playerCard(String(req.params.player));
  if (!card) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ player: card });
});

// Look up a player's current flags so the admin UI can show/toggle state.
adminRouter.get('/lookup', (req, res) => {
  const target = findAccountByName(cleanUsername(req.query.username).toLowerCase());
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({
    username: target.username,
    admin: target.isAdmin,
    verified: target.isVerified,
    banned: target.isBanned,
    banReason: target.banReason,
    bannedAt: target.bannedAt,
  });
});

// ── Bans ────────────────────────────────────────────────────────────────────
// Ban or unban by username (or account id for the staff tooling). Session-only:
// a leaked read-only API token can never ban anyone. Banning revokes all of the
// target's sessions and closes their live game sockets before responding.
adminRouter.get('/bans', (_req, res) => {
  res.json({ bans: listBannedAccounts(200) });
});

adminRouter.post('/ban', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const target = resolvePlayer(body.username ?? body.player);
  if (!target) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as AdminRequest).admin;
  if (target.id === admin.id) {
    res.status(400).json({ error: 'self' });
    return;
  }
  // Staff accounts have to be demoted first, so one account can't lock another
  // admin out or ban a colleague mid-investigation.
  if (target.isAdmin) {
    res.status(400).json({ error: 'target_admin' });
    return;
  }
  const banned = body.banned !== false;
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  if (banned && !reason) {
    res.status(400).json({ error: 'reason_required' });
    return;
  }
  if (!setBanned(target.id, banned, reason)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (banned) kickAccount(target.id, reason || 'banned');
  logEvent({
    event: banned ? 'admin.ban' : 'admin.unban',
    actorId: admin.id,
    actorName: admin.username,
    targetId: target.id,
    detail: { username: target.username, ...(banned ? { reason } : {}) },
    ip: clientIp(req),
  });
  res.json({
    ok: true,
    username: target.username,
    banned,
    reason: banned ? reason : '',
    bannedAt: banned ? Date.now() : 0,
  });
});

// Update a player feedback row's moderation status (open → ack → resolved /
// spam). Session-only: a read-only token may not mutate. Audit-logged.
adminRouter.post('/feedback/:id/status', (req, res) => {
  if (denyToken(req, res)) return;
  const id = parseInt(req.params.id, 10);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const status = typeof body.status === 'string' ? body.status : '';
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  if (!(FEEDBACK_STATUSES as readonly string[]).includes(status)) {
    res.status(400).json({ error: 'bad_status' });
    return;
  }
  if (!setFeedbackStatus(id, status as FeedbackStatus)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.feedback_status',
    actorId: admin.id,
    actorName: admin.username,
    targetId: String(id),
    detail: { status },
    ip: clientIp(req),
  });
  res.json({ ok: true, id, status });
});

// ── Support tickets ─────────────────────────────────────────────────────────
// Tickets opened from /support, newest first. Reading works with the read-only
// metrics token; replying and changing status need a real admin session.
adminRouter.get('/metrics/tickets', (req, res) => {
  const before = intParam(req.query.before, 0);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json({
    tickets: listTickets({
      limit: intParam(req.query.limit, 50),
      beforeId: before > 0 ? before : undefined,
      status,
    }),
    counts: ticketCounts(),
  });
});

// Answer a ticket. The reply is stored on the ticket (its public page shows it)
// and, for a signed-in player, also delivered to their in-game inbox.
adminRouter.post('/tickets/:id/reply', (req, res) => {
  if (denyToken(req, res)) return;
  const id = parseInt(req.params.id, 10);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  if (text.length < 2 || text.length > 4000) {
    res.status(400).json({ error: 'bad_body' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  const ticket = replyTicket(id, text, admin.username);
  if (!ticket) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const notified = ticket.accountId
    ? sendSystemMessage(
        ticket.accountId,
        `Support ticket ${ticket.ref} answered`,
        `${text}\n\nRead the full reply at /support/ticket/${ticket.ref}`,
        admin.username,
      )
    : false;
  logEvent({
    event: 'admin.ticket_reply',
    actorId: admin.id,
    actorName: admin.username,
    targetId: String(id),
    detail: { ref: ticket.ref, notified },
    ip: clientIp(req),
  });
  res.json({ ok: true, ticket, notified });
});

// Move a ticket through its workflow (open → answered → resolved / spam).
adminRouter.post('/tickets/:id/status', (req, res) => {
  if (denyToken(req, res)) return;
  const id = parseInt(req.params.id, 10);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const status = typeof body.status === 'string' ? body.status : '';
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  if (!(TICKET_STATUSES as readonly string[]).includes(status)) {
    res.status(400).json({ error: 'bad_status' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  const ticket = setTicketStatus(id, status as TicketStatus);
  if (!ticket) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  logEvent({
    event: 'admin.ticket_status',
    actorId: admin.id,
    actorName: admin.username,
    targetId: String(id),
    detail: { status },
    ip: clientIp(req),
  });
  res.json({ ok: true, ticket });
});

// ── Live matches ────────────────────────────────────────────────────────────
// The rooms running on THIS game process (a supervisor-updated sibling process
// keeps its own matches). Both actions go through the game server's normal
// leave path, so a staff teardown records a partial loss and grants no win.
// Session-only and audit-logged.
adminRouter.get('/matches/live', (_req, res) => {
  res.json({ matches: liveAdminMatches() });
});

adminRouter.post('/matches/:id/kick', (req, res) => {
  if (denyToken(req, res)) return;
  const clientId = cleanUsername(((req.body ?? {}) as Record<string, unknown>).clientId);
  if (!clientId) {
    res.status(400).json({ error: 'client_required' });
    return;
  }
  const r = adminKickFromMatch(String(req.params.id), clientId);
  if (r !== 'ok') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.match_kick',
    actorId: admin.id,
    actorName: admin.username,
    targetId: clientId,
    detail: { roomId: String(req.params.id) },
    ip: clientIp(req),
  });
  res.json({ ok: true });
});

adminRouter.post('/matches/:id/update', (req, res) => {
  if (denyToken(req, res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  const patch: { mapId?: string; capacity?: number; isPublic?: boolean } = {};
  if (typeof b.mapId === 'string' && b.mapId) patch.mapId = b.mapId.slice(0, 40);
  if (typeof b.capacity === 'number' && Number.isFinite(b.capacity)) patch.capacity = b.capacity;
  if (typeof b.isPublic === 'boolean') patch.isPublic = b.isPublic;
  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: 'nothing_to_update' });
    return;
  }
  const r = adminUpdateMatch(String(req.params.id), patch);
  if (!r.ok) {
    res.status(r.error === 'not_found' ? 404 : 400).json(r);
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.match_update',
    actorId: admin.id,
    actorName: admin.username,
    targetId: String(req.params.id),
    detail: patch,
    ip: clientIp(req),
  });
  res.json({ ok: true });
});

adminRouter.post('/matches/:id/end', (req, res) => {
  if (denyToken(req, res)) return;
  const r = adminEndMatch(String(req.params.id));
  if (r !== 'ok') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.match_end',
    actorId: admin.id,
    actorName: admin.username,
    targetId: String(req.params.id),
    ip: clientIp(req),
  });
  res.json({ ok: true });
});

// ── Game servers (docs/MULTI-SERVER.md) ────────────────────────────────────
// The machines that run matches, from the shared node registry. A drain keeps
// the matches already running on a machine and stops the main server placing
// new ones there, which is how a machine is emptied before an update. A capacity
// override caps a machine below what it reports about itself. A row that stopped
// reporting can be forgotten. A machine whose beat is old is shown as offline.
// Session-only and audit-logged.
adminRouter.get('/servers', (_req, res) => {
  const now = Date.now();
  res.json({
    servers: listAllNodes().map((n) => ({
      ...n,
      online: now - n.updatedAt <= NODE_TTL_MS,
    })),
  });
});

// The largest override accepted: well above any real deployment's capacity, low
// enough that a typo cannot make one machine the target for every match.
const MAX_NODE_CAPACITY = 100_000;

// Stop or allow new matches everywhere in one click (a fleet-wide update).
adminRouter.post('/servers/drain', (req, res) => {
  if (denyToken(req, res)) return;
  const draining = ((req.body ?? {}) as Record<string, unknown>).draining;
  if (typeof draining !== 'boolean') {
    res.status(400).json({ error: 'draining_required' });
    return;
  }
  const nodes = setAllNodesDraining(draining);
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: draining ? 'admin.node_drain' : 'admin.node_resume',
    actorId: admin.id,
    actorName: admin.username,
    detail: { all: true, nodes },
    ip: clientIp(req),
  });
  res.json({ ok: true, draining, nodes });
});

// Cap a machine below its own LINED_NODE_CAPACITY (null clears the cap). The
// main server decides placement from this number, so it is how staff take a
// machine out of rotation for the afternoon without touching its config.
adminRouter.post('/servers/:id/capacity', (req, res) => {
  if (denyToken(req, res)) return;
  const raw = ((req.body ?? {}) as Record<string, unknown>).capacity;
  let capacity: number | null = null;
  if (raw !== null) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      res.status(400).json({ error: 'capacity_required' });
      return;
    }
    capacity = Math.round(raw);
    if (capacity < 1 || capacity > MAX_NODE_CAPACITY) {
      res.status(400).json({ error: 'bad_capacity', max: MAX_NODE_CAPACITY });
      return;
    }
  }
  const nodeId = String(req.params.id).slice(0, 64);
  if (!setNodeCapacity(nodeId, capacity)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.node_capacity',
    actorId: admin.id,
    actorName: admin.username,
    targetId: nodeId,
    detail: { capacity },
    ip: clientIp(req),
  });
  res.json({ ok: true, nodeId, capacityOverride: capacity });
});

// Forget a machine that stopped reporting (it was removed from the fleet). A
// machine that is still beating is refused: it would show up again in 5 s
// anyway, and the console would look broken.
adminRouter.delete('/servers/:id', (req, res) => {
  if (denyToken(req, res)) return;
  const nodeId = String(req.params.id).slice(0, 64);
  const r = forgetNode(nodeId);
  if (r !== 'ok') {
    res.status(r === 'not_found' ? 404 : 409).json({ error: r === 'not_found' ? 'not_found' : 'live' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: 'admin.node_forget',
    actorId: admin.id,
    actorName: admin.username,
    targetId: nodeId,
    ip: clientIp(req),
  });
  res.json({ ok: true, nodeId });
});

adminRouter.post('/servers/:id/draining', (req, res) => {
  if (denyToken(req, res)) return;
  const draining = ((req.body ?? {}) as Record<string, unknown>).draining;
  if (typeof draining !== 'boolean') {
    res.status(400).json({ error: 'draining_required' });
    return;
  }
  const nodeId = String(req.params.id).slice(0, 64);
  if (!setNodeDraining(nodeId, draining)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: draining ? 'admin.node_drain' : 'admin.node_resume',
    actorId: admin.id,
    actorName: admin.username,
    targetId: nodeId,
    ip: clientIp(req),
  });
  res.json({ ok: true });
});

// Recent audit events for moderation review / the future metrics dashboard.
// Optional ?event= filter and ?limit= (clamped server-side).
adminRouter.get('/audit', (req, res) => {
  const rawLimit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 100;
  const event =
    typeof req.query.event === 'string' && req.query.event ? req.query.event : undefined;
  res.json({ events: getAuditLog(Number.isFinite(rawLimit) ? rawLimit : 100, event) });
});

// Live anti-cheat feed: what the game server's guards dropped (fire rate, shot
// origin, move speed, frag recharge, message + chat rate), newest first, plus
// per-player tallies. In-memory and reset on restart — see server/anticheat.ts.
// `enforcement` carries the automatic kick/ban policy and the actions it took —
// see server/anticheat-enforce.ts.
adminRouter.get('/metrics/anticheat', (req, res) => {
  const rawLimit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
  res.json({
    anticheat: {
      ...anticheatSnapshot(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined),
      enforcement: { ...enforcementSnapshot(), default: enforcementDefault() },
    },
  });
});

// Turn the automatic kick/ban on or off while the server runs. The guards keep
// dropping bad input; this is the enforcement module's kill switch, so staff can
// stop false positives without a redeploy. The env default returns on restart.
adminRouter.post('/anticheat/enforcement', (req, res) => {
  if (denyToken(req, res)) return;
  const body = req.body as { enabled?: unknown } | undefined;
  if (typeof body?.enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled_required' });
    return;
  }
  const on = setEnforcementEnabled(body.enabled);
  const admin = (req as unknown as AdminRequest).admin;
  logEvent({
    event: on ? 'anticheat.enforcement_on' : 'anticheat.enforcement_off',
    actorId: admin.id,
    actorName: admin.username,
    detail: { default: enforcementDefault() },
    ip: clientIp(req),
  });
  res.json({ ok: true, enabled: on, enforcement: enforcementSnapshot() });
});

// Player analysis: one account's cheat-suspicion profile (aim, K/D, headshot
// share, recent form, ranked Elo, anti-cheat detections) with weighted findings
// and a 0-100 score. Read-only heuristics for staff review — see
// server/player-analysis.ts. Under /metrics/ so the read-only token can pull it.
adminRouter.get('/metrics/player-analysis', (req, res) => {
  const key = typeof req.query.player === 'string' ? req.query.player : '';
  if (!key.trim()) {
    res.status(400).json({ error: 'player_required' });
    return;
  }
  const analysis = analysePlayer(key.slice(0, 64));
  if (!analysis) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ analysis });
});

// ── Metrics dashboard (read-only aggregates) ─────────────────────────────────
// All gated by requireAdmin (router-level). The dashboard at /admin renders these.

// Headline KPIs + 24h/7d/30d activity windows + live concurrency.
adminRouter.get('/metrics/overview', (_req, res) => {
  res.json({ overview: getMetricsOverview() });
});

// Dense daily series (matches / logins / registrations / active players).
adminRouter.get('/metrics/timeseries', (req, res) => {
  res.json({ series: getMetricsTimeseries(intParam(req.query.days, 30)) });
});

// D1/D7 cohort retention by registration day.
adminRouter.get('/metrics/retention', (req, res) => {
  res.json({ cohorts: getRetention(intParam(req.query.days, 14)) });
});

// Recent recorded matches, keyset-paginated by audit id (?before=<lastId>).
adminRouter.get('/metrics/matches', (req, res) => {
  const before = intParam(req.query.before, 0);
  res.json({ matches: getRecentMatches(intParam(req.query.limit, 50), before > 0 ? before : undefined) });
});

// Searchable player table (?sort=kills|games|level|accuracy|xp|recent &q=&limit=).
adminRouter.get('/metrics/players', (req, res) => {
  const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
  const q = typeof req.query.q === 'string' ? req.query.q : undefined;
  res.json({ players: getPlayersTable({ sort, q, limit: intParam(req.query.limit, 100) }) });
});

// Recent matches newest-first by match time (?before=<ts>:<id> keyset). The
// dashboard's Matches tab; /metrics/matches stays id-ordered for the report.
adminRouter.get('/metrics/matches-by-time', (req, res) => {
  const [ts, id] = (typeof req.query.before === 'string' ? req.query.before : '').split(':').map(Number);
  const before = Number.isFinite(ts) && Number.isFinite(id) && ts > 0 ? { ts, id } : undefined;
  res.json({ matches: recentMatchesByTime(intParam(req.query.limit, 100), before) });
});

// One match's full scoreboard (?id=<matchId>). The Matches tab opens this when
// staff pick a row; the rows of a match are grouped by the id stamped on them.
adminRouter.get('/metrics/match', (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 200) : '';
  if (!id) {
    res.status(400).json({ error: 'match_required' });
    return;
  }
  const match = getMatchById(id);
  if (!match) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ match });
});

// Economy health: faucets vs sinks per day, case opens by case, market + trades,
// mint mix by origin / tier, what's held now (?days=7..90, prev-period totals).
adminRouter.get('/metrics/economy', (req, res) => {
  res.json({ economy: getEconomyMetrics(intParam(req.query.days, 30)) });
});

// Engagement: DAU/WAU/MAU, matches by mode, guest share, hour-of-day, top
// players over the range (?days=7..90, prev-period totals).
adminRouter.get('/metrics/engagement', (req, res) => {
  res.json({ engagement: getEngagementMetrics(intParam(req.query.days, 30)) });
});

// Weekly signup cohorts × weeks since signup (?weeks=2..12).
adminRouter.get('/metrics/cohorts', (req, res) => {
  res.json(getWeeklyCohorts(intParam(req.query.weeks, 8)));
});

// Player-journey funnel per day × source (web / guest): menu →
// match start → practice, sign-ups/sign-ins, recorded matches (?days=1..90).
adminRouter.get('/metrics/funnel', (req, res) => {
  res.json({ funnel: getFunnel(intParam(req.query.days, 14)) });
});

// Sampled concurrency (1/min, persisted; ?hours=1..2160, default 24).
adminRouter.get('/metrics/concurrency', (req, res) => {
  res.json({ concurrency: getConcurrency(intParam(req.query.hours, 24)), live: liveSource() });
});

// Live concurrency right now (online players / players in a match / open rooms).
// /api/live is the public version; this mirrors it inside the token-gated API.
adminRouter.get('/metrics/live', (_req, res) => {
  res.json({ live: liveSource() });
});

// Player-submitted feedback / bug reports, newest first, keyset-paginated by id
// (?before=<lastId>); optional ?status= and ?type= (bug/feature/general)
// filters. Read-only (token or session).
adminRouter.get('/metrics/feedback', (req, res) => {
  const before = intParam(req.query.before, 0);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const type = typeof req.query.type === 'string' ? req.query.type : undefined;
  res.json({
    feedback: listFeedback({
      limit: intParam(req.query.limit, 50),
      beforeId: before > 0 ? before : undefined,
      status,
      type,
    }),
    counts: feedbackCounts(),
    typeCounts: feedbackTypeCounts(),
  });
});

// Weekly-challenge participation this week (+ the fixed run params).
adminRouter.get('/metrics/weekly', (_req, res) => {
  res.json({
    weekly: { ...getWeeklyChallengeStats(), map: WEEKLY_CHALLENGE_MAP, fragLimit: WEEKLY_CHALLENGE_FRAG_LIMIT },
  });
});

// Tally a recent slice of matches by game mode + online/offline split — a cheap
// "what's actually being played" read for the report (mode lives in match audit
// detail; historical rows without it fall under 'unknown').
function modeBreakdown(limit: number) {
  const rows = getRecentMatches(limit);
  const byMode: Record<string, number> = {};
  let online = 0;
  let offline = 0;
  for (const m of rows) {
    const mode = m.mode ?? 'unknown';
    byMode[mode] = (byMode[mode] ?? 0) + 1;
    if (m.offline) offline += 1;
    else online += 1;
  }
  return { sampled: rows.length, byMode, online, offline };
}

// One-call consolidated snapshot for analysis/agents: KPIs + live concurrency +
// recent daily traffic + what's being played + the weekly challenge. Everything a
// dashboard or an agent needs in a single GET. `days` (default 14) sizes the
// timeseries; `sample` (default 200, max 200) sizes the mode tally.
adminRouter.get('/metrics/report', (req, res) => {
  const days = intParam(req.query.days, 14);
  const sample = intParam(req.query.sample, 200);
  res.json({
    generatedAt: Date.now(),
    via: (req as AdminRequest).adminVia,
    live: liveSource(),
    overview: getMetricsOverview(),
    timeseries: getMetricsTimeseries(days),
    recentModeBreakdown: modeBreakdown(sample),
    funnel: getFunnel(days),
    weekly: { ...getWeeklyChallengeStats(), map: WEEKLY_CHALLENGE_MAP, fragLimit: WEEKLY_CHALLENGE_FRAG_LIMIT },
  });
});

// ── Edge: under-attack mode + CDN cache policy ──────────────────────────────
// The traffic switch from the console (Operate → Edge) and the cache policy the
// origin publishes (server/cdn.ts). Reads are session-only: unlike /metrics/*
// this is not part of the read-only metrics token's surface. Toggling is
// session-only and audit-logged — a leaked read token can never challenge every
// player.

adminRouter.get('/edge/attack-mode', (_req, res) => {
  res.json({ attackMode: attackModeState() });
});

adminRouter.get('/edge/cache', (_req, res) => {
  res.json({ cache: cdnPolicySummary() });
});

adminRouter.post('/edge/attack-mode', (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const enabled = body.enabled === true;
  // 0 = until turned off; capped at a day so a forgotten switch can't strand
  // visitors behind a challenge for a week.
  const minutes =
    typeof body.minutes === 'number' && Number.isFinite(body.minutes)
      ? Math.max(0, Math.min(1440, Math.floor(body.minutes)))
      : 0;
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  const attackMode = setAttackMode({ enabled, minutes, reason });
  const admin = (req as AdminRequest).admin;
  logEvent({
    event: enabled ? 'admin.attack_mode_on' : 'admin.attack_mode_off',
    actorId: admin.id,
    actorName: admin.username,
    detail: { minutes, reason, until: attackMode.until },
    ip: clientIp(req),
  });
  res.json({ ok: true, attackMode });
});

// ── Update: what the container runs, what is published, and a poll now ──────
// The supervisor (scripts/supervisor.mjs) polls the release feed every five
// minutes and swaps the app process behind a proxy. This pair lets staff see
// that state and skip the wait. The supervisor's control route takes a token
// only the container's process tree knows, so this route cannot be used as a
// remote "update now" button by anyone else.

const UPDATE_FEED =
  process.env.UPDATE_FEED_URL || 'https://api.github.com/repos/lineddots/lineddots/releases/tags/app-latest';
const UPDATE_FEED_TTL_MS = 30_000;
const SUPERVISOR_TIMEOUT_MS = 6_000;

/** The supervisor's own port. The child's PORT is its private slot port. */
const supervisorBase = (): string => {
  const port = process.env.SUPERVISOR_PORT;
  return /^\d{2,5}$/.test(port ?? '') ? `http://127.0.0.1:${port}` : '';
};

type SupervisorState = { commit: string; updating: boolean; selfUpdate: boolean };

async function supervisorState(): Promise<SupervisorState | null> {
  const base = supervisorBase();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/__supervisor/status`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(SUPERVISOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { commit?: unknown; updating?: unknown; selfUpdate?: unknown };
    return {
      commit: typeof body.commit === 'string' ? body.commit : '',
      updating: body.updating === true,
      selfUpdate: body.selfUpdate === true,
    };
  } catch {
    return null;
  }
}

// The newest published release per image, from the asset names the supervisors
// read too (`lined-app-<sha>.tar.gz`, `lined-auth-<sha>.tar.gz`, …). Cached so a
// tab polling every 10 s cannot burn GitHub's unauthenticated rate limit.
type LatestByImage = Record<string, string>;
let latestCache: { at: number; byImage: LatestByImage } = { at: 0, byImage: {} };
const RELEASE_ASSET_RE = /^lined-(app|auth|player|economy|moderation|chat|replays|game)-([0-9a-f]{7,40})\.tar\.gz$/;

async function latestReleaseAssets(): Promise<LatestByImage> {
  if (latestCache.at && Date.now() - latestCache.at < UPDATE_FEED_TTL_MS) return latestCache.byImage;
  try {
    const res = await fetch(UPDATE_FEED, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'lined-ops' },
      signal: AbortSignal.timeout(SUPERVISOR_TIMEOUT_MS + 4_000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const body = (await res.json()) as { sha?: unknown; assets?: unknown };
    const byImage: LatestByImage = {};
    if (Array.isArray(body.assets)) {
      for (const asset of body.assets) {
        const name = (asset as { name?: unknown })?.name;
        const m = RELEASE_ASSET_RE.exec(String(name ?? ''));
        if (m) byImage[m[1]!] = m[2]!;
      }
    }
    if (!byImage.app && typeof body.sha === 'string') byImage.app = body.sha;
    latestCache = { at: Date.now(), byImage };
    return byImage;
  } catch {
    // Keep the last good answer; the tab shows the checked time either way.
    return latestCache.byImage;
  }
}

adminRouter.get('/update', async (_req, res) => {
  const [sup, latestByImage] = await Promise.all([supervisorState(), latestReleaseAssets()]);
  const latest = latestByImage.app ?? '';
  res.json({
    running: sup?.commit ?? '',
    latest,
    updating: sup?.updating ?? false,
    selfUpdate: sup?.selfUpdate ?? false,
    supervisor: !!sup,
    checkedAt: Date.now(),
  });
});

// The other app containers of the split stack, by their compose service name.
// Their supervisors listen on the same default port inside the compose network.
// A deployment with only the site container gets no online entries.
const FLEET_IDS = ['auth', 'player', 'economy', 'moderation', 'chat', 'replays', 'game', 'game2'] as const;
type FleetId = (typeof FLEET_IDS)[number];
type FleetState = {
  id: FleetId;
  online: boolean;
  running: string;
  latest: string;
  updating: boolean;
  selfUpdate: boolean;
};
// The image each container runs; game2 runs the same image as game.
const fleetImage = (id: FleetId): string => (id === 'game2' ? 'game' : id);

const FLEET_TIMEOUT_MS = 1_500;
const fleetUrl = (id: FleetId, route: string): string => `http://${id}:8787${route}`;
const fleetToken = (): string => process.env.LINED_NODE_SECRET ?? '';
const isFleetId = (value: unknown): value is FleetId =>
  typeof value === 'string' && (FLEET_IDS as readonly string[]).includes(value);

async function fleetState(id: FleetId, latestByImage: LatestByImage): Promise<FleetState> {
  const latest = latestByImage[fleetImage(id)] ?? '';
  try {
    const res = await fetch(fleetUrl(id, '/__supervisor/status'), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FLEET_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const body = (await res.json()) as { commit?: unknown; updating?: unknown; selfUpdate?: unknown };
    return {
      id,
      online: true,
      running: typeof body.commit === 'string' ? body.commit : '',
      latest,
      updating: body.updating === true,
      selfUpdate: body.selfUpdate === true,
    };
  } catch {
    return { id, online: false, running: '', latest, updating: false, selfUpdate: false };
  }
}

adminRouter.get('/update/fleet', async (_req, res) => {
  if (process.env.NODE_ENV !== 'production') {
    res.json({ containers: [] });
    return;
  }
  const latestByImage = await latestReleaseAssets();
  const containers = await Promise.all(FLEET_IDS.map((id) => fleetState(id, latestByImage)));
  res.json({ containers });
});

async function fleetPost(
  id: FleetId,
  route: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const token = fleetToken();
  if (!token) return { ok: false, status: 503, body: { ok: false, error: 'supervisor_unavailable' } };
  try {
    const r = await fetch(fleetUrl(id, route), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-supervisor-token': token },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(FLEET_TIMEOUT_MS + 4_000),
    });
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: r.ok, status: r.status, body };
  } catch {
    return { ok: false, status: 503, body: { ok: false, error: 'supervisor_unavailable' } };
  }
}

adminRouter.post('/update/fleet/self-update', async (req, res) => {
  if (denyToken(req, res)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = body.container;
  const enabled = body.enabled;
  if (!isFleetId(id)) {
    res.status(400).json({ ok: false, error: 'container_required' });
    return;
  }
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ ok: false, error: 'enabled_required' });
    return;
  }
  const r = await fleetPost(id, '/__supervisor/self-update', { enabled });
  const admin = (req as AdminRequest).admin;
  logEvent({
    event: 'admin.update_fleet_self_update',
    actorId: admin.id,
    actorName: admin.username,
    targetId: id,
    detail: { enabled, ok: r.ok, error: typeof r.body.error === 'string' ? r.body.error : '' },
    ip: clientIp(req),
  });
  if (!r.ok) {
    res.status(503).json({ ok: false, error: typeof r.body.error === 'string' ? r.body.error : 'supervisor_unavailable' });
    return;
  }
  res.json({ ok: true, container: id, selfUpdate: r.body.selfUpdate === true });
});

adminRouter.post('/update/fleet/update', async (req, res) => {
  if (denyToken(req, res)) return;
  const id = ((req.body ?? {}) as Record<string, unknown>).container;
  if (!isFleetId(id)) {
    res.status(400).json({ ok: false, error: 'container_required' });
    return;
  }
  const r = await fleetPost(id, '/__supervisor/update', {});
  const admin = (req as AdminRequest).admin;
  logEvent({
    event: 'admin.update_fleet_request',
    actorId: admin.id,
    actorName: admin.username,
    targetId: id,
    detail: { ok: r.ok, error: typeof r.body.error === 'string' ? r.body.error : '' },
    ip: clientIp(req),
  });
  if (!r.ok) {
    res.status(503).json({ ok: false, error: typeof r.body.error === 'string' ? r.body.error : 'supervisor_unavailable' });
    return;
  }
  res.json({ ok: true, container: id, updating: r.body.updating === true });
});

// Turn automatic self-update on or off for this container. The supervisor keeps
// the setting in memory; a restart returns to the default (on unless the
// container started with SELF_UPDATE=0).
adminRouter.post('/update/self-update', async (req, res) => {
  if (denyToken(req, res)) return;
  const enabled = ((req.body ?? {}) as Record<string, unknown>).enabled;
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ ok: false, error: 'enabled_required', selfUpdate: false });
    return;
  }
  const base = supervisorBase();
  const token = process.env.SUPERVISOR_TOKEN ?? '';
  if (!base || !token) {
    res.status(503).json({ ok: false, error: 'supervisor_unavailable', selfUpdate: false });
    return;
  }
  try {
    const r = await fetch(`${base}/__supervisor/self-update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-supervisor-token': token },
      body: JSON.stringify({ enabled }),
      signal: AbortSignal.timeout(SUPERVISOR_TIMEOUT_MS),
    });
    const body = (await r.json().catch(() => ({}))) as { ok?: unknown; selfUpdate?: unknown; error?: unknown };
    const admin = (req as AdminRequest).admin;
    logEvent({
      event: 'admin.update_self_update',
      actorId: admin.id,
      actorName: admin.username,
      detail: { enabled, ok: r.ok, error: typeof body.error === 'string' ? body.error : '' },
      ip: clientIp(req),
    });
    if (!r.ok) {
      res.status(503).json({
        ok: false,
        error: typeof body.error === 'string' ? body.error : 'supervisor_unavailable',
        selfUpdate: body.selfUpdate === true,
      });
      return;
    }
    res.json({ ok: true, selfUpdate: body.selfUpdate === true });
  } catch {
    res.status(503).json({ ok: false, error: 'supervisor_unavailable', selfUpdate: false });
  }
});

adminRouter.post('/update', async (req, res) => {
  // Session only, like every other state-changing route: a read token cannot
  // trigger a deploy.
  if (denyToken(req, res)) return;
  const base = supervisorBase();
  const token = process.env.SUPERVISOR_TOKEN ?? '';
  if (!base || !token) {
    res.status(503).json({ ok: false, error: 'supervisor_unavailable', updating: false });
    return;
  }
  try {
    const r = await fetch(`${base}/__supervisor/update`, {
      method: 'POST',
      headers: { 'x-supervisor-token': token },
      signal: AbortSignal.timeout(SUPERVISOR_TIMEOUT_MS),
    });
    const body = (await r.json().catch(() => ({}))) as { ok?: unknown; updating?: unknown; error?: unknown };
    const admin = (req as AdminRequest).admin;
    logEvent({
      event: 'admin.update_request',
      actorId: admin.id,
      actorName: admin.username,
      detail: { ok: r.ok, error: typeof body.error === 'string' ? body.error : '' },
      ip: clientIp(req),
    });
    if (!r.ok) {
      res.status(503).json({
        ok: false,
        error: typeof body.error === 'string' ? body.error : 'supervisor_unavailable',
        updating: body.updating === true,
      });
      return;
    }
    res.json({ ok: true, updating: body.updating === true });
  } catch {
    res.status(503).json({ ok: false, error: 'supervisor_unavailable', updating: false });
  }
});
