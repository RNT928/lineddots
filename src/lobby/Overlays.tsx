import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DeckButton, ModalShell, UtilButton } from '../deck';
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

// First-run welcome: a soft rounded card over the live play scene, shown once
// (guarded by the `lined-onboarded` localStorage flag). Done saves the two
// startup options; Skip leaves the settings as they are. Escape / backdrop =
// Skip.
export function OnboardingModal({
  reducedMotion,
  lowSpec,
  onSkip,
  onDone,
}: {
  reducedMotion: boolean;
  lowSpec: boolean;
  onSkip: () => void;
  onDone: (patch: { reducedEffects: boolean; lowSpec: boolean }) => void;
}) {
  const [reduced, setReduced] = useState(reducedMotion);
  const [low, setLow] = useState(lowSpec);
  const opt = 'flex h-12 items-center justify-center gap-2.5 rounded-xl border px-4 text-[14px] font-medium transition-colors';
  const off = 'border-white/15 bg-white/[0.04] text-white/85 hover:border-white/30 hover:bg-white/[0.08]';
  const on = 'border-cyan-300/60 bg-cyan-300/10 text-cyan-100';
  return (
    <ModalShell
      onClose={onSkip}
      label='Welcome to Lined'
      fixed
      z='z-[60]'
      width='w-[720px]'
      shape='round'
      align='left'
      backdrop='soft'
      padded={false}
      closeSound='none'
    >
      <div className='flex flex-col gap-7 px-6 py-8 font-sans sm:px-12 sm:py-10'>
        <div className='flex flex-col items-center gap-1.5 text-center'>
          <span className='text-[14px] font-medium tracking-wide text-white/70'>Welcome to</span>
          <div className='flex items-center gap-2.5'>
            <BrandMark size={34} className='shrink-0 text-cyan-300' />
            <span className='font-display text-[32px] font-extrabold uppercase leading-none tracking-[0.1em] text-white'>
              Lined
            </span>
          </div>
        </div>
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          <button
            type='button'
            aria-pressed={reduced}
            onClick={() => setReduced((v) => !v)}
            {...sfxProps('uiClick')}
            className={`${opt} ${reduced ? on : off}`}
          >
            <IconMotion />
            Reduced motion: {reduced ? 'ON' : 'OFF'}
          </button>
          <button
            type='button'
            aria-pressed={low}
            onClick={() => setLow((v) => !v)}
            {...sfxProps('uiClick')}
            className={`${opt} ${low ? on : off}`}
          >
            <IconLowSpec />
            Low-spec mode: {low ? 'ON' : 'OFF'}
          </button>
        </div>
        <button
          type='button'
          onClick={() => {
            setReduced(false);
            setLow(false);
          }}
          {...sfxProps('uiBack')}
          className='mx-auto rounded-md px-2 py-1 text-[13px] text-cyan-200/70 underline-offset-4 transition hover:text-cyan-100 hover:underline'
        >
          Use Lined&apos;s standard settings
        </button>
        <div className='flex items-center justify-between gap-4'>
          <button
            type='button'
            onClick={onSkip}
            {...sfxProps('uiBack')}
            className='flex h-11 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-5 text-[14px] font-medium text-white/85 transition hover:border-white/30 hover:bg-white/[0.08]'
          >
            <span aria-hidden='true'>✕</span> Skip
          </button>
          <button
            type='button'
            onClick={() => onDone({ reducedEffects: reduced, lowSpec: low })}
            {...sfxProps('uiConfirm')}
            className='flex h-11 items-center gap-2 rounded-xl bg-[#2f6bff] px-6 text-[14px] font-semibold text-white shadow-[0_6px_20px_-4px_rgba(47,107,255,0.7)] transition hover:bg-[#4a7dff]'
          >
            <span aria-hidden='true'>→</span> Done
          </button>
        </div>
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
