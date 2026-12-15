// Support tickets: the player-facing half.
//
// A ticket is one message from a player that staff answer once. It exists so
// someone can ask for help without a GitHub account or a live match, and it has
// to work for guests — the people who most need help are often the ones who
// cannot sign in. So the reference code IS the access token: the ticket page at
// /support/ticket/<ref> is where anybody reads the reply. Signed-in players get
// the reply in their in-game inbox as well (see server/admin.ts).
//
// Everything here is server-rendered with no scripts, matching the content
// pages, so a form POST works in any browser and on a slow connection.

import express, { type Express, type Response } from 'express';
import { randomInt } from 'node:crypto';
import { accountId } from './auth';
import { findUserById } from './db';
import { decryptDbText, encryptDbText, encryptLegacyColumns } from './db-crypto';
import { allowedOrigin, clientIp, RateLimiter } from './security';
import { sqlite } from './sqlite';
import { esc, render, SUPPORT_CSS, type Page } from './seo-pages';

export const TICKET_CATEGORIES = ['account', 'bug', 'player', 'ban', 'economy', 'other'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_CATEGORY_LABEL: Record<TicketCategory, string> = {
  account: 'Account & sign-in',
  bug: 'Bug or technical problem',
  player: 'Report a player',
  ban: 'Ban appeal',
  economy: 'Cosmetics, credits & trades',
  other: 'Something else',
};

export const TICKET_STATUSES = ['open', 'answered', 'resolved', 'spam'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open — waiting on staff',
  answered: 'Staff replied',
  resolved: 'Resolved',
  spam: 'Closed as spam',
};

sqlite.exec(`
CREATE TABLE IF NOT EXISTS lined_tickets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ref         TEXT NOT NULL UNIQUE,
  account_id  TEXT NOT NULL DEFAULT '',
  player_name TEXT NOT NULL DEFAULT '',
  category    TEXT NOT NULL DEFAULT 'other',
  subject     TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',
  reply       TEXT NOT NULL DEFAULT '',
  reply_by    TEXT NOT NULL DEFAULT '',
  replied_at  INTEGER NOT NULL DEFAULT 0,
  ip          TEXT NOT NULL DEFAULT '',
  user_agent  TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON lined_tickets(status, id);
`);
encryptLegacyColumns('lined_tickets', 'id', ['subject', 'body', 'reply']);

type TicketDbRow = {
  id: number;
  ref: string;
  account_id: string;
  player_name: string;
  category: string;
  subject: string;
  body: string;
  status: string;
  reply: string;
  reply_by: string;
  replied_at: number;
  ip: string;
  user_agent: string;
  created_at: number;
  updated_at: number;
};

export type Ticket = {
  id: number;
  ref: string;
  accountId: string;
  playerName: string;
  category: TicketCategory;
  subject: string;
  body: string;
  status: TicketStatus;
  reply: string;
  replyBy: string;
  repliedAt: number;
  ip: string;
  userAgent: string;
  createdAt: number;
  updatedAt: number;
};

function mapRow(r: TicketDbRow): Ticket {
  return {
    id: r.id,
    ref: r.ref,
    accountId: r.account_id,
    playerName: r.player_name || 'Guest',
    category: (TICKET_CATEGORIES as readonly string[]).includes(r.category) ? (r.category as TicketCategory) : 'other',
    subject: decryptDbText(r.subject),
    body: decryptDbText(r.body),
    status: (TICKET_STATUSES as readonly string[]).includes(r.status) ? (r.status as TicketStatus) : 'open',
    reply: decryptDbText(r.reply),
    replyBy: r.reply_by,
    repliedAt: r.replied_at,
    ip: r.ip,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// No 0/O/1/I: a reference is read out loud and typed in by hand.
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRef(): string {
  const chars = Array.from({ length: 8 }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

// Accept what a player actually types (lowercase, spaces, no dash) and return
// the canonical AB12-CD34 form, or '' if it cannot be a reference.
export function normalizeTicketRef(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : '';
}

const byRefStmt = sqlite.prepare(`SELECT * FROM lined_tickets WHERE ref = ?`);
const byIdStmt = sqlite.prepare(`SELECT * FROM lined_tickets WHERE id = ?`);
const insertStmt = sqlite.prepare(`
  INSERT INTO lined_tickets (ref, account_id, player_name, category, subject, body, ip, user_agent, created_at, updated_at)
  VALUES (@ref, @accountId, @playerName, @category, @subject, @body, @ip, @userAgent, @now, @now)`);
const replyStmt = sqlite.prepare(`
  UPDATE lined_tickets SET reply = @reply, reply_by = @by, replied_at = @now, status = 'answered', updated_at = @now
  WHERE id = @id`);
const statusStmt = sqlite.prepare(`UPDATE lined_tickets SET status = @status, updated_at = @now WHERE id = @id`);

// Global backstop against a scripted flood; the per-IP limit is the real gate.
const TICKET_MAX_ROWS = 20_000;
const trimStmt = sqlite.prepare(
  `DELETE FROM lined_tickets WHERE id NOT IN (SELECT id FROM lined_tickets ORDER BY id DESC LIMIT ?)`,
);

export type CreateTicketInput = {
  accountId?: string;
  playerName?: string;
  category: TicketCategory;
  subject: string;
  body: string;
  ip?: string;
  userAgent?: string;
  now?: number;
};

// Store a ticket. Returns its id + reference, or null if the write failed.
export function createTicket(t: CreateTicketInput): { id: number; ref: string } | null {
  const now = t.now ?? Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const ref = newRef();
    if (byRefStmt.get(ref)) continue;
    try {
      const r = insertStmt.run({
        ref,
        accountId: (t.accountId ?? '').slice(0, 64),
        playerName: (t.playerName ?? '').slice(0, 32) || 'Guest',
        category: t.category,
        subject: encryptDbText(t.subject.slice(0, 120)),
        body: encryptDbText(t.body.slice(0, 4000)),
        ip: (t.ip ?? '').slice(0, 64),
        userAgent: (t.userAgent ?? '').slice(0, 256),
        now,
      });
      trimStmt.run(TICKET_MAX_ROWS);
      return { id: Number(r.lastInsertRowid) || 0, ref };
    } catch (err) {
      console.error('[tickets] create failed', err);
      return null;
    }
  }
  return null;
}

export function findTicketByRef(raw: unknown): Ticket | null {
  const ref = normalizeTicketRef(raw);
  if (!ref) return null;
  const r = byRefStmt.get(ref) as TicketDbRow | undefined;
  return r ? mapRow(r) : null;
}

export function findTicketById(id: number): Ticket | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = byIdStmt.get(id) as TicketDbRow | undefined;
  return r ? mapRow(r) : null;
}

// The list matrix (status? × before?) mirrors feedback: statements are built on
// demand but every filter still arrives as a bind value.
const listStmts = new Map<string, ReturnType<typeof sqlite.prepare>>();
function listStmt(hasStatus: boolean, hasBefore: boolean) {
  const key = `${hasStatus}|${hasBefore}`;
  let stmt = listStmts.get(key);
  if (!stmt) {
    const where: string[] = [];
    if (hasStatus) where.push('status = @status');
    if (hasBefore) where.push('id < @before');
    stmt = sqlite.prepare(
      `SELECT * FROM lined_tickets${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT @limit`,
    );
    listStmts.set(key, stmt);
  }
  return stmt;
}

export function listTickets(opts: { limit?: number; beforeId?: number; status?: string }): Ticket[] {
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  const before = opts.beforeId && opts.beforeId > 0 ? opts.beforeId : 0;
  const status = opts.status && opts.status !== 'all' ? opts.status : '';
  const rows = listStmt(!!status, !!before).all({
    ...(status ? { status } : {}),
    ...(before ? { before } : {}),
    limit,
  }) as TicketDbRow[];
  return rows.map(mapRow);
}

const countsStmt = sqlite.prepare(`SELECT status, COUNT(*) AS n FROM lined_tickets GROUP BY status`);
export function ticketCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of countsStmt.all() as { status: string; n: number }[]) out[r.status] = r.n;
  return out;
}

// Store the staff reply and move the ticket to `answered`. Returns the updated
// ticket (null when the id is gone), so the caller can notify the player.
export function replyTicket(id: number, reply: string, by: string, now = Date.now()): Ticket | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = replyStmt.run({
    id,
    reply: encryptDbText(reply.slice(0, 4000)),
    by: by.slice(0, 32),
    now,
  });
  return r.changes > 0 ? findTicketById(id) : null;
}

