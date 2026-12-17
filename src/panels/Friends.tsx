// Friends, party invites and the "join a friend's lobby" flow. The social dock
// hosts the full panel; the lobby shows invites as a toast, and the
// waiting-for-opponents card (inside a private lobby) can invite online friends.
// All state is server-owned; these components only read and act on it.

import { useCallback, useEffect, useRef, useState } from 'react';
import { DeckButton } from '../deck';
import { Avatar } from '../lobby/ServerBrowser';
import { IconCheck, IconUsers } from '../lobby/shared';
import { errText, fetchFriends, postFriend, type FriendsData, type PartyInvite } from './friends-api';
import './panels.css';

const EMPTY: FriendsData = { friends: [], incoming: [], outgoing: [], invites: [] };

// ── The social dock's Friends tab ───────────────────────────────────────────
export function FriendsPanel({
  signedIn,
  data,
  loading,
  onLogin,
  onChanged,
  onJoin,
  onSpectate,
}: {
  signedIn: boolean;
  data: FriendsData | null;
  loading: boolean;
  onLogin: () => void;
  onChanged: () => void;
  onJoin: (roomId: string, mapId: string) => void;
  onSpectate: (roomId: string, mapId: string) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  if (!signedIn) {
    return (
      <div className='deck-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-5 text-center'>
        <div className='m-auto flex flex-col items-center gap-3 py-6'>
          <span className='lb-state-icon'>
            <IconUsers size={20} />
          </span>
          <div className='font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-white/80'>
            Friends need an account
          </div>
          <p className='max-w-[16rem] font-sans text-[12px] leading-relaxed text-white/50'>
            Create a free account to add friends, join their lobbies and see who’s on.
          </p>
          <DeckButton onClick={onLogin} solid accent='emerald' size='sm' center>
            Create account / Log in
          </DeckButton>
        </div>
      </div>
    );
  }

  const d = data ?? EMPTY;
  const act = async (key: string, path: string, body: object, okText?: string) => {
    if (busy) return;
    setBusy(key);
    setNote(null);
    const err = await postFriend(path, body);
    setBusy('');
    if (err) setNote({ tone: 'err', text: errText(err) });
    else if (okText) setNote({ tone: 'ok', text: okText });
    onChanged();
  };

  const add = async () => {
    const n = name.trim();
    if (!n) return;
    setBusy('add');
    setNote(null);
    const err = await postFriend('/api/friends/request', { name: n });
    setBusy('');
    if (err) setNote({ tone: 'err', text: errText(err) });
    else {
      setNote({ tone: 'ok', text: `Request sent to ${n}.` });
      setName('');
    }
    onChanged();
  };

  return (
    <div className='deck-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3'>
      <div className='flex items-center gap-1.5'>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void add();
            }
          }}
          maxLength={20}
          aria-label='Add friend by username'
          placeholder='Add friend by name…'
          className='deck-input deck-input-sm min-w-0 flex-1'
        />
        <DeckButton
          onClick={() => void add()}
          disabled={busy === 'add' || !name.trim()}
          solid
          accent='cyan'
          size='sm'
          center
          className='shrink-0'
        >
          Add
        </DeckButton>
      </div>

      {note && (
        <div
          role='status'
          className={`clip-deck-sm px-2.5 py-1.5 text-[11px] ${
            note.tone === 'ok'
              ? 'border border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
              : 'border border-rose-400/30 bg-rose-400/10 text-rose-200'
          }`}
        >
          {note.text}
        </div>
      )}

      {d.incoming.length > 0 && (
        <section aria-label='Friend requests'>
          <div className='deck-label mb-1.5'>Requests</div>
          <ul className='flex flex-col gap-1.5'>
            {d.incoming.map((r) => (
              <li key={r.id} className='lb-player'>
                <Avatar name={r.name} />
                <span className='min-w-0 flex-1 truncate text-[13px] font-semibold text-white/90'>{r.name}</span>
                <DeckButton
                  onClick={() => void act(`a${r.id}`, '/api/friends/respond', { id: r.id, accept: true })}
                  disabled={!!busy}
                  solid
                  accent='emerald'
                  size='sm'
                  center
                >
                  Accept
                </DeckButton>
                <DeckButton
                  onClick={() => void act(`d${r.id}`, '/api/friends/respond', { id: r.id, accept: false })}
                  disabled={!!busy}
                  size='sm'
                  center
                >
                  No
                </DeckButton>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label='Friends'>
        <div className='deck-label mb-1.5 flex items-center justify-between'>
          <span>Friends · {d.friends.length}</span>
          <span className='normal-case tracking-normal text-white/30'>
            {d.friends.filter((f) => f.online).length} online
          </span>
        </div>
        {loading && !data ? (
          <div className='flex flex-col gap-1.5' aria-busy='true'>
            <div className='h-9 w-full animate-pulse bg-white/5' />
            <div className='h-9 w-full animate-pulse bg-white/5' />
          </div>
        ) : d.friends.length === 0 ? (
          <p className='px-1 font-sans text-[12px] leading-relaxed text-white/45'>
            No friends yet. Add someone by name above — then you can join their lobby or watch their match.
          </p>
        ) : (
          <ul className='flex flex-col gap-1.5'>
            {d.friends.map((f) => (
              <li key={f.id} className='lb-player' data-you={undefined}>
                <Avatar name={f.name} />
                <div className='min-w-0 flex-1'>
                  <div className='truncate text-[13px] font-semibold text-white/90'>{f.name}</div>
                  <div className='mt-0.5 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/40'>
                    <span className={`lb-dot ${f.online ? (f.inMatch ? 'bg-amber-400' : 'bg-emerald-400/80') : 'bg-white/25'}`} />
                    {!f.online ? 'Offline' : f.roomId ? (f.joinable ? 'In a lobby' : 'Lobby full') : f.inMatch ? 'In a match' : 'In the menu'}
                  </div>
                </div>
                <div className='flex shrink-0 items-center gap-1'>
                  {f.online && f.roomId && f.joinable && f.mapId && (
                    <DeckButton onClick={() => onJoin(f.roomId!, f.mapId!)} solid accent='emerald' size='sm' center>
                      Join
                    </DeckButton>
                  )}
                  {f.online && f.inMatch && f.roomId && !f.joinable && f.mapId && (
                    <DeckButton onClick={() => onSpectate(f.roomId!, f.mapId!)} size='sm' center>
                      Watch
                    </DeckButton>
                  )}
                  <DeckButton
                    onClick={() => void act(`r${f.id}`, '/api/friends/remove', { id: f.id })}
                    disabled={!!busy}
                    size='sm'
                    center
                    title={`Remove ${f.name}`}
                    aria-label={`Remove ${f.name}`}
                  >
                    ×
                  </DeckButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {d.outgoing.length > 0 && (
        <section aria-label='Pending requests'>
          <div className='deck-label mb-1.5'>Pending</div>
          <ul className='flex flex-col gap-1'>
            {d.outgoing.map((r) => (
              <li key={r.id} className='flex items-center gap-2 px-1 font-sans text-[12px] text-white/50'>
                <span className='truncate'>{r.name}</span>
                <span className='text-[10px] uppercase tracking-[0.12em] text-white/30'>requested</span>
                <button
                  type='button'
                  onClick={() => void act(`c${r.id}`, '/api/friends/remove', { id: r.id })}
                  className='ml-auto text-[11px] text-white/40 underline-offset-2 hover:text-white/80 hover:underline'
                >
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ── Invite toast: someone wants you in their lobby ──────────────────────────
export function PartyInviteToast({
  invites,
  onJoin,
  onDismiss,
}: {
  invites: PartyInvite[];
  onJoin: (roomId: string, mapId: string) => void;
  onDismiss: (id: number) => void;
}) {
  if (invites.length === 0) return null;
  const first = invites[0];
  return (
    <div
      role='status'
      aria-live='polite'
      className='clip-deck-sm fixed bottom-4 left-4 z-[55] w-[300px] border border-cyan-300/40 bg-[#0d141b]/95 p-3 shadow-[0_10px_40px_rgba(0,0,0,.5)]'
    >
      <div className='deck-label !text-cyan-200/80'>Party invite</div>
      <p className='mt-1 font-sans text-[12px] leading-relaxed text-white/75'>
        <b className='text-white'>{first.from}</b> invited you to their lobby.
      </p>
      <div className='mt-2 flex items-center gap-2'>
        <DeckButton onClick={() => onJoin(first.roomId, first.mapId)} solid accent='emerald' size='sm' center className='flex-1'>
          Join lobby
        </DeckButton>
        <DeckButton onClick={() => onDismiss(first.id)} size='sm' center className='flex-1'>
          Not now
        </DeckButton>
      </div>
      {invites.length > 1 && (
        <div className='mt-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-white/35'>
          +{invites.length - 1} more
        </div>
      )}
    </div>
  );
}

// ── In-lobby "invite a friend" strip (the waiting-for-opponents card) ────────
// Self-contained so the match screen doesn't need to carry the friends state:
// it fetches its own list, shows online friends, and invites them to this room.
export function InviteFriendsInline({ roomId }: { roomId: string }) {
  const [data, setData] = useState<FriendsData | null>(null);
  const [invited, setInvited] = useState<Set<string>>(() => new Set());
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef(0);

  const load = useCallback(() => {
    void fetchFriends().then((d) => setData(d));
  }, []);
  useEffect(() => {
    if (!open) return;
    load();
    timer.current = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer.current);
  }, [open, load]);

  const invite = async (id: string, name: string) => {
    const err = await postFriend('/api/friends/invite', { id });
    if (err) {
      setNote(errText(err));
      return;
    }
    setInvited((prev) => new Set(prev).add(id));
    setNote(`Invited ${name}.`);
  };

  if (!data && !open) {
    return (
      <DeckButton onClick={() => setOpen(true)} size='sm' center className='w-full'>
        Invite a friend
      </DeckButton>
    );
  }
  if (!open) {
    return (
      <DeckButton onClick={() => setOpen(true)} size='sm' center className='w-full'>
        Invite a friend
      </DeckButton>
    );
  }

  const online = (data?.friends ?? []).filter((f) => f.online);
  return (
    <div className='clip-deck-sm border border-white/10 bg-black/30 p-2.5 text-left'>
      <div className='flex items-center justify-between'>
        <span className='deck-label'>Invite a friend · lobby {roomId}</span>
        <button
          type='button'
          onClick={() => setOpen(false)}
          className='text-[11px] uppercase tracking-[0.1em] text-white/40 hover:text-white/80'
        >
          Close
        </button>
      </div>
      {!data ? (
        <div className='mt-2 h-8 w-full animate-pulse bg-white/5' />
      ) : online.length === 0 ? (
        <p className='mt-1.5 font-sans text-[11px] leading-relaxed text-white/45'>
          No friends online right now. Add friends from the menu’s Friends tab.
        </p>
      ) : (
        <ul className='mt-1.5 flex max-h-32 flex-col gap-1 overflow-y-auto'>
          {online.map((f) => (
            <li key={f.id} className='flex items-center gap-2'>
              <span className='min-w-0 flex-1 truncate text-[12px] text-white/80'>{f.name}</span>
              {invited.has(f.id) ? (
                <span className='inline-flex items-center gap-1 text-[11px] text-emerald-300'>
                  <IconCheck size={11} /> Invited
                </span>
              ) : (
                <DeckButton onClick={() => void invite(f.id, f.name)} size='sm' center>
                  Invite
                </DeckButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {note && <p className='mt-1.5 font-sans text-[11px] text-cyan-200/80'>{note}</p>}
    </div>
  );
}
