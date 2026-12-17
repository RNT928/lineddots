// Party UI: the social dock's Party tab, plus the incoming-invite banner.
// The server owns party state; these components only read it and send actions.

import { useState } from 'react';
import { DeckButton } from '../deck';
import { Avatar } from '../lobby/ServerBrowser';
import { IconUsers } from '../lobby/shared';
import type { FriendsData } from './friends-api';
import type { PartyInviteInfo, PartyState } from '../game/net';
import './panels.css';

type PartyMode = 'ffa' | 'tdm' | 'duel';

const MODES: ReadonlyArray<{ id: PartyMode; label: string }> = [
  { id: 'ffa', label: 'FFA' },
  { id: 'tdm', label: 'TDM' },
  { id: 'duel', label: '1v1' },
];

export function PartyPanel({
  signedIn,
  youName,
  party,
  friends,
  onLogin,
  onCreate,
  onInvite,
  onKick,
  onLeave,
  onStart,
}: {
  signedIn: boolean;
  youName: string | null;
  party: PartyState | null;
  friends: FriendsData | null;
  onLogin: () => void;
  onCreate: () => void;
  onInvite: (name: string) => void;
  onKick: (name: string) => void;
  onLeave: () => void;
  onStart: (mode: PartyMode) => void;
}) {
  const [mode, setMode] = useState<PartyMode>('ffa');
  const [invited, setInvited] = useState<Set<string>>(() => new Set());

  if (!signedIn) {
    return (
      <div className='deck-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-5 text-center'>
        <div className='m-auto flex flex-col items-center gap-3 py-6'>
          <span className='lb-state-icon'>
            <IconUsers size={20} />
          </span>
          <div className='font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-white/80'>
            Parties need an account
          </div>
          <p className='max-w-[16rem] font-sans text-[12px] leading-relaxed text-white/50'>
            Create a free account to start a party, invite friends and start matches together.
          </p>
          <DeckButton onClick={onLogin} solid accent='emerald' size='sm' center>
            Create account / Log in
          </DeckButton>
        </div>
      </div>
    );
  }

  if (!party) {
    return (
      <div className='deck-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-5 text-center'>
        <div className='m-auto flex flex-col items-center gap-3 py-6'>
          <span className='lb-state-icon'>
            <IconUsers size={20} />
          </span>
          <div className='font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-white/80'>
            No party yet
          </div>
          <p className='max-w-[16rem] font-sans text-[12px] leading-relaxed text-white/50'>
            Start a party, invite your friends, then start a match for everyone at once.
          </p>
          <DeckButton onClick={onCreate} solid accent='emerald' size='sm' center>
            Start a party
          </DeckButton>
        </div>
      </div>
    );
  }

  const isLeader = party.leader === youName;
  const names = new Set(party.members.map((m) => m.name));
  const invitable = (friends?.friends ?? []).filter((f) => f.online && !names.has(f.name));
  const canStart = isLeader && party.members.length >= 2 && (mode !== 'duel' || party.members.length === 2);

  const invite = (name: string) => {
    onInvite(name);
    setInvited((prev) => new Set(prev).add(name));
  };

  return (
    <div className='deck-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3'>
      <section aria-label='Party members'>
        <div className='deck-label mb-1.5 flex items-center justify-between'>
          <span>Party · {party.members.length}</span>
          <span className='normal-case tracking-normal text-white/30'>Private match</span>
        </div>
        <ul className='flex flex-col gap-1.5'>
          {party.members.map((m) => (
            <li key={m.name} className='lb-player'>
              <Avatar name={m.name} />
              <div className='min-w-0 flex-1'>
                <div className='truncate text-[13px] font-semibold text-white/90'>{m.name}</div>
                <div className='mt-0.5 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/40'>
                  <span
                    className={`lb-dot ${
                      m.online ? (m.inMatch ? 'bg-amber-400' : 'bg-emerald-400/80') : 'bg-white/25'
                    }`}
                  />
                  {!m.online ? 'Offline' : m.inMatch ? 'In a match' : 'In the menu'}
                  {m.leader && <span className='text-cyan-200/80'>· Leader</span>}
                </div>
              </div>
              {isLeader && !m.leader && (
                <DeckButton
                  onClick={() => onKick(m.name)}
                  size='sm'
                  center
                  title={`Remove ${m.name} from the party`}
                  aria-label={`Remove ${m.name} from the party`}
                >
                  Kick
                </DeckButton>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label='Start a party match'>
        <div className='deck-label mb-1.5'>Start match</div>
        {isLeader ? (
          <>
            <div className='pn-segs pn-segs-sm w-full' role='group' aria-label='Party mode'>
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type='button'
                  aria-pressed={mode === m.id}
                  disabled={m.id === 'duel' && party.members.length !== 2}
                  onClick={() => setMode(m.id)}
                  className='pn-seg'
                >
                  {m.label}
                </button>
              ))}
            </div>
            <DeckButton
              onClick={() => onStart(mode)}
              disabled={!canStart}
              solid
              accent='emerald'
              size='sm'
              center
              className='mt-2 w-full'
            >
              {party.members.length < 2 ? 'Invite a friend first' : 'Start party match'}
            </DeckButton>
            {party.members.length > 2 && mode === 'duel' && (
              <p className='mt-1.5 font-sans text-[11px] text-amber-200/70'>1v1 needs exactly two players.</p>
            )}
          </>
        ) : (
          <p className='font-sans text-[12px] leading-relaxed text-white/45'>
            Only the leader, <span className='text-white/75'>{party.leader}</span>, can start the match.
          </p>
        )}
      </section>

      <section aria-label='Invite friends to the party'>
        <div className='deck-label mb-1.5'>Invite friends</div>
        {!isLeader ? (
          <p className='px-1 font-sans text-[12px] leading-relaxed text-white/45'>
            Only the leader can invite friends to this party.
          </p>
        ) : invitable.length === 0 ? (
          <p className='px-1 font-sans text-[12px] leading-relaxed text-white/45'>
            No friends online to invite right now. Add friends from the Friends tab.
          </p>
        ) : (
          <ul className='flex flex-col gap-1.5'>
            {invitable.map((f) => (
              <li key={f.id} className='flex items-center gap-2 px-1'>
                <Avatar name={f.name} />
                <span className='min-w-0 flex-1 truncate text-[12px] text-white/80'>{f.name}</span>
                {invited.has(f.name) ? (
                  <span className='font-mono text-[10px] uppercase tracking-[0.1em] text-emerald-300/80'>
                    Invited
                  </span>
                ) : (
                  <DeckButton onClick={() => invite(f.name)} size='sm' center>
                    Invite
                  </DeckButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <DeckButton onClick={onLeave} size='sm' center className='w-full'>
        Leave party
      </DeckButton>
    </div>
  );
}

export function PartyInviteBanner({
  invites,
  onAccept,
  onDecline,
}: {
  invites: PartyInviteInfo[];
  onAccept: (id: string) => void;
  onDecline: (id: string) => void;
}) {
  if (invites.length === 0) return null;
  const first = invites[0];
  return (
    <div
      role='status'
      aria-live='polite'
      className='clip-deck-sm fixed left-1/2 top-4 z-[56] w-[320px] max-w-[calc(100vw-2rem)] -translate-x-1/2 border border-cyan-300/40 bg-[#0d141b]/95 p-3 shadow-[0_10px_40px_rgba(0,0,0,.5)]'
    >
      <div className='deck-label !text-cyan-200/80'>Party invite</div>
      <p className='mt-1 font-sans text-[12px] leading-relaxed text-white/75'>
        <b className='text-white'>{first.from}</b> invited you to their party
        {first.size > 1 ? ` (${first.size} players)` : ''}.
      </p>
      <div className='mt-2 flex items-center gap-2'>
        <DeckButton onClick={() => onAccept(first.id)} solid accent='emerald' size='sm' center className='flex-1'>
          Accept
        </DeckButton>
        <DeckButton onClick={() => onDecline(first.id)} size='sm' center className='flex-1'>
          Decline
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
