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

type LookStyle = 'deck' | 'clean' | 'low';

// Mini mock screen for the three visual-style cards on page 3.
function StylePreview({ kind }: { kind: LookStyle }) {
  const bg =
    kind === 'deck'
      ? 'bg-[radial-gradient(110%_120%_at_15%_0%,rgba(34,211,238,0.35),transparent_55%),linear-gradient(135deg,#1a2a47,#080f1c)]'
      : kind === 'clean'
        ? 'bg-[linear-gradient(135deg,#22314d,#0c1525)]'
        : 'bg-[linear-gradient(180deg,#0b0d11,#161a21)]';
  return (
    <div className={`relative mb-2 h-[70px] overflow-hidden border border-white/10 ${bg}`} aria-hidden='true'>
      <div className='absolute inset-0 flex gap-1.5 p-2'>
        <div className='flex w-[32%] flex-col gap-1'>
          <span className='h-1.5 w-3/4 bg-white/80' />
          <span className='h-1 w-full bg-white/25' />
          <span className='h-1 w-5/6 bg-white/20' />
          <span
            className={`mt-auto h-3.5 w-full border ${
              kind === 'low' ? 'border-white/25 bg-white/10' : 'border-cyan-300/40 bg-cyan-400/15'
            }`}
          />
        </div>
        <div className='relative flex-1 border border-white/10 bg-[#060a11]/70'>
          {kind === 'low' ? (
            <span className='absolute left-2 top-2 h-2 w-1/2 bg-white/50' />
          ) : (
            <span className='absolute left-2 top-2 h-1.5 w-2/3 bg-cyan-300/70' />
          )}
          <span className='absolute bottom-2 right-2 h-1.5 w-1/3 bg-emerald-300/60' />
        </div>
      </div>
    </div>
  );
}