export function setTicketStatus(id: number, status: TicketStatus, now = Date.now()): Ticket | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const r = statusStmt.run({ id, status, now });
  return r.changes > 0 ? findTicketById(id) : null;
}

// ── Pages ────────────────────────────────────────────────────────────────────
// Ticket pages carry player-written text, so they are never indexed and never
// cached: the reference code is the only access control.

const submitLimit = new RateLimiter(5, 10 * 60_000, 5000);

const when = (ts: number): string =>
  new Date(ts).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });

function ticketPage(p: Page): string {
  return render(p).replace(
    '<meta name="color-scheme" content="dark">',
    '<meta name="color-scheme" content="dark">\n<meta name="robots" content="noindex">',
  );
}

function sendTicketPage(res: Response, status: number, html: string): void {
  res
    .status(status)
    .setHeader('Cache-Control', 'no-store')
    .setHeader('X-Robots-Tag', 'noindex')
    .type('html')
    .send(html);
}

const backToSupport = '<p><a href="/support#ticket">← Back to support</a></p>';

function lookupPage(message?: string): string {
  return ticketPage({
    path: '/support/ticket',
    title: 'Check a ticket — Lined',
    description: 'Look up a Lined support ticket with its reference code.',
    heading: 'Check a ticket',
    styles: SUPPORT_CSS,
    body: `
<p class="lede">Enter the reference code you got when you opened the ticket. It looks like <b>AB12-CD34</b>.</p>
<form class="ticket-form" method="get" action="/support/ticket">
<label>Reference code<input name="ref" maxlength="20" required autocomplete="off" spellcheck="false" placeholder="AB12-CD34"></label>
<button type="submit" class="play ticket-send">Check ticket</button>
</form>
${message ? `<p class="note">${esc(message)}</p>` : ''}
${backToSupport}`,
  });
}

