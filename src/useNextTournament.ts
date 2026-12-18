import { useEffect, useState } from 'react';
import { apiFetch } from './backend';
import type { TournamentWire } from './game/tournaments';

const FALLBACK = '5 daily, win rewards';

export function useTournamentTeaser(enabled: boolean): string {
  const [list, setList] = useState<TournamentWire[]>([]);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await apiFetch('/api/tournaments');
        if (r.ok && alive) setList(((await r.json()) as { tournaments: TournamentWire[] }).tournaments);
      } catch {
        return;
      }
      if (alive) setNow(Date.now());
    };
    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [enabled]);

  if (list.some((t) => t.myRoom)) return 'Your match is ready!';
  const live = list.find((t) => t.status === 'live' && t.joined);
  if (live) return 'You are in a live tournament';
  const next = list.find((t) => t.status === 'open');
  if (!next) return FALLBACK;
  const mins = Math.max(0, Math.ceil((next.startsAt - now) / 60_000));
  const when = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
  return next.joined ? `You're in · starts in ${when}` : `Next starts in ${when}`;
}