// First-run welcome: a three-page deck card over the live play scene, shown
// once (guarded by the `lined-onboarded` localStorage flag). Page 1 sets the
// startup toggles; page 2 asks about online features; page 3 sets the look:
// visual style, HUD scale and map brightness. Agree / Done / Decline saves the
// settings; Skip leaves them as they are. Escape / backdrop goes back a page.
export function OnboardingModal({
  reducedMotion,
  lowSpec,
  bloom: bloomInit,
  vignette: vignetteInit,
  shadows: shadowsInit,
  antialias: antialiasInit,
  uiScale: uiScaleInit,
  worldBrightness: worldBrightnessInit,
  onSkip,
  onDone,
}: {
  reducedMotion: boolean;
  lowSpec: boolean;
  bloom: boolean;
  vignette: boolean;
  shadows: boolean;
  antialias: boolean;
  uiScale: number;
  worldBrightness: number;
  onSkip: () => void;
  onDone: (patch: {
    reducedEffects: boolean;
    lowSpec: boolean;
    onlineFeatures: boolean;
    bloom: boolean;
    vignette: boolean;
    shadows: boolean;
    antialias: boolean;
    uiScale: number;
    worldBrightness: number;
  }) => void;
}) {
  const [page, setPage] = useState<1 | 2 | 3>(1);
  const [reduced, setReduced] = useState(reducedMotion);
  const [low, setLow] = useState(lowSpec);
  const [bloom, setBloom] = useState(bloomInit);
  const [vignette, setVignette] = useState(vignetteInit);
  const [shadows, setShadows] = useState(shadowsInit);
  const [antialias, setAntialias] = useState(antialiasInit);
  const [uiScale, setUiScale] = useState(uiScaleInit);
  const [worldBrightness, setWorldBrightness] = useState(worldBrightnessInit);
  const look: LookStyle = low ? 'low' : bloom && vignette ? 'deck' : 'clean';
  const pickLook = (id: LookStyle) => {
    if (id === 'low') {
      setLow(true);
      return;
    }
    setLow(false);
    setBloom(id === 'deck');
    setVignette(id === 'deck');
    setShadows(true);
    setAntialias(true);
  };
  const goBack = () => setPage((p) => (p === 3 ? 2 : 1));
  const patch = (onlineFeatures: boolean) => ({
    reducedEffects: reduced,
    lowSpec: low,
    onlineFeatures,
    bloom,
    vignette,
    shadows,
    antialias,
    uiScale,
    worldBrightness,
  });
  const opt = 'deck-press clip-deck-sm flex items-center justify-between gap-3 border px-4 py-3 text-left transition-colors';
  const off = 'border-white/12 bg-white/[0.03] text-white/75 hover:border-white/30 hover:bg-white/[0.07]';
  const on = 'border-cyan-300/60 bg-cyan-400/[0.12] text-cyan-100';
  const state = (v: boolean) => `font-mono text-[10px] font-semibold tracking-[0.16em] ${v ? 'text-cyan-300' : 'text-white/40'}`;
  const link = 'text-cyan-300 underline decoration-cyan-300/40 underline-offset-4 transition hover:text-cyan-200';
  const styleCards: ReadonlyArray<{ id: LookStyle; name: string; desc: string }> = [
    { id: 'deck', name: 'Deck', desc: 'Full effects: bloom, shadows and vignette.' },
    { id: 'clean', name: 'Clean', desc: 'No bloom or vignette: a clear view.' },
    { id: 'low', name: 'Low-spec', desc: 'Lighter rendering for slower machines.' },
  ];
  const slider =
    'w-full cursor-pointer accent-cyan-300';
  return (
    <ModalShell
      onClose={() => (page === 1 ? onSkip() : goBack())}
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
          {page === 3 ? (
            <>
              <div className='deck-label !text-cyan-200/80'>Let&apos;s configure the</div>
              <h2 className='font-display text-[28px] font-bold uppercase leading-none tracking-[0.08em] text-white'>
                Look &amp; Feel
              </h2>
            </>
          ) : (
            <>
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
            </>
          )}
        </div>
        {page === 1 && (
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
        )}
        {page === 2 && (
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
              <DeckButton onClick={goBack} size='sm' center sound='uiBack'>
                ← Back
              </DeckButton>
              <div className='flex items-center gap-3'>
                <DeckButton onClick={() => onDone(patch(false))} size='sm' center sound='uiBack'>
                  ✕ Decline
                </DeckButton>
                <DeckButton onClick={() => setPage(3)} solid accent='emerald' size='sm' center sound='uiConfirm'>
                  → Agree
                </DeckButton>
              </div>
            </div>
          </>
        )}
        {page === 3 && (
          <>
            <div className='flex flex-col gap-2.5'>
              <div className='deck-label'>Visual style</div>
              <div className='grid grid-cols-1 gap-3 sm:grid-cols-3'>
                {styleCards.map((s) => {
                  const active = look === s.id;
                  return (
                    <button
                      key={s.id}
                      type='button'
                      aria-pressed={active}
                      onClick={() => pickLook(s.id)}
                      {...sfxProps('uiClick')}
                      className={`deck-press clip-deck-sm border p-2 text-left transition-colors ${
                        active
                          ? 'border-cyan-300/70 bg-cyan-400/[0.10]'
                          : 'border-white/12 bg-white/[0.03] hover:border-white/30 hover:bg-white/[0.06]'
                      }`}
                    >
                      <StylePreview kind={s.id} />
                      <div className='font-display text-[12px] font-semibold uppercase tracking-[0.1em] text-white'>
                        {s.name}
                      </div>
                      <div className='mt-1 font-sans text-[11px] leading-snug text-white/50'>{s.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className='flex flex-col gap-2'>
              <div className='flex items-center justify-between'>
                <label htmlFor='ob-ui-scale' className='deck-label'>
                  HUD scale
                </label>
                <span className='font-mono text-[11px] tabular-nums text-cyan-200'>{Math.round(uiScale * 100)}%</span>
              </div>
              <input
                id='ob-ui-scale'
                type='range'
                min={0.7}
                max={1.5}
                step={0.05}
                value={uiScale}
                onChange={(e) => setUiScale(Number(e.target.value))}
                className={slider}
              />
              <p className='font-sans text-[11px] leading-snug text-white/40'>Resizes the in-match HUD.</p>
            </div>
            <div className='flex flex-col gap-2'>
              <div className='flex items-center justify-between'>
                <label htmlFor='ob-world-brightness' className='deck-label'>
                  Map brightness
                </label>
                <span className='font-mono text-[11px] tabular-nums text-cyan-200'>
                  {Math.round(worldBrightness * 100)}%
                </span>
              </div>
              <input
                id='ob-world-brightness'
                type='range'
                min={0}
                max={1}
                step={0.05}
                value={worldBrightness}
                onChange={(e) => setWorldBrightness(Number(e.target.value))}
                className={slider}
              />
              <p className='font-sans text-[11px] leading-snug text-white/40'>Brightens or darkens the arena maps.</p>
            </div>
            <div className='flex items-center justify-between gap-4 border-t border-white/10 pt-5'>
              <DeckButton onClick={goBack} size='sm' center sound='uiBack'>
                ← Back
              </DeckButton>
              <DeckButton onClick={() => onDone(patch(true))} solid accent='emerald' size='sm' center sound='uiConfirm'>
                → Done
              </DeckButton>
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
