// Staff mailboxes: claim an address, receive, read, send, delete. Only staff
// (accounts with the staff flag, is_admin) can use the mailbox; every route
// below runs staffGate first.
//
// A player owns one address, `<local>@lineddots.win`. Mail can arrive from
// another player (delivered here, no network), from the team (through the
// inbound webhook at the bottom of this file, which a provider calls once its
// MX route points at us), and a player can send out to the wider internet
// through the same Resend path account mail uses.
//
// Every read is scoped by owner: `getMail(id)` and `deleteMail(id)` take the
// account from the session, never from the body, so one player cannot touch
// another player's folder. Body and subject are stored as text and rendered as
// text by the client; nothing here builds HTML from user input.

import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { accountId } from '../../auth';
import {
  createMailAddress,
  deleteMail,
  findUserById,
  getMail,
  insertMail,
  listMail,
  logEvent,
  mailAddressFor,
  mailUserIdFor,
  markMailRead,
  unreadMailCount,
} from '../../db';
import { MAIL_DOMAIN, mailConfigured, normalizeEmail, sendMail } from '../../mail';
import { clientIp, RateLimiter } from '../../security';

export const mailboxRouter = Router();

// Name the team keeps for itself, and the ones a mail system must never hand to
// a player: bounces, abuse reports and password resets go to some of these.
const RESERVED = new Set([
  'abuse',
  'admin',
  'administrator',
  'billing',
  'contact',
  'hello',
  'help',
  'hostmaster',
  'info',
  'legal',
  'lined',
  'mail',
  'mailer-daemon',
  'no-reply',
  'noreply',
  'postmaster',
  'privacy',
  'root',
  'sales',
  'security',
  'support',
  'system',
  'team',
  'webmaster',
]);

const LOCAL_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

// A local part this service will accept, or a reason it will not.
function normalizeLocal(raw: unknown): { local: string } | { error: 'bad_address' | 'reserved' } {
  if (typeof raw !== 'string') return { error: 'bad_address' };
  const local = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!LOCAL_RE.test(local) || local.includes('..')) return { error: 'bad_address' };
  if (RESERVED.has(local)) return { error: 'reserved' };
  return { local };
}

const body = (req: { body?: unknown }): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

type Staff = { id: string; user: NonNullable<ReturnType<typeof findUserById>> };

// Mail is a staff tool. A guest answers 401 so the page can offer Sign in; a
// signed-in account without the staff flag answers 403 staff_only. The inbound
// webhook has its own secret check and does not use this gate.
function staffGate(req: Request, res: Response): Staff | null {
  const id = accountId(req);
  const user = id ? findUserById(id) : undefined;
  if (!id || !user) {
    res.status(401).json({ error: 'login_required' });
    return null;
  }
  if (user.isBanned) {
    res.status(403).json({ error: 'banned' });
    return null;
  }
  if (!user.isAdmin) {
    res.status(403).json({ error: 'staff_only' });
    return null;
  }
  return { id, user };
}

// A full address is either a local part on our domain or a real internet
// address. The local part is matched case-insensitively.
type Target = { kind: 'local'; local: string; userId: string } | { kind: 'external'; address: string };

function resolveTarget(raw: unknown): Target | { error: 'bad_address' } {
  if (typeof raw !== 'string') return { error: 'bad_address' };
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 200) return { error: 'bad_address' };
  const at = value.lastIndexOf('@');
  if (at === -1) {
    // Bare local part: only on our own domain, which is what the client sends.
    const local = value;
    if (!LOCAL_RE.test(local)) return { error: 'bad_address' };
    const userId = mailUserIdFor(local);
    return userId ? { kind: 'local', local, userId } : { error: 'bad_address' };
  }
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (domain === MAIL_DOMAIN) {
    const userId = mailUserIdFor(local);
    return userId ? { kind: 'local', local, userId } : { error: 'bad_address' };
  }
  const address = normalizeEmail(value);
  return address ? { kind: 'external', address } : { error: 'bad_address' };
}

