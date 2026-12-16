import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DeckButton, ModalShell, TextButton, UtilButton } from '../deck';
import { sfxProps } from '../deck-core';
import { InviteFriendsInline } from '../panels/Friends';
import { inviteLink, copyInviteLink } from './helpers';
import { BrandMark, Icon, IconAlert, IconCheck, IconCopy, IconRadar, IconWifiOff } from './shared';
import './lobby.css';

// Centred state header: an icon tile, a status eyebrow, a title and a message.
function StateHeader({
  icon,
  tone,
  eyebrow,
  title,
  children,
  ping,
}: {
  icon: ReactNode;
  tone: 'cyan' | 'rose' | 'amber' | 'emerald';
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  ping?: boolean;
}) {
  const eyebrowColor = tone === 'rose' ? 'text-rose-200' : tone === 'amber' ? 'text-amber-200' : 'text-cyan-200';
  const dot = tone === 'rose' ? 'bg-rose-300' : tone === 'amber' ? 'bg-amber-300' : 'bg-cyan-300';
  return (
    <div className='flex flex-col items-center gap-3 text-center'>
      <span className={`lb-hero-icon ${ping ? 'lb-ping' : ''}`} data-tone={tone}>
        {icon}
      </span>
      {eyebrow && (
        <div className={`flex items-center justify-center gap-2 text-[11px] uppercase tracking-[0.3em] ${eyebrowColor}`}>
          <span className={`deck-pulse inline-block h-1.5 w-1.5 rounded-full ${dot}`} />
          {eyebrow}
        </div>
      )}
      <div className='font-display text-xl font-bold uppercase tracking-[0.12em] text-white'>{title}</div>
      {children && <p className='max-w-[22rem] font-sans text-sm leading-relaxed text-white/60'>{children}</p>}
    </div>
  );
}

const IconMotion = ({ size = 18 }: { size?: number }) => (
  <Icon size={size}>
    <circle cx='12' cy='12' r='9' />
    <path d='M9.5 8.5v7M14.5 8.5v7' />
  </Icon>
);
const IconLowSpec = ({ size = 18 }: { size?: number }) => (
  <Icon size={size}>
    <rect x='3' y='4' width='18' height='12' rx='2' />
    <path d='M8 20h8M12 16v4' />
  </Icon>
);