function notFoundPage(heading: string, message: string): string {
  return ticketPage({
    path: '/support/ticket',
    title: `${heading} — Lined`,
    description: message,
    heading,
    styles: SUPPORT_CSS,
    body: `<p class="lede">${esc(message)}</p>${backToSupport}`,
  });
}

function statusPage(t: Ticket): string {
  const cat = TICKET_CATEGORY_LABEL[t.category];
  const replied = t.reply.trim().length > 0;
  return ticketPage({
    path: '/support/ticket',
    title: `Ticket ${t.ref} — Lined support`,
    description: 'Your Lined support ticket and the staff reply.',
    heading: `Ticket ${t.ref}`,
    styles: SUPPORT_CSS,
    body: `
<p class="meta">${esc(cat)} · opened ${esc(when(t.createdAt))} UTC</p>
<div class="ticket-status" data-status="${t.status}">${esc(TICKET_STATUS_LABEL[t.status])}</div>
<h2>${esc(t.subject)}</h2>
<div class="ticket-text">${esc(t.body)}</div>
${
  replied
    ? `<div class="ticket-reply">
<div class="meta">Staff reply${t.replyBy ? ` · ${esc(t.replyBy)}` : ''} · ${esc(when(t.repliedAt))} UTC</div>
<div class="ticket-text">${esc(t.reply)}</div>
</div>`
    : '<p class="note">No reply yet. Staff read every ticket — this page updates when they answer it.</p>'
}
<p class="meta">Keep this link: it is the only way back to this ticket. Anyone with it can read the ticket, so don't share it.</p>
${backToSupport}`,
  });
}

