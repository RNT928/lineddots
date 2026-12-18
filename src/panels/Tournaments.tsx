import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../backend';
import type { Account } from '../auth';
import { DeckButton, ModalShell } from '../deck';
import { MAX_ENTRANTS, MIN_ENTRANTS, PRIZES, type TournamentWire } from '../game/tournaments';
import { PanelCard, PanelState } from './parts';

const AMBER = '#fbbf24';

const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDay = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'short' });
};
const fmtCountdown = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(sec).padStart(2, '0')}s`;
};
const roundName = (round: number, rounds: number) =>
  round === rounds - 1 ? 'Final' : round === rounds - 2 ? 'Semifinals' : `Round ${round + 1}`;

function StatusChip({ t }: { t: TournamentWire }) {
  if (t.status === 'live')
    return (
      <span className='deck-chip flex items-center gap-1.5 border-emerald-400/40 text-emerald-300'>
        <span className='pn-live-dot' aria-hidden='true' />
        Live
      </span>
    );
  if (t.status === 'done') return <span className='deck-chip border-white/20 text-white/60'>Finished</span>;
  if (t.status === 'cancelled') return <span className='deck-chip border-red-400/30 text-red-300'>Cancelled</span>;
  return <span className='deck-chip border-amber-400/40 text-amber-300'>Sign-up open</span>;
}

function Entrants({ count }: { count: number }) {
  const pct = Math.min(100, (count / MAX_ENTRANTS) * 100);
  return (
    <div className='min-w-[7rem]'>
      <div className='pn-tierbar' role='progressbar' aria-label='Entrants' aria-valuenow={count} aria-valuemin={0} aria-valuemax={MAX_ENTRANTS}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className='mt-1 text-[11px] tabular-nums text-white/50'>
        {count}/{MAX_ENTRANTS} players{count < MIN_ENTRANTS ? ` · needs ${MIN_ENTRANTS}` : ''}
      </div>
    </div>
  );
}

function Prizes() {
  const tiles = [
    { label: 'Champion', value: `${PRIZES.champion}`, extra: '+ 1 free roll', color: AMBER },
    { label: 'Runner-up', value: `${PRIZES.runnerUp}`, extra: 'credits', color: '#e5e7eb' },
    { label: 'Semifinal', value: `${PRIZES.semifinal}`, extra: 'credits', color: '#fb923c' },
  ];
  return (
    <div className='grid grid-cols-3 gap-2'>
      {tiles.map((p) => (
        <div key={p.label} className='rounded border border-white/10 bg-black/30 px-2 py-2 text-center'>
          <div className='deck-label'>{p.label}</div>
          <div className='mt-1 font-display text-xl font-bold tabular-nums leading-none' style={{ color: p.color }}>
            {p.value}
          </div>
          <div className='mt-1 text-[10px] text-white/45'>{p.extra}</div>
        </div>
      ))}
    </div>
  );
}

function Bracket({ t, me }: { t: TournamentWire; me: string }) {
  const rounds = t.matches.reduce((n, m) => Math.max(n, m.round + 1), 0);
  return (
    <div className='flex gap-5 overflow-x-auto pb-1 pt-3'>
      {Array.from({ length: rounds }, (_, round) => (
        <div key={round} className='flex min-w-[9.5rem] flex-1 flex-col justify-around gap-2'>
          <div className='deck-label text-center'>{roundName(round, rounds)}</div>
          {t.matches
            .filter((m) => m.round === round)
            .map((m) => (
              <div key={m.slot} className='overflow-hidden rounded border border-white/10 bg-white/[0.04] font-sans text-[12px]'>
                {[m.a, m.b].map((n, i) => {
                  const won = !!n && n === m.winner;
                  const lost = !!m.winner && !!n && n !== m.winner;
                  return (
                    <div
                      key={i}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 ${i === 0 ? 'border-b border-white/[0.06]' : ''} ${
                        won ? 'bg-emerald-400/10 font-bold text-emerald-300' : lost ? 'text-white/35 line-through' : 'text-white/80'
                      }`}
                    >
                      <span className='truncate'>{n || (m.winner || round > 0 ? 'Waiting…' : 'Bye')}</span>
                      {n && n === me && <span className='deck-chip border-cyan-400/40 text-cyan-300'>You</span>}
                    </div>
                  );
                })}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