// First-run welcome: a two-page deck card over the live play scene, shown once
// (guarded by the `lined-onboarded` localStorage flag). Page 1 sets the two
// startup options; page 2 asks about online features. Agree / Decline saves
// everything; Skip leaves the settings as they are. Escape / backdrop = Skip
// on page 1, Back on page 2.
export function OnboardingModal({
  reducedMotion,
  lowSpec,
  onSkip,
  onDone,
}: {
  reducedMotion: boolean;
  lowSpec: boolean;
  onSkip: () => void;
  onDone: (patch: { reducedEffects: boolean; lowSpec: boolean; onlineFeatures: boolean }) => void;
}) {
  const [page, setPage] = useState<1 | 2>(1);
  const [reduced, setReduced] = useState(reducedMotion);
  const [low, setLow] = useState(lowSpec);
  const opt = 'deck-press clip-deck-sm flex items-center justify-between gap-3 border px-4 py-3 text-left transition-colors';
  const off = 'border-white/12 bg-white/[0.03] text-white/75 hover:border-white/30 hover:bg-white/[0.07]';
  const on = 'border-cyan-300/60 bg-cyan-400/[0.12] text-cyan-100';
  const state = (v: boolean) => `font-mono text-[10px] font-semibold tracking-[0.16em] ${v ? 'text-cyan-300' : 'text-white/40'}`;
  const link = 'text-cyan-300 underline decoration-cyan-300/40 underline-offset-4 transition hover:text-cyan-200';
  return (
    <ModalShell
      onClose={() => (page === 1 ? onSkip() : setPage(1))}
      label='Welcome to Lined'
      fixed
      z='z-[60]'
      width='w-[660px]'
      align='left'
      backdrop='soft'
      bare
      padded={false}
      closeSound='none'
    >
      <div key={page} className='deck-rise flex flex-col gap-6 px-7 py-7 sm:px-10 sm:py-8'>
        <div className='flex flex-col items-center gap-2 text-center'>
          <div className='deck-label !text-cyan-200/80'>Welcome to</div>
          <div className='flex items-center gap-3'>
            <BrandMark size={32} />
            <span className='font-display text-[32px] font-bold uppercase leading-none tracking-[0.08em] text-white'>
              Lined
            </span>
          </div>
          <p className='font-display text-[11px] font-semibold uppercase tracking-[0.24em] text-white/65'>
            One railgun. One shot. Pure movement.
          </p>
        </div>
        {page === 1 ? (
          <>
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              <button
                type='button'
                aria-pressed={reduced}
                onClick={() => setReduced((v) => !v)}
                {...sfxProps('uiClick')}
                className={`${opt} ${reduced ? on : off}`}
              >
                <span className='flex items-center gap-2.5'>
                  <IconMotion />
                  <span className='font-display text-[12px] font-semibold uppercase tracking-[0.1em]'>Reduced motion</span>
                </span>
                <span className={state(reduced)}>{reduced ? 'ON' : 'OFF'}</span>
              </button>
              <button
                type='button'
                aria-pressed={low}
                onClick={() => setLow((v) => !v)}
                {...sfxProps('uiClick')}
                className={`${opt} ${low ? on : off}`}
              >
                <span className='flex items-center gap-2.5'>
                  <IconLowSpec />
                  <span className='font-display text-[12px] font-semibold uppercase tracking-[0.1em]'>Low-spec mode</span>
                </span>
                <span className={state(low)}>{low ? 'ON' : 'OFF'}</span>
              </button>
            </div>
            <TextButton
              onClick={() => {
                setReduced(false);
                setLow(false);
              }}
              sound='uiBack'
              className='mx-auto !text-cyan-200/70 hover:!text-cyan-100'
            >
              Use Lined&apos;s standard settings
            </TextButton>
            <div className='flex items-center justify-between gap-4 border-t border-white/10 pt-5'>
              <DeckButton onClick={onSkip} size='sm' center sound='uiBack'>
                ✕ Skip
              </DeckButton>
              <DeckButton onClick={() => setPage(2)} solid accent='emerald' size='sm' center sound='uiConfirm'>
                → Next
              </DeckButton>
            </div>
          </>
        ) : (
          <>
            <div className='flex flex-col gap-3 text-center'>
              <p className='font-sans text-[15px] leading-relaxed text-white/85'>
                Agree to the{' '}
                <a href='/terms' target='_blank' rel='noreferrer' className={link}>
                  Terms of Service
                </a>{' '}
                and{' '}
                <a href='/privacy' target='_blank' rel='noreferrer' className={link}>
                  Privacy Policy
                </a>{' '}
                to use online features.
              </p>
              <p className='mx-auto max-w-[27rem] font-sans text-[13px] leading-relaxed text-white/50'>
                Declining keeps online features off: no online matches, lobbies, chat, friends or parties.
                You can change this later in Settings.
              </p>
            </div>
            <div className='flex items-center justify-between gap-4 border-t border-white/10 pt-5'>
              <DeckButton onClick={() => setPage(1)} size='sm' center sound='uiBack'>
                ← Back
              </DeckButton>
              <div className='flex items-center gap-3'>
                <DeckButton
                  onClick={() => onDone({ reducedEffects: reduced, lowSpec: low, onlineFeatures: false })}
                  size='sm'
                  center
                  sound='uiBack'
                >
                  ✕ Decline
                </DeckButton>
                <DeckButton
                  onClick={() => onDone({ reducedEffects: reduced, lowSpec: low, onlineFeatures: true })}
                  solid
                  accent='emerald'
                  size='sm'
                  center
                  sound='uiConfirm'
                >
                  → Agree
                </DeckButton>
              </div>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}

// Online + the connection dropped mid-match: tell the player the game stalled
// and is auto-retrying, instead of leaving them in a silent "ghost match".
export function DisconnectedOverlay({ error, onLeave }: { error: boolean; onLeave: () => void }) {
  return (
    <ModalShell label='Connection lost' tone='rose' z='z-30' backdrop='heavy' bodyClassName='items-center text-center'>
      <StateHeader
        tone='rose'
        icon={<IconWifiOff size={28} />}
        eyebrow={error ? 'Connection error' : 'Connection lost'}
        title='Reconnecting…'
      >
        Lost contact with the server. Trying to get you back into the match — this usually takes a
        few seconds.
      </StateHeader>
      <DeckButton onClick={onLeave} size='sm' center sound='uiBack'>
        Leave to menu
      </DeckButton>
    </ModalShell>
  );
}

// Online + alone: instead of a silent empty arena, show what's happening, a
// one-click way to fill the lobby (#6a), and practice bots to play meanwhile.
// Doubles as the pause card while practicing (`practicing`).
export function WaitingForOpponents({
  roomId,
  practicing,
  onPractice,
  onLeave,
}: {
  roomId: string;
  practicing: boolean;
  onPractice: () => void;
  onLeave: () => void;
}) {
  const link = inviteLink(roomId);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const copy = async () => {
    try {
      await copyInviteLink(link);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <ModalShell label='Waiting for opponents' z='z-30' width='w-[460px]' backdrop='heavy'>
      <StateHeader tone='cyan' icon={<IconRadar size={28} />} ping eyebrow='Waiting for opponents' title="You're the only one here">
        The match starts the moment another player joins. Practice against bots meanwhile — they
        leave as soon as someone arrives. Practice doesn't count toward stats.
      </StateHeader>
      <DeckButton onClick={onPractice} solid accent='emerald' full center sound='uiConfirm'>
        {practicing ? 'Resume Practice' : 'Practice vs Bots'}
      </DeckButton>
      <div className='flex flex-col gap-2'>
        <div className='lb-copy-row'>
          <input
            readOnly
            value={link}
            aria-label='Invite link'
            onFocus={(e) => e.currentTarget.select()}
            className='deck-input deck-input-sm min-w-0 flex-1'
          />
          <UtilButton onClick={copy} tone='cyan' sound='uiConfirm' className='inline-flex shrink-0 items-center gap-1.5'>
            {copied ? <IconCheck /> : <IconCopy />}
            <span aria-live='polite'>{copied ? 'Copied!' : 'Copy'}</span>
          </UtilButton>
        </div>
        {roomId && (
          <div className='lb-field-label !justify-start gap-2'>
            Lobby code <b>{roomId}</b>
          </div>
        )}
        {roomId && <InviteFriendsInline roomId={roomId} />}
      </div>
      <DeckButton onClick={onLeave} full center sound='uiBack'>
        Leave to Lobby
      </DeckButton>
    </ModalShell>
  );
}

export function JoinErrorOverlay({
  message,
  onLeave,
  onRetry,
}: {
  message: string;
  onLeave: () => void;
  onRetry?: () => void;
}) {
  return (
    <ModalShell label="Couldn't join" tone='rose' z='z-40' size='sm' backdrop='heavy'>
      <StateHeader tone='rose' icon={<IconAlert size={28} />} title="Couldn't join">
        {message}
      </StateHeader>
      <div className='flex gap-3'>
        {onRetry && (
          <DeckButton onClick={onRetry} solid accent='emerald' center className='flex-1'>
            Try Again
          </DeckButton>
        )}
        <DeckButton onClick={onLeave} solid={!onRetry} accent={onRetry ? 'plain' : 'emerald'} center className='flex-1' sound='uiBack'>
          Back to Lobby
        </DeckButton>
      </div>
    </ModalShell>
  );
}
