import { useCallback, useEffect, useRef, useState } from 'react';
import { authApiFetch } from './backend';
import { solveChallenge } from './robot-pow';

// In-house "I'm not a robot" check. The server hands out a challenge; the box is
// held until the ring fills, and then the browser actually grinds the proof of
// work it asked for. Only a pass earns a ticket, and the account endpoints
// require one — so the check can't be skipped by posting a form straight to the
// API.

type Challenge = { id: string; seed: string; bits: number; holdMs: number };
type Phase = 'loading' | 'ready' | 'holding' | 'solving' | 'verified' | 'error';

async function requestChallenge(): Promise<Challenge> {
  const r = await authApiFetch('/api/auth/robot/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: '{}',
  });
  const d = (await r.json()) as Challenge & { error?: string };
  if (!r.ok || !d.id) throw new Error(d.error ?? 'failed');
  return { id: d.id, seed: d.seed, bits: d.bits, holdMs: d.holdMs };
}

const HINT: Record<Phase, string> = {
  loading: 'Getting a challenge…',
  ready: 'Press and hold until the ring fills',
  holding: 'Keep holding…',
  solving: 'Checking…',
  verified: 'Verified',
  error: 'Couldn’t verify — press to try again',
};

export function RobotCheck({
  onVerify,
  disabled = false,
}: {
  onVerify: (ticket: string | null) => void;
  disabled?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [progress, setProgress] = useState(0);
  const rafRef = useRef(0);
  const aliveRef = useRef(true);
  const challengeRef = useRef<Challenge | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    requestChallenge()
      .then((c) => {
        if (!alive) return;
        challengeRef.current = c;
        setProgress(0);
        setPhase('ready');
      })
      .catch(() => {
        if (alive) setPhase('error');
      });
    return () => {
      alive = false;
    };
  }, []);

  const finish = useCallback(
    async (heldMs: number) => {
      const c = challengeRef.current;
      if (!c) return;
      cancelAnimationFrame(rafRef.current);
      setPhase('solving');
      const nonce = await solveChallenge(c.seed, c.bits, { cancelled: () => !aliveRef.current });
      if (!aliveRef.current) return;
      if (nonce === null) {
        setProgress(0);
        setPhase('error');
        return;
      }
      try {
        const r = await authApiFetch('/api/auth/robot/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ id: c.id, heldMs, nonce }),
        });
        const d = (await r.json()) as { ticket?: string };
        if (!r.ok || !d.ticket) throw new Error('failed');
        if (!aliveRef.current) return;
        setProgress(1);
        setPhase('verified');
        onVerify(d.ticket);
      } catch {
        if (!aliveRef.current) return;
        setProgress(0);
        setPhase('error');
      }
    },
    [onVerify],
  );

  const begin = useCallback(() => {
    const c = challengeRef.current;
    if (!c || disabled || phase !== 'ready') return;
    const started = performance.now();
    setProgress(0);
    setPhase('holding');
    const tick = () => {
      const held = performance.now() - started;
      const p = Math.min(1, held / c.holdMs);
      setProgress(p);
      // Reaching the end of the ring counts as the hold — no need to also make
      // people time their release.
      if (p >= 1) {
        void finish(Math.round(held));
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [disabled, finish, phase]);

  const abort = useCallback(() => {
    if (phase !== 'holding') return;
    cancelAnimationFrame(rafRef.current);
    setProgress(0);
    setPhase('ready');
  }, [phase]);

  const retry = useCallback(() => {
    if (phase !== 'error') return;
    setPhase('loading');
    requestChallenge()
      .then((c) => {
        if (!aliveRef.current) return;
        challengeRef.current = c;
        setProgress(0);
        setPhase('ready');
      })
      .catch(() => {
        if (aliveRef.current) setPhase('error');
      });
  }, [phase]);

  const verified = phase === 'verified';
  const pct = Math.round(progress * 100);

  return (
    <button
      type='button'
      onClick={retry}
      onPointerDown={begin}
      onPointerUp={abort}
      onPointerLeave={abort}
      onPointerCancel={abort}
      onKeyDown={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        begin();
      }}
      onKeyUp={abort}
      disabled={disabled || verified || phase === 'loading' || phase === 'solving'}
      aria-label={`I’m not a robot. ${HINT[phase]}`}
      className={`clip-deck-sm flex w-full items-center gap-3 border px-3 py-2.5 text-left transition disabled:cursor-default ${
        verified
          ? 'border-emerald-400/45 bg-emerald-500/10'
          : 'border-white/[0.12] bg-black/40 hover:border-white/25'
      }`}
    >
      <span className='grid size-7 shrink-0 place-items-center'>
        {verified ? (
          <svg viewBox='0 0 24 24' className='size-6' aria-hidden>
            <path
              d='M5 12.5l4.2 4.2L19 7'
              fill='none'
              strokeWidth='2.4'
              strokeLinecap='round'
              strokeLinejoin='round'
              className='stroke-emerald-300'
            />
          </svg>
        ) : (
          <svg viewBox='0 0 32 32' className='size-7 -rotate-90' aria-hidden>
            <circle cx='16' cy='16' r='13' fill='none' strokeWidth='2.5' className='stroke-white/15' />
            <circle
              cx='16'
              cy='16'
              r='13'
              fill='none'
              strokeWidth='2.5'
              strokeLinecap='round'
              pathLength={100}
              strokeDasharray={`${pct} 100`}
              className='stroke-cyan-300'
            />
          </svg>
        )}
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-white/80'>
          I’m not a robot
        </span>
        <span
          className={`block font-sans text-[11px] ${verified ? 'text-emerald-200/80' : 'text-white/45'}`}
        >
          {HINT[phase]}
        </span>
      </span>
    </button>
  );
}