const subjectText = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '';
const bodyText = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').slice(0, 20_000) : '';

// Sends are the expensive call and a way to bother strangers, so they are capped
// per account. Reads only cost a query.
const sendsPerUser = new RateLimiter(30, 10 * 60_000);
const sendsPerIp = new RateLimiter(60, 10 * 60_000);

// The address this account owns, or null before it claims one.
mailboxRouter.get('/mail/address', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  const owned = mailAddressFor(staff.id);
  res.json({ address: owned?.address ?? null, domain: MAIL_DOMAIN });
});

// Claim an address. One per account: a second call is refused, not renamed, so
// a message a player already gave out keeps working.
mailboxRouter.post('/mail/address', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  const { id, user } = staff;
  if (mailAddressFor(id)) {
    res.status(409).json({ error: 'already_has_address' });
    return;
  }
  const wanted = normalizeLocal(body(req).local);
  if ('error' in wanted) {
    res.status(400).json({ error: wanted.error });
    return;
  }
  if (mailUserIdFor(wanted.local)) {
    res.status(409).json({ error: 'taken' });
    return;
  }
  if (!createMailAddress(id, wanted.local)) {
    res.status(409).json({ error: 'taken' });
    return;
  }
  logEvent({ event: 'mail.address', actorId: id, actorName: user.username, detail: { local: wanted.local }, ip: clientIp(req) });
  res.json({ address: wanted.local, domain: MAIL_DOMAIN });
});

mailboxRouter.get('/mail/messages', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  const id = staff.id;
  const folder = req.query.folder === 'sent' ? 'sent' : 'inbox';
  const before = Number(req.query.before ?? 0) || 0;
  const limit = Number(req.query.limit ?? 20) || 20;
  const rows = listMail(id, folder, { before, limit });
  res.json({
    domain: MAIL_DOMAIN,
    hasMore: rows.length === Math.min(Math.max(limit, 1), 50),
    messages: rows.map((m) => ({
      id: m.id,
      folder: m.folder,
      peer: m.peer,
      subject: m.subject,
      snippet: m.body.replace(/\s+/g, ' ').slice(0, 120),
      readAt: m.readAt,
      createdAt: m.createdAt,
    })),
  });
});

mailboxRouter.get('/mail/unread', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  res.json({ unread: unreadMailCount(staff.id) });
});

// One message, with its body. Opening an inbox message marks it read.
mailboxRouter.get('/mail/messages/:id', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  const id = staff.id;
  const mailId = Number(req.params.id);
  if (!Number.isInteger(mailId) || mailId <= 0) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  const mail = getMail(id, mailId);
  if (!mail) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (mail.folder === 'inbox' && mail.readAt === null) {
    markMailRead(id, mailId);
    mail.readAt = Date.now();
  }
  res.json({
    id: mail.id,
    folder: mail.folder,
    peer: mail.peer,
    from: mail.fromAddr,
    to: mail.toAddr,
    subject: mail.subject,
    body: mail.body,
    readAt: mail.readAt,
    createdAt: mail.createdAt,
    domain: MAIL_DOMAIN,
  });
});

mailboxRouter.delete('/mail/messages/:id', (req, res) => {
  const staff = staffGate(req, res);
  if (!staff) return;
  const id = staff.id;
  const mailId = Number(req.params.id);
  if (!Number.isInteger(mailId) || mailId <= 0) {
    res.status(400).json({ error: 'bad_id' });
    return;
  }
  if (!deleteMail(id, mailId)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ ok: true });
});