function confirmationPage(ref: string, signedIn: boolean): string {
  return ticketPage({
    path: '/support/ticket',
    title: 'Ticket opened — Lined',
    description: 'Your support ticket is with staff.',
    heading: 'Ticket opened',
    styles: SUPPORT_CSS,
    body: `
<p class="lede">Your ticket is with staff. The reference code is:</p>
<div class="ticket-code">${esc(ref)}</div>
<p><a href="/support/ticket/${esc(ref)}">Open the ticket page →</a></p>
<p class="note">${
      signedIn
        ? 'Replies arrive on that page and in your in-game Inbox. Keep the link anyway — it works without signing in.'
        : 'Keep the link or the code — it is the only way back to this ticket. Sign in next time and replies also arrive in your in-game Inbox.'
    }</p>
${backToSupport}`,
  });
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function mountTicketPages(app: Express): void {
  // Lookup form: GET /support/ticket → a small form; with ?ref= it redirects to
  // the canonical ticket page so links are easy to share.
  app.get('/support/ticket', (req, res) => {
    const raw = typeof req.query.ref === 'string' ? req.query.ref : '';
    if (!raw.trim()) {
      sendTicketPage(res, 200, lookupPage());
      return;
    }
    const ref = normalizeTicketRef(raw);
    if (!ref) {
      sendTicketPage(res, 400, notFoundPage('Ticket not found', 'A reference code is 8 letters and numbers, like AB12-CD34.'));
      return;
    }
    res.redirect(303, `/support/ticket/${ref}`);
  });

  app.post('/support/ticket', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    // Cross-site form posts are rejected; a normal same-origin form (or a
    // client that sends no Origin at all) is fine. Nothing here is readable
    // cross-origin, so this is spam protection, not a data boundary.
    if (!allowedOrigin(req.headers.origin, req)) {
      sendTicketPage(res, 403, notFoundPage('Ticket not sent', 'That request came from another site. Open a ticket from the support page.'));
      return;
    }
    const ip = clientIp(req);
    if (!submitLimit.allow(ip)) {
      sendTicketPage(res, 429, notFoundPage('Too many tickets', 'You have opened several tickets recently. Wait a few minutes and try again.'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const category = str(body.category) as TicketCategory;
    const subject = str(body.subject);
    const details = str(body.details);
    const givenName = str(body.name);

    if (!(TICKET_CATEGORIES as readonly string[]).includes(category)) {
      sendTicketPage(res, 400, notFoundPage('Ticket not sent', 'Pick what the ticket is about and try again.'));
      return;
    }
    if (subject.length < 3) {
      sendTicketPage(res, 400, notFoundPage('Ticket not sent', 'Give the ticket a subject of at least 3 characters.'));
      return;
    }
    if (details.length < 10) {
      sendTicketPage(res, 400, notFoundPage('Ticket not sent', 'Add a little more detail (at least 10 characters) so staff can help.'));
      return;
    }
    if (details.length > 4000 || subject.length > 120) {
      sendTicketPage(res, 400, notFoundPage('Ticket not sent', 'That ticket is too long. Shorten it and try again.'));
      return;
    }

    // The account is authoritative when there is one; a typed name is only a
    // courtesy for guests (staff reply through the ticket page either way).
    const id = accountId(req);
    const username = id ? findUserById(id)?.username ?? '' : '';
    const created = createTicket({
      accountId: id,
      playerName: username || givenName,
      category,
      subject,
      body: details,
      ip,
      userAgent: (req.get('user-agent') ?? '').slice(0, 256),
    });
    if (!created) {
      sendTicketPage(res, 500, notFoundPage('Ticket not sent', 'Something went wrong saving the ticket. Try again in a moment.'));
      return;
    }
    sendTicketPage(res, 200, confirmationPage(created.ref, !!id));
  });

  // The ticket itself. The reference is the access token, so a wrong code is a
  // plain 404 and the page is never cached or indexed.
  app.get('/support/ticket/:ref', (req, res) => {
    const raw = typeof req.params.ref === 'string' ? req.params.ref : '';
    const ticket = findTicketByRef(raw);
    if (!ticket) {
      sendTicketPage(res, 404, notFoundPage('Ticket not found', 'No ticket matches that reference code. Check it and try again.'));
      return;
    }
    sendTicketPage(res, 200, statusPage(ticket));
  });
}
