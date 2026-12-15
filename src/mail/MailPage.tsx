// /mail — the staff mailbox. Only accounts with the staff flag (isAdmin) can
// open it; the server refuses every /api/mail call from anyone else.
//
// One address per account (`<local>@<domain>`), an Inbox and a Sent folder, and
// a composer. Mail to another staff account is delivered by the server at once; mail to
// the wider internet leaves through the same provider account mail uses, and
// says so plainly while that is not configured.
//
// Every call goes through `apiFetch`, so the split deployment routes it like any
// other /api call. Bodies are rendered as text, never as HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LoginModal, useAuth } from '../auth';
import { apiFetch } from '../backend';
import { DeckButton, Skeleton, TextButton } from '../deck';
import { Field } from '../panels/parts';
import './mail.css';

type Folder = 'inbox' | 'sent';

type AddressResponse = { address: string | null; domain: string };
type MailSummary = {
  id: number;
  folder: Folder;
  peer: string;
  subject: string;
  snippet: string;
  readAt: number | null;
  createdAt: number;
};
type MailListResponse = { domain: string; hasMore: boolean; messages: MailSummary[] };
type MailDetail = {
  id: number;
  folder: Folder;
  peer: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  readAt: number | null;
  createdAt: number;
  domain: string;
};
type SendResponse = { ok: boolean; external: boolean; delivered: boolean };

type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

const PAGE = 20;

// Every error code the server can answer with, said in one short line.
const SAY: Record<string, string> = {
  bad_address: 'That address is not valid. Use 3 to 32 letters, digits, dots, dashes or underscores.',
  reserved: 'That name is kept for the team. Pick another one.',
  taken: 'Somebody already has that address. Pick another one.',
  already_has_address: 'This account already has an address.',
  login_required: 'Sign in to use Lined Mail.',
  staff_only: 'Lined Mail is for staff accounts only.',
  banned: 'This account cannot send mail.',
  rate_limited: 'Too many messages for now. Wait a few minutes.',
  bad_id: 'That message is gone.',
  not_found: 'That message is gone.',
  empty_body: 'Write a message first.',
  no_address: 'Claim an address before you send.',
  send_failed: 'The mail service could not send it. Try again.',
  mail_not_configured: 'Sending outside Lined is not set up yet.',
  network: 'Network error. Try again.',
};

const say = (code: string | undefined): string => (code && SAY[code]) || 'That did not work. Try again.';

async function call<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  try {
    const res = await apiFetch(path, init);
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) return { ok: true, data: data as T };
    return { ok: false, status: res.status, error: data.error ?? `http_${res.status}` };
  } catch {
    return { ok: false, status: 0, error: 'network' };
  }
}

