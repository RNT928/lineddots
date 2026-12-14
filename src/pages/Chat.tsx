// /chat — the community's Discord-style text rooms.
//
// Servers on the far-left rail, their channels beside it, messages in the middle
// and who is online on the right. History comes from /api/chat over HTTP; the
// /ws/chat socket pushes new messages, typing and presence. Posting is HTTP so a
// dropped socket never loses a message, and the socket echo is de-duplicated by
// message id.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { chatApiFetch, chatServerUrl } from '../backend';
import { LoginModal, useAuth } from '../auth';
import './chat.css';

type Channel = { id: string; name: string; topic: string };
type Server = { id: string; name: string; ownerId: string; channels: Channel[]; mine?: boolean };
type Message = { id: number; channelId: string; userId: string; name: string; body: string; at: number };
type Online = { name: string; verified: boolean };
type Me = { username: string; isAdmin: boolean; isVerified: boolean };
type Connection = 'connecting' | 'live' | 'offline';

const PAGE = 50;

// ── Small formatters ────────────────────────────────────────────────────────

function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return `hsl(${h} 62% 62%)`;
}

function initials(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function dayStart(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function dayLabel(at: number): string {
  const today = dayStart(Date.now());
  const day = dayStart(at);
  if (day === today) return 'Today';
  if (day === today - 86_400_000) return 'Yesterday';
  return new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function serverInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  return name.trim().slice(0, 2).toUpperCase();
}

// Discord's inline styles only: **bold**, *italic*, `code`, bare links. The
// message body keeps its newlines through `white-space: pre-wrap`, so this is
// the whole renderer.
function renderBody(body: string) {
  const parts = body.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|https?:\/\/[^\s<>]+)/g);
  return parts.map((part, i) => {
    if (!part) return null;
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^\*[^*]+\*$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    if (/^https?:\/\//.test(part))
      return (
        <a key={i} href={part} target='_blank' rel='noreferrer'>
          {part}
        </a>
      );
    return part;
  });
}

// ── Pieces ──────────────────────────────────────────────────────────────────

function Avatar({ name, size }: { name: string; size?: 'sm' | 'xs' }) {
  return (
    <span
      className={`chat-avatar${size ? ` ${size}` : ''}`}
      style={{ background: avatarColor(name) }}
      aria-hidden='true'
    >
      {initials(name)}
    </span>
  );
}

function VerifiedBadge({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <span className='chat-badge' title='Verified player' aria-label='Verified player'>
      ✓
    </span>
  );
}

function MessageRow({ message, grouped, showDay }: { message: Message; grouped: boolean; showDay: boolean }) {
  return (
    <>
      {showDay && <div className='chat-day'>{dayLabel(message.at)}</div>}
      <div className='chat-msg' data-grouped={grouped}>
        {grouped ? (
          <span className='chat-msg-gutter'>{timeOf(message.at)}</span>
        ) : (
          <Avatar name={message.name} />
        )}
        <div className='chat-msg-body'>
          {!grouped && (
            <div className='chat-msg-head'>
              <span className='chat-msg-name'>{message.name}</span>
              <span className='chat-msg-time'>{timeOf(message.at)}</span>
            </div>
          )}
          <div className='chat-msg-text'>{renderBody(message.body)}</div>
        </div>
      </div>
    </>
  );
}

function NameDialog({
  title,
  hint,
  placeholder,
  value,
  onChange,
  onClose,
  onSubmit,
  busy,
  error,
  cta,
}: {
  title: string;
  hint: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
  busy: boolean;
  error: string;
  cta: string;
}) {
  return (
    <div className='chat-modal-backdrop' role='presentation' onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className='chat-modal'
        role='dialog'
        aria-modal='true'
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onSubmit();
        }}
      >
        <h2>{title}</h2>
        <p>{hint}</p>
        <input
          autoFocus
          value={value}
          maxLength={32}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        {error && <p className='chat-error' style={{ margin: '8px 0 0' }}>{error}</p>}
        <div className='chat-modal-actions'>
          <button type='button' onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type='submit' className='primary' disabled={busy || !value.trim()}>
            {busy ? 'Working…' : cta}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function Chat() {
  const auth = useAuth();
  const [boot, setBoot] = useState<{ servers: Server[]; me: Me | null } | null>(null);
  const [bootError, setBootError] = useState('');
  const [serverId, setServerId] = useState('');
  const [channelId, setChannelId] = useState('');
  // One channel's history at a time, tagged with the channel it belongs to so a
  // switch never flashes the previous channel's messages.
  const [history, setHistory] = useState<{ channel: string; messages: Message[]; hasMore: boolean }>({
    channel: '',
    messages: [],
    hasMore: false,
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [online, setOnline] = useState<Online[]>([]);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<Connection>('connecting');
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState('');
  const [dialog, setDialog] = useState<null | 'server' | 'channel'>(null);
  const [dialogValue, setDialogValue] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [dialogBusy, setDialogBusy] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [reload, setReload] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const channelRef = useRef('');
  const atBottomRef = useRef(true);
  const lastTypingRef = useRef(0);

  const servers = boot?.servers ?? [];
  const server = servers.find((s) => s.id === serverId) ?? servers[0];
  const channel = server?.channels.find((c) => c.id === channelId) ?? server?.channels[0];
  const loaded = !!channel && history.channel === channel.id;
  const messages = loaded ? history.messages : [];
  const hasMore = loaded && history.hasMore;

  // Keep the socket's subscription and the page on the same channel.
  useEffect(() => {
    channelRef.current = channel?.id ?? '';
  }, [channel?.id]);

  // ── Bootstrap ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!auth.ready || !auth.account) return;
    let live = true;
    chatApiFetch('/api/chat/bootstrap')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { servers: Server[]; me: Me | null }) => {
        if (!live) return;
        setBoot(data);
        const flat = data.servers.flatMap((s) => s.channels.map((c) => ({ server: s.id, channel: c.id })));
        let saved = '';
        try {
          saved = localStorage.getItem('lined.chat.channel') ?? '';
        } catch {
          /* private mode */
        }
        const pick =
          flat.find((x) => x.channel === saved) ??
          flat.find((x) => x.channel === 'ch_general') ??
          flat[0];
        if (pick) {
          setServerId(pick.server);
          setChannelId(pick.channel);
        }
      })
      .catch(() => {
        if (live) setBootError('Could not load the channels. Check your connection and retry.');
      });
    return () => {
      live = false;
    };
  }, [auth.ready, auth.account, reload]);

  // ── Live socket ───────────────────────────────────────────────────────────
  const addMessages = useCallback((incoming: Message[]) => {
    setHistory((prev) => {
      if (prev.channel !== channelRef.current) return prev; // its history is still loading
      const seen = new Set(prev.messages.map((m) => m.id));
      const add = incoming.filter((m) => m.channelId === prev.channel && !seen.has(m.id));
      if (!add.length) return prev;
      return { ...prev, messages: [...prev.messages, ...add].sort((a, b) => a.id - b.id) };
    });
  }, []);

  useEffect(() => {
    if (!auth.account) return;
    let closed = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      setStatus('connecting');
      const ws = new WebSocket(chatServerUrl());
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setStatus('live');
        if (channelRef.current) ws.send(JSON.stringify({ t: 'sub', channel: channelRef.current }));
      };
      ws.onmessage = (ev) => {
        let data: { t?: string; message?: Message; online?: Online[]; name?: string };
        try {
          data = JSON.parse(String(ev.data)) as typeof data;
        } catch {
          return;
        }
        if (data.t === 'msg' && data.message) addMessages([data.message]);
        else if (data.t === 'presence' && Array.isArray(data.online)) setOnline(data.online);
        else if (data.t === 'typing' && typeof data.name === 'string') {
          const name = data.name;
          setTyping((prev) => ({ ...prev, [name]: Date.now() + 4000 }));
        }
      };
      ws.onclose = () => {
        wsRef.current = null;
        if (closed) return;
        setStatus('offline');
        timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
      };
      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [auth.account, addMessages]);

  // Expire typing hints that were never followed by a message.
  useEffect(() => {
    const t = setInterval(() => {
      setTyping((prev) => {
        const now = Date.now();
        const next: Record<string, number> = {};
        let changed = false;
        for (const [name, until] of Object.entries(prev)) {
          if (until > now) next[name] = until;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // ── Channel switch: subscribe + load history ──────────────────────────────
  useEffect(() => {
    const id = channel?.id ?? '';
    if (!id) return;
    try {
      localStorage.setItem('lined.chat.channel', id);
    } catch {
      /* private mode */
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'sub', channel: id }));

    let live = true;
    atBottomRef.current = true;
    chatApiFetch(`/api/chat/channels/${id}/messages`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { messages: Message[] }) => {
        if (!live) return;
        setTyping({});
        setSendError('');
        setHistory({ channel: id, messages: data.messages, hasMore: data.messages.length >= PAGE });
      })
      .catch(() => {
        if (!live) return;
        setHistory({ channel: id, messages: [], hasMore: false });
        setSendError('Could not load this channel’s history.');
      });
    return () => {
      live = false;
    };
  }, [channel?.id]);

  // Stick to the bottom unless the reader has scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !atBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [history.messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const loadOlder = async () => {
    if (!channel || !messages.length || loadingOlder) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const before = messages[0].id;
    const prevHeight = el?.scrollHeight ?? 0;
    try {
      const r = await chatApiFetch(`/api/chat/channels/${channel.id}/messages?before=${before}`);
      if (!r.ok) throw new Error(String(r.status));
      const data = (await r.json()) as { messages: Message[] };
      setHistory((prev) =>
        prev.channel === channel.id
          ? {
              channel: prev.channel,
              messages: [...data.messages, ...prev.messages],
              hasMore: data.messages.length >= PAGE,
            }
          : prev,
      );
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch {
      setSendError('Could not load older messages.');
    } finally {
      setLoadingOlder(false);
    }
  };

  // ── Composer ──────────────────────────────────────────────────────────────
  const onDraft = (value: string, el: HTMLTextAreaElement) => {
    setDraft(value);
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, el.scrollHeight)}px`;
    const ws = wsRef.current;
    if (!value.trim() || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastTypingRef.current < 2500) return;
    lastTypingRef.current = Date.now();
    ws.send(JSON.stringify({ t: 'typing', channel: channelRef.current }));
  };

  const send = async () => {
    const body = draft.trim();
    if (!body || !channel) return;
    setDraft('');
    setSendError('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    try {
      const r = await chatApiFetch(`/api/chat/channels/${channel.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (!r.ok) {
        const data = (await r.json().catch(() => ({}))) as { error?: string };
        setDraft(body);
        setSendError(
          data.error === 'rate_limited'
            ? 'Too many messages — give it a few seconds.'
            : 'That message did not send. Try again.',
        );
        return;
      }
      const data = (await r.json()) as { message: Message };
      atBottomRef.current = true;
      addMessages([data.message]);
    } catch {
      setDraft(body);
      setSendError('Network error — the message did not send.');
    }
  };

  // ── Create server / channel ───────────────────────────────────────────────
  const openDialog = (kind: 'server' | 'channel') => {
    setDialog(kind);
    setDialogValue('');
    setDialogError('');
  };

  const submitDialog = async () => {
    const name = dialogValue.trim();
    if (!name || !dialog) return;
    setDialogBusy(true);
    setDialogError('');
    try {
      const path =
        dialog === 'server' ? '/api/chat/servers' : `/api/chat/servers/${server?.id ?? ''}/channels`;
      const r = await chatApiFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = (await r.json().catch(() => ({}))) as {
        server?: Server;
        channel?: Channel;
        error?: string;
      };
      if (!r.ok) {
        setDialogError(
          data.error === 'forbidden'
            ? 'Only the server’s owner can add channels.'
            : data.error === 'rate_limited'
              ? 'Slow down — try again later.'
              : data.error === 'taken'
                ? 'That channel already exists.'
                : 'Use 2–32 characters, letters and numbers.',
        );
        return;
      }
      if (data.server) {
        setBoot((b) =>
          b ? { ...b, servers: [...b.servers, { ...data.server!, mine: true }] } : b,
        );
        setServerId(data.server.id);
        setChannelId(data.server.channels[0]?.id ?? '');
      } else if (data.channel && server) {
        setBoot((b) =>
          b
            ? {
                ...b,
                servers: b.servers.map((s) =>
                  s.id === server.id ? { ...s, channels: [...s.channels, data.channel!] } : s,
                ),
              }
            : b,
        );
        setChannelId(data.channel.id);
      }
      setDialog(null);
      setDialogValue('');
    } catch {
      setDialogError('Network error — try again.');
    } finally {
      setDialogBusy(false);
    }
  };

  // ── Gate: chat is for signed-in accounts ──────────────────────────────────
  if (!auth.ready) {
    return (
      <div className='chat-root'>
        <div className='chat-gate'>
          <h1>Community</h1>
          <p>Loading…</p>
        </div>
      </div>
    );
  }

  if (!auth.account) {
    return (
      <div className='chat-root'>
        <div className='chat-gate'>
          <h1>Community</h1>
          <p>
            Text rooms for Lined players. Sign in to read and post — an account is also what keeps
            your stats, levels and cosmetics.
          </p>
          <button type='button' onClick={() => setLoginOpen(true)}>
            Sign in
          </button>
          <Link to='/'>← Back to Lined</Link>
        </div>
        {loginOpen && <LoginModal auth={auth} onClose={() => setLoginOpen(false)} initialMode='login' />}
      </div>
    );
  }

  const typingNames = Object.keys(typing).filter((name) => name !== auth.account?.username);

  return (
    <div className='chat-root'>
      {/* ── Server rail ─────────────────────────────────────────────── */}
      <nav className='chat-rail' aria-label='Servers'>
        <Link to='/' className='chat-home' title='Back to Lined' aria-label='Back to Lined'>
          <svg viewBox='0 0 32 32' width='24' height='24' aria-hidden='true'>
            <g fill='none' stroke='currentColor' strokeWidth='2.88' strokeLinecap='round'>
              <line x1='4.63' y1='18.54' x2='17.16' y2='7.03' />
              <line x1='7.01' y1='21.41' x2='19.86' y2='9.74' />
              <line x1='11.57' y1='24.97' x2='24.26' y2='13.29' />
            </g>
            <circle cx='26.47' cy='10.58' r='1.96' fill='currentColor' />
            <circle cx='26.3' cy='17.86' r='1.96' fill='currentColor' />
          </svg>
        </Link>
        <span className='chat-rail-sep' aria-hidden='true' />
        {servers.map((s) => (
          <button
            key={s.id}
            type='button'
            className='chat-server'
            data-active={s.id === server?.id}
            title={s.name}
            aria-label={s.name}
            onClick={() => {
              setServerId(s.id);
              setChannelId(s.channels[0]?.id ?? '');
            }}
          >
            {serverInitials(s.name)}
          </button>
        ))}
        <button
          type='button'
          className='chat-server-add'
          title='Create a server'
          aria-label='Create a server'
          onClick={() => openDialog('server')}
        >
          +
        </button>
        <span className='chat-rail-label'>Servers</span>
      </nav>

      {/* ── Channels ────────────────────────────────────────────────── */}
      <aside className='chat-side'>
        <header className='chat-side-head'>
          <span className='chat-side-title'>{server?.name ?? 'Community'}</span>
          <span className='chat-side-sub'>
            {server ? `${server.channels.length} ${server.channels.length === 1 ? 'channel' : 'channels'}` : 'No server yet'}
          </span>
        </header>
        <div className='chat-channels'>
          <div className='chat-group'>
            <span>Text channels</span>
            {server?.mine && (
              <button
                type='button'
                className='chat-group-action'
                title='Add a channel'
                aria-label='Add a channel'
                onClick={() => openDialog('channel')}
              >
                +
              </button>
            )}
          </div>
          {server?.channels.map((c) => (
            <button
              key={c.id}
              type='button'
              className='chat-channel'
              data-active={c.id === channel?.id}
              onClick={() => setChannelId(c.id)}
            >
              {c.name}
            </button>
          ))}
          {server && !server.channels.length && <p className='chat-channel-empty'>No channels yet.</p>}
        </div>
        <div className='chat-me'>
          <Avatar name={auth.account.username} size='xs' />
          <span className='chat-me-name'>
            {auth.account.username} <VerifiedBadge shown={auth.account.isVerified} />
          </span>
          <Link to='/play'>Play</Link>
        </div>
      </aside>

      {/* ── Messages ────────────────────────────────────────────────── */}
      <main className='chat-main'>
        <header className='chat-main-head'>
          <span className='chat-hash' aria-hidden='true'>
            #
          </span>
          <div>
            <h1>{channel?.name ?? 'community'}</h1>
            {channel?.topic && <p>{channel.topic}</p>}
          </div>
          <span className='chat-conn' data-state={status}>
            {status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting' : 'Reconnecting'}
          </span>
        </header>

        {bootError ? (
          <div className='chat-empty'>
            <strong>Could not load the chat</strong>
            <span>{bootError}</span>
            <button
              type='button'
              className='chat-more'
              onClick={() => {
                setBootError('');
                setReload((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <div className='chat-scroll' ref={scrollRef} onScroll={onScroll}>
              {hasMore && (
                <button type='button' className='chat-more' onClick={() => void loadOlder()} disabled={loadingOlder}>
                  {loadingOlder ? 'Loading…' : 'Load older messages'}
                </button>
              )}
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const newDay = !prev || dayStart(prev.at) !== dayStart(m.at);
                const grouped =
                  !newDay && !!prev && prev.userId === m.userId && m.at - prev.at < 5 * 60_000;
                return <MessageRow key={m.id} message={m} grouped={grouped} showDay={newDay} />;
              })}
              {!messages.length && (
                <div className='chat-empty'>
                  <strong># {channel?.name ?? 'general'}</strong>
                  <span>{loaded ? 'This is the start of the channel. Say something.' : 'Loading messages…'}</span>
                </div>
              )}
            </div>

            <div className='chat-typing' aria-live='polite'>
              {typingNames.length > 0 &&
                `${typingNames.slice(0, 3).join(', ')} ${typingNames.length === 1 ? 'is' : 'are'} typing…`}
            </div>
            <div className='chat-composer'>
              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                maxLength={2000}
                placeholder={`Message #${channel?.name ?? 'general'}`}
                aria-label={`Message #${channel?.name ?? 'general'}`}
                onChange={(e) => onDraft(e.target.value, e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button type='button' onClick={() => void send()} disabled={!draft.trim()}>
                Send
              </button>
            </div>
            {sendError && <p className='chat-error'>{sendError}</p>}
          </>
        )}
      </main>

      {/* ── Online ──────────────────────────────────────────────────── */}
      <aside className='chat-members' aria-label='Online members'>
        <div className='chat-group'>
          <span>Online — {online.length}</span>
        </div>
        {online.map((u) => (
          <div key={u.name} className='chat-member'>
            <Avatar name={u.name} size='xs' />
            <span>{u.name}</span>
            <VerifiedBadge shown={u.verified} />
          </div>
        ))}
        {!online.length && <p className='chat-channel-empty'>Nobody else is here right now.</p>}
      </aside>

      {dialog && (
        <NameDialog
          title={dialog === 'server' ? 'Create a server' : 'Create a channel'}
          hint={
            dialog === 'server'
              ? 'Your server starts with a #general channel. Everyone signed in can see it.'
              : 'Names become lowercase-with-dashes, like Discord.'
          }
          placeholder={dialog === 'server' ? 'Squad name' : 'new-channel'}
          value={dialogValue}
          onChange={setDialogValue}
          onClose={() => setDialog(null)}
          onSubmit={() => void submitDialog()}
          busy={dialogBusy}
          error={dialogError}
          cta={dialog === 'server' ? 'Create server' : 'Create channel'}
        />
      )}
    </div>
  );
}