export function TournamentsModal({
  account,
  onPlay,
  onOpenLogin,
  onClose,
}: {
  account: Account;
  onPlay: (roomId: string, mapId: string) => void;
  onOpenLogin: () => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<TournamentWire[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState('');
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const r = await apiFetch('/api/tournaments');
      if (r.ok) {
        setList(((await r.json()) as { tournaments: TournamentWire[] }).tournaments);
        setError('');
      }
    } catch {
      setError('Could not reach the tournament server.');
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 3000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  const act = async (id: string, action: 'join' | 'leave') => {
    setError('');
    setBusy(id);
    try {
      const r = await apiFetch(`/api/tournaments/${id}/${action}`, { method: 'POST' });
      const body = (await r.json()) as { tournaments?: TournamentWire[]; error?: string };
      if (!r.ok) setError(body.error === 'account_required' ? 'Log in to enter.' : (body.error ?? 'Something went wrong.'));
      else if (body.tournaments) setList(body.tournaments);
    } catch {
      setError('Could not reach the tournament server.');
    }
    setBusy('');
  };

  const me = account?.username ?? '';
  const mine = list?.find((t) => t.myRoom);
  const next = list?.find((t) => t.status === 'open');
  const live = list?.filter((t) => t.status === 'live') ?? [];
  const rest = list?.filter((t) => t !== next && t.status !== 'live') ?? [];

  return (
    <ModalShell title='Tournaments' tone='amber' size='xl' onClose={onClose} bodyClassName='gap-4' scroll>
      {mine?.myRoom && (
        <div className='pn-hero clip-deck-sm flex flex-wrap items-center justify-between gap-3 p-4' style={{ ['--pn-hero-glow' as string]: '#34d39933', ['--pn-hero-edge' as string]: '#34d39988' } as React.CSSProperties}>
          <div>
            <div className='deck-label text-emerald-300'>Your match is ready</div>
            <div className='mt-1 font-sans text-[13px] text-white/70'>Join now or you forfeit the round.</div>
          </div>
          <DeckButton solid accent='emerald' onClick={() => onPlay(mine.myRoom!.roomId, mine.myRoom!.mapId)}>
            Play match
          </DeckButton>
        </div>
      )}

      {!list && !error && <PanelState title='Loading tournaments…' />}
      {error && <div className='rounded border border-red-400/30 bg-red-400/10 px-3 py-2 font-sans text-[12px] text-red-200'>{error}</div>}

      {next && (
        <div
          className='pn-hero clip-deck-sm grid gap-5 p-4 sm:grid-cols-[1fr_17rem] sm:items-center sm:p-5'
          style={{ ['--pn-hero-glow' as string]: `${AMBER}26`, ['--pn-hero-edge' as string]: `${AMBER}55` } as React.CSSProperties}
        >
          <div className='min-w-0'>
            <div className='flex flex-wrap items-center gap-2'>
              <StatusChip t={next} />
              <span className='font-sans text-[12px] text-white/55'>
                {fmtDay(next.startsAt)} · {fmtClock(next.startsAt)}
              </span>
            </div>
            <div className='mt-2 font-display text-4xl font-bold leading-none tabular-nums' style={{ color: AMBER }}>
              {fmtCountdown(next.startsAt - now)}
            </div>
            <div className='mt-1 font-sans text-[12px] text-white/55'>until the bracket locks · single elimination 1v1</div>
            <div className='mt-4 max-w-xs'>
              <Entrants count={next.entrants} />
            </div>
            <div className='mt-4 flex flex-wrap gap-2'>
              {!account ? (
                <DeckButton solid accent='amber' onClick={onOpenLogin}>
                  Log in to enter
                </DeckButton>
              ) : (
                <DeckButton
                  solid={!next.joined}
                  accent='amber'
                  disabled={busy === next.id}
                  onClick={() => void act(next.id, next.joined ? 'leave' : 'join')}
                >
                  {next.joined ? 'Leave tournament' : 'Enter tournament'}
                </DeckButton>
              )}
            </div>
            {next.joined && (
              <div className='mt-2 font-sans text-[11px] text-emerald-300'>You're in. Come back here when it starts.</div>
            )}
          </div>
          <Prizes />
        </div>
      )}

      {live.length > 0 && (
        <PanelCard title='In progress' bodyClassName='flex flex-col gap-3 p-3'>
          {live.map((t) => (
            <div key={t.id}>
              <div className='flex items-center justify-between gap-2'>
                <div className='font-display text-sm font-bold text-white'>
                  {fmtDay(t.startsAt)} {fmtClock(t.startsAt)}
                </div>
                <StatusChip t={t} />
              </div>
              <Bracket t={t} me={me} />
            </div>
          ))}
        </PanelCard>
      )}

      <PanelCard title='Schedule' aside='5 a day · times in your timezone' bodyClassName='flex flex-col divide-y divide-white/[0.06]'>
        {rest.length === 0 && <PanelState title='No other tournaments right now' />}
        {rest.map((t) => (
          <div key={t.id} className='px-4 py-3'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div className='flex items-center gap-3'>
                <div className='w-16'>
                  <div className='font-display text-sm font-bold tabular-nums text-white'>{fmtClock(t.startsAt)}</div>
                  <div className='text-[11px] text-white/45'>{fmtDay(t.startsAt)}</div>
                </div>
                <StatusChip t={t} />
                {t.status === 'done' && t.champion && <span className='font-sans text-[12px] text-amber-300'>Champion: {t.champion}</span>}
              </div>
              <div className='flex items-center gap-3'>
                {t.status === 'open' && <Entrants count={t.entrants} />}
                {t.status === 'open' && account && (
                  <DeckButton accent='amber' solid={!t.joined} disabled={busy === t.id} onClick={() => void act(t.id, t.joined ? 'leave' : 'join')}>
                    {t.joined ? 'Leave' : 'Enter'}
                  </DeckButton>
                )}
                {t.matches.length > 0 && (
                  <DeckButton accent='cyan' onClick={() => setOpen(open === t.id ? '' : t.id)}>
                    {open === t.id ? 'Hide bracket' : 'Bracket'}
                  </DeckButton>
                )}
              </div>
            </div>
            {open === t.id && <Bracket t={t} me={me} />}
          </div>
        ))}
      </PanelCard>
    </ModalShell>
  );
}