function when(at: number): string {
  const d = new Date(at);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function MailPage() {
  const auth = useAuth();
  const [loginOpen, setLoginOpen] = useState(false);

  const [address, setAddress] = useState<{ address: string; domain: string } | null | 'none'>(null);
  // Kept apart from `address` so the claim card can preview the domain before
  // this account owns a local part.
  const [domain, setDomain] = useState('');
  const [addressError, setAddressError] = useState('');
  const [claimLocal, setClaimLocal] = useState('');
  const [claimError, setClaimError] = useState('');
  const [claiming, setClaiming] = useState(false);

  const [folder, setFolder] = useState<Folder>('inbox');
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [listError, setListError] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [openId, setOpenId] = useState<number | null>(null);
  const [open, setOpen] = useState<MailDetail | null>(null);
  const [openError, setOpenError] = useState('');
  const [deleting, setDeleting] = useState(false);

  const [unread, setUnread] = useState(0);

  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [notice, setNotice] = useState('');

  // The first load runs once per account, and a folder switch reloads the list;
  // `live` keeps a slow answer from landing after the page is gone.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Mail is a staff tool: no data call runs for a player without the staff flag.
  const staff = !!auth.account?.isAdmin;

  // The address this account owns (or that it owns none yet).
  useEffect(() => {
    if (!auth.ready || !staff) return;
    let active = true;
    void call<AddressResponse>('/api/mail/address').then((r) => {
      if (!active) return;
      if (r.ok) {
        setDomain(r.data.domain);
        setAddress(r.data.address ? { address: r.data.address, domain: r.data.domain } : 'none');
        setAddressError('');
      } else {
        setAddressError(r.status === 401 ? '' : say(r.error));
        setAddress('none');
      }
    });
    return () => {
      active = false;
    };
  }, [auth.ready, staff]);

  const loadList = useCallback(
    async (which: Folder, more = false) => {
      setListLoading(true);
      setListError('');
      const before = more && messages.length ? messages[messages.length - 1].id : 0;
      const r = await call<MailListResponse>(
        `/api/mail/messages?folder=${which}&limit=${PAGE}${before ? `&before=${before}` : ''}`,
      );
      if (!live.current) return;
      setListLoading(false);
      setLoadedOnce(true);
      if (!r.ok) {
        setListError(say(r.error));
        return;
      }
      setMessages((current) => (more ? [...current, ...r.data.messages] : r.data.messages));
      setHasMore(r.data.hasMore);
    },
    [messages],
  );

  // Reload whenever the folder changes or an address is claimed.
  useEffect(() => {
    if (!address || address === 'none') return;
    setOpenId(null);
    setOpen(null);
    setLoadedOnce(false);
    setMessages([]);
    void loadList(folder);
    // `loadList` changes with the list; only the folder and address should reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder, address]);

  // The unread badge: on open, and every minute while the page is visible.
  const pullUnread = useCallback(async () => {
    const r = await call<{ unread: number }>('/api/mail/unread');
    if (live.current && r.ok) setUnread(r.data.unread);
  }, []);

  useEffect(() => {
    if (!address || address === 'none') return;
    void pullUnread();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void pullUnread();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [address, pullUnread]);

  const claim = async () => {
    if (claiming) return;
    const local = claimLocal.trim().toLowerCase();
    setClaimError('');
    if (!local) {
      setClaimError(say('bad_address'));
      return;
    }
    setClaiming(true);
    const r = await call<AddressResponse>('/api/mail/address', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ local }),
    });
    setClaiming(false);
    if (!r.ok) {
      setClaimError(say(r.error));
      return;
    }
    setDomain(r.data.domain);
    setAddress({ address: r.data.address ?? local, domain: r.data.domain });
    setClaimLocal('');
    setNotice('Address ready.');
  };

  const openMessage = async (id: number) => {
    setOpenId(id);
    setOpenError('');
    const r = await call<MailDetail>(`/api/mail/messages/${id}`);
    if (!live.current) return;
    if (!r.ok) {
      setOpen(null);
      setOpenError(say(r.error));
      return;
    }
    setOpen(r.data);
    // The server marked it read; mirror that on the row and the badge.
    if (r.data.readAt) {
      setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, readAt: r.data.readAt } : m)));
      setUnread((n) => Math.max(0, n - 1));
    }
  };

  const removeMessage = async () => {
    if (!open || deleting) return;
    setDeleting(true);
    const r = await call<{ ok: boolean }>(`/api/mail/messages/${open.id}`, { method: 'DELETE' });
    setDeleting(false);
    if (!r.ok) {
      setOpenError(say(r.error));
      return;
    }
    setMessages((ms) => ms.filter((m) => m.id !== open.id));
    setOpen(null);
    setOpenId(null);
    setNotice('Message deleted.');
  };

  const send = async () => {
    if (sending) return;
    setSendError('');
    setNotice('');
    if (!to.trim()) {
      setSendError(say('bad_address'));
      return;
    }
    if (!body.trim()) {
      setSendError(say('empty_body'));
      return;
    }
    setSending(true);
    const r = await call<SendResponse>('/api/mail/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: to.trim(), subject: subject.trim(), body }),
    });
    setSending(false);
    if (!r.ok) {
      setSendError(say(r.error));
      return;
    }
    const sentTo = to.trim();
    setTo('');
    setSubject('');
    setBody('');
    setNotice(`Sent to ${sentTo}.`);
    // The folder change reloads the list by itself; reload here only when we are
    // already looking at Sent.
    if (folder === 'sent') void loadList('sent');
    else setFolder('sent');
    void pullUnread();
  };

  const preview = `${claimLocal.trim().toLowerCase() || 'you'}@${domain || 'lineddots.win'}`;

  // ── Gate ─────────────────────────────────────────────────────────────────
  if (!auth.ready) {
    return (
      <div className='mail-root'>
        <div className='mail-wrap'>
          <Skeleton className='h-8 w-40' />
          <div className='mt-6'>
            <Skeleton className='h-24 w-full' />
          </div>
        </div>
      </div>
    );
  }

  if (!auth.account) {
    return (
      <div className='mail-root'>
        <div className='mail-wrap flex min-h-[60vh] flex-col items-start justify-center gap-4'>
          <h1 className='font-display text-[28px] uppercase tracking-[0.08em] text-white'>Lined Mail</h1>
          <p className='max-w-[46ch] font-sans text-[13px] leading-relaxed text-white/60'>
            The staff mailbox. Sign in with a staff account to claim your address, read what arrived
            and write to other staff.
          </p>
          <div className='flex items-center gap-4'>
            <DeckButton onClick={() => setLoginOpen(true)} solid accent='cyan' size='sm'>
              Sign in
            </DeckButton>
            <Link to='/' className='font-mono text-[11px] uppercase tracking-[0.16em] text-white/45 hover:text-white/85'>
              Back to Lined
            </Link>
          </div>
          {loginOpen && <LoginModal auth={auth} onClose={() => setLoginOpen(false)} initialMode='login' />}
        </div>
      </div>
    );
  }

  if (!auth.account.isAdmin) {
    return (
      <div className='mail-root'>
        <div className='mail-wrap flex min-h-[60vh] flex-col items-start justify-center gap-4'>
          <h1 className='font-display text-[28px] uppercase tracking-[0.08em] text-white'>Lined Mail</h1>
          <p className='max-w-[46ch] font-sans text-[13px] leading-relaxed text-white/60'>
            Lined Mail is for staff accounts only. This account does not have staff access.
          </p>
          <Link to='/' className='font-mono text-[11px] uppercase tracking-[0.16em] text-white/45 hover:text-white/85'>
            Back to Lined
          </Link>
        </div>
      </div>
    );
  }

  // ── Page ─────────────────────────────────────────────────────────────────
  return (
    <div className='mail-root'>
      <div className='mail-wrap'>
        <header className='mb-5 flex flex-wrap items-end justify-between gap-3'>
          <div>
            <p className='deck-label'>Lined</p>
            <h1 className='font-display text-[26px] uppercase tracking-[0.08em] text-white'>Mail</h1>
          </div>
          <div className='flex items-center gap-4'>
            {address && address !== 'none' && (
              <span className='mail-address border border-white/10 bg-black/40 px-3 py-1 text-[12px] text-cyan-200'>
                {address.address}@{address.domain}
              </span>
            )}
            <Link to='/' className='font-mono text-[11px] uppercase tracking-[0.16em] text-white/45 hover:text-white/85'>
              Back to Lined
            </Link>
          </div>
        </header>

        {addressError && (
          <p role='alert' className='mb-4 border border-rose-400/40 bg-rose-500/10 px-3 py-2 font-sans text-[12px] text-rose-100'>
            {addressError}
          </p>
        )}

        {notice && (
          <p role='status' aria-live='polite' className='mb-4 border border-emerald-400/40 bg-emerald-500/10 px-3 py-2 font-sans text-[12px] text-emerald-100'>
            {notice}
          </p>
        )}

        {address === null && (
          <div className='mail-panel p-4'>
            <Skeleton className='h-5 w-48' />
            <div className='mt-4'>
              <Skeleton className='h-20 w-full' />
            </div>
          </div>
        )}

        {address === 'none' && (
          <section className='mail-panel max-w-[520px] p-5'>
            <h2 className='font-display text-[18px] uppercase tracking-[0.08em] text-white'>Claim your address</h2>
            <p className='mt-2 mb-4 font-sans text-[12px] leading-relaxed text-white/60'>
              Pick the part before the @. It is yours on this account, and other players can write to it
              straight away.
            </p>
            <Field
              label='Address'
              hint='3 to 32 characters: letters, digits, dots, dashes or underscores.'
              error={claimError || null}
            >
              {(props) => (
                <input
                  {...props}
                  name='mail-local'
                  value={claimLocal}
                  onChange={(e) => setClaimLocal(e.target.value.toLowerCase().replace(/\s+/g, ''))}
                  placeholder='yourname'
                  autoComplete='off'
                  spellCheck={false}
                  maxLength={32}
                  className='deck-input'
                />
              )}
            </Field>
            <p className='mt-2 mail-address text-[12px] text-white/45'>Preview: {preview}</p>
            <p className='mt-1 font-sans text-[11px] text-white/35'>
              You can claim one address. Choose carefully.
            </p>
            <div className='mt-4'>
              <DeckButton onClick={() => void claim()} solid accent='emerald' size='sm' disabled={claiming}>
                {claiming ? 'Claiming' : 'Claim address'}
              </DeckButton>
            </div>
          </section>
        )}

        {address && address !== 'none' && (
          <div className='mail-grid'>
            {/* Folders */}
            <nav aria-label='Folders' className='mail-panel p-2'>
              <ul className='flex gap-1 md:flex-col'>
                {(['inbox', 'sent'] as const).map((f) => {
                  const active = folder === f;
                  return (
                    <li key={f} className='flex-1 md:flex-none'>
                      <button
                        type='button'
                        onClick={() => setFolder(f)}
                        aria-current={active ? 'true' : undefined}
                        className={`flex w-full items-center justify-between gap-2 border px-3 py-2 text-left font-mono text-[11px] uppercase tracking-[0.14em] transition ${
                          active
                            ? 'border-cyan-400/50 bg-cyan-500/10 text-cyan-100'
                            : 'border-transparent text-white/55 hover:bg-white/5 hover:text-white/85'
                        }`}
                      >
                        <span>{f}</span>
                        {f === 'inbox' && unread > 0 && (
                          <span className='border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-100'>
                            {unread > 99 ? '99+' : unread}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>

            {/* List */}
            <section className='mail-panel' aria-label={`${folder} messages`}>
              <div className='mail-scroll'>
                {!loadedOnce && (
                  <div className='flex flex-col gap-2 p-3'>
                    <Skeleton className='h-10 w-full' />
                    <Skeleton className='h-10 w-full' />
                    <Skeleton className='h-10 w-full' />
                  </div>
                )}

                {loadedOnce && listError && (
                  <p role='alert' className='p-3 font-sans text-[12px] text-rose-200'>
                    {listError}
                  </p>
                )}

                {loadedOnce && !listError && messages.length === 0 && (
                  <p className='p-4 font-sans text-[12px] leading-relaxed text-white/45'>
                    {folder === 'inbox' ? 'Nothing here yet.' : 'You have not sent anything yet.'}
                  </p>
                )}

                <ul role='list'>
                  {messages.map((m) => {
                    const isOpen = openId === m.id;
                    const isUnread = m.folder === 'inbox' && !m.readAt;
                    return (
                      <li key={m.id}>
                        <button
                          type='button'
                          onClick={() => void openMessage(m.id)}
                          aria-current={isOpen ? 'true' : undefined}
                          className={`mail-row ${isUnread ? 'mail-row-unread' : ''}`}
                        >
                          <span className='mt-1 h-1.5 w-1.5 shrink-0 rounded-full' style={{ background: isUnread ? '#fbbf24' : 'transparent' }} aria-hidden />
                          <span className='min-w-0 flex-1'>
                            <span className='flex items-baseline justify-between gap-2'>
                              <span className='mail-row-subject truncate font-sans text-[13px] text-white/80'>
                                {m.subject}
                              </span>
                              <span className='shrink-0 font-mono text-[10px] tabular-nums text-white/35'>
                                {when(m.createdAt)}
                              </span>
                            </span>
                            <span className='mt-0.5 block truncate font-mono text-[10px] uppercase tracking-[0.1em] text-white/40'>
                              {m.peer}
                            </span>
                            <span className='mt-1 block truncate font-sans text-[12px] text-white/45'>{m.snippet}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {hasMore && !listLoading && (
                  <div className='flex justify-center p-3'>
                    <TextButton onClick={() => void loadList(folder, true)}>Load older</TextButton>
                  </div>
                )}
                {listLoading && loadedOnce && (
                  <p className='p-3 text-center font-mono text-[10px] uppercase tracking-[0.16em] text-white/35'>
                    Loading
                  </p>
                )}
              </div>
            </section>

            {/* Reader + composer */}
            <div className='flex flex-col gap-3'>
              <section className='mail-panel p-4' aria-live='polite'>
                {openError && (
                  <p role='alert' className='mb-2 font-sans text-[12px] text-rose-200'>
                    {openError}
                  </p>
                )}
                {!open && !openError && (
                  <p className='font-sans text-[12px] leading-relaxed text-white/45'>Choose a message to read it.</p>
                )}
                {open && (
                  <>
                    <div className='flex items-start justify-between gap-3'>
                      <div className='min-w-0'>
                        <h2 className='break-words font-display text-[16px] uppercase tracking-[0.06em] text-white'>
                          {open.subject}
                        </h2>
                        <p className='mail-address mt-1 text-[11px] text-white/45'>
                          {open.from} to {open.to} · {when(open.createdAt)}
                        </p>
                      </div>
                      <TextButton onClick={() => void removeMessage()} disabled={deleting}>
                        {deleting ? 'Deleting' : 'Delete'}
                      </TextButton>
                    </div>
                    <div className='mt-3 border-t border-white/10 pt-3'>
                      <p className='mail-body'>{open.body}</p>
                    </div>
                  </>
                )}
              </section>

              <section className='mail-panel p-4'>
                <h2 className='deck-label mb-2'>New message</h2>
                <div className='flex flex-col gap-3'>
                  <Field label='To' hint='A player name, or a full address to send outside Lined.'>
                    {(props) => (
                      <input
                        {...props}
                        name='mail-to'
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        placeholder='player or name@example.com'
                        autoComplete='off'
                        spellCheck={false}
                        maxLength={200}
                        className='deck-input'
                      />
                    )}
                  </Field>
                  <Field label='Subject' optional>
                    {(props) => (
                      <input
                        {...props}
                        name='mail-subject'
                        value={subject}
                        onChange={(e) => setSubject(e.target.value)}
                        maxLength={200}
                        className='deck-input'
                      />
                    )}
                  </Field>
                  <Field label='Message'>
                    {(props) => (
                      <textarea
                        {...props}
                        name='mail-body'
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        rows={5}
                        maxLength={20_000}
                        className='deck-input resize-y'
                      />
                    )}
                  </Field>
                  {sendError && (
                    <p role='alert' className='font-sans text-[12px] text-rose-200'>
                      {sendError}
                    </p>
                  )}
                  <div className='flex items-center gap-3'>
                    <DeckButton onClick={() => void send()} solid accent='emerald' size='sm' disabled={sending}>
                      {sending ? 'Sending' : 'Send'}
                    </DeckButton>
                    <span className='font-sans text-[11px] text-white/35'>Messages to players arrive at once.</span>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