// Send. To another player the message lands in their inbox at once, with a copy
// in the sender's sent folder. To the internet it goes out through the same
// provider account mail uses, and answers 503 while that is not configured.
mailboxRouter.post('/mail/send', async (req, res, next) => {
  try {
    const staff = staffGate(req, res);
    if (!staff) return;
    const { id, user } = staff;
    const mine = mailAddressFor(id);
    if (!mine) {
      res.status(400).json({ error: 'no_address' });
      return;
    }
    const ip = clientIp(req);
    if (!sendsPerUser.allow(id) || !sendsPerIp.allow(ip)) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const target = resolveTarget(body(req).to);
    if ('error' in target) {
      res.status(400).json({ error: target.error });
      return;
    }
    const subject = subjectText(body(req).subject) || '(no subject)';
    const text = bodyText(body(req).body);
    if (!text.trim()) {
      res.status(400).json({ error: 'empty_body' });
      return;
    }
    const from = `${mine.address}@${MAIL_DOMAIN}`;

    if (target.kind === 'local') {
      insertMail({
        ownerId: id,
        folder: 'sent',
        peer: `${target.local}@${MAIL_DOMAIN}`,
        fromAddr: from,
        toAddr: `${target.local}@${MAIL_DOMAIN}`,
        subject,
        body: text,
      });
      const delivered = insertMail({
        ownerId: target.userId,
        folder: 'inbox',
        peer: from,
        fromAddr: from,
        toAddr: `${target.local}@${MAIL_DOMAIN}`,
        subject,
        body: text,
      });
      logEvent({
        event: 'mail.send',
        actorId: id,
        actorName: user.username,
        detail: { to: `${target.local}@${MAIL_DOMAIN}`, local: true, delivered },
        ip,
      });
      res.json({ ok: true, external: false, delivered: true });
      return;
    }

    if (!mailConfigured()) {
      res.status(503).json({ error: 'mail_not_configured' });
      return;
    }
    const sent = await sendMail({
      to: target.address,
      subject,
      text,
      html: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p><p style="color:#8b93a7;font-size:12px">From ${escapeHtml(from)} via Lined</p>`,
    });
    if (!sent.ok) {
      res.status(502).json({ error: 'send_failed' });
      return;
    }
    insertMail({
      ownerId: id,
      folder: 'sent',
      peer: target.address,
      fromAddr: from,
      toAddr: target.address,
      subject,
      body: text,
    });
    logEvent({ event: 'mail.send', actorId: id, actorName: user.username, detail: { to: target.address, local: false }, ip });
    res.json({ ok: true, external: true, delivered: true });
  } catch (err) {
    next(err);
  }
});

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Inbound mail, called by the provider that owns the MX record.
//
// A provider hands over a parsed message as JSON with at least `to`, `from` and
// `text`; the header carries the shared secret. Without a secret set the route
// is off, so an unconfigured deployment has no writable endpoint. Mail for an
// address nobody claimed is accepted and dropped, which is what an SMTP server
// does and keeps a sender from probing for live addresses.
function authorisedInbound(header: string | undefined): boolean {
  const secret = (process.env.MAIL_INBOUND_SECRET ?? '').trim();
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

mailboxRouter.post('/mail/inbound', (req, res) => {
  const secret = (process.env.MAIL_INBOUND_SECRET ?? '').trim();
  if (!secret) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const header = req.get('x-lined-mail-secret');
  if (!authorisedInbound(header)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const raw = body(req);
  const toRaw = typeof raw.to === 'string' ? raw.to : Array.isArray(raw.to) ? String(raw.to[0] ?? '') : '';
  const from = typeof raw.from === 'string' ? raw.from.trim().toLowerCase().slice(0, 200) : '';
  const target = resolveTarget(toRaw);
  if (!from || 'error' in target || target.kind !== 'local') {
    res.json({ ok: true, delivered: false });
    return;
  }
  const subject = subjectText(raw.subject) || '(no subject)';
  const text = bodyText(raw.text ?? raw.body ?? '');
  const id = insertMail({
    ownerId: target.userId,
    folder: 'inbox',
    peer: from,
    fromAddr: from,
    toAddr: `${target.local}@${MAIL_DOMAIN}`,
    subject,
    body: text,
  });
  logEvent({ event: 'mail.inbound', actorId: target.userId, actorName: '', detail: { from, id }, ip: clientIp(req) });
  res.json({ ok: true, delivered: true, id });
});
