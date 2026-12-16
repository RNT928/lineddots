import { memo, useState } from 'react';
import {
  MELEE_INFO,
  TEAM_NAMES,
  UTILITY_INFO,
  WEAPONS,
  type GameMode,
  type GunLoadout,
  type LoadoutSlot,
  type MeleeId,
  type UtilityId,
  type WeaponId,
} from '../game/constants';
import { OFFLINE_XP_SCALE, XP_PER_HEADSHOT, XP_PER_KILL, XP_PER_STREAK } from '../game/progression';
import type { BombHud, KillConfirm, ModeState, PlayerScore } from '../game/types';
import { useHudSlice } from '../hud-store';
import { ordinal, standingOf } from './match-info';

// Quake-style HUD pieces: the score boxes (big numerals, top-centre), the
// compact killfeed, the Tab scoreboard, and the "Fight!" call. All are plain
// presentational components: the store-connected wrappers live with the HUD
// layout in LinedClient, and every animation is CSS keyed by an id or a
// value (src/hud.css) — nothing here re-renders per frame.

export type HudMatchInfo = {
  mapName: string;
  modeLine: string; // "Free-for-all · first to 25 frags"
  fragLimit: number | null;
};

/* ── Score boxes ────────────────────────────────────────────────────────── */

function ScoreBox({ value, label, tone }: { value: number; label: string; tone: 'self' | 'other' | 'red' | 'blue' }) {
  return (
    <div className={`hud-panel hud-sbox hud-sbox-${tone}`}>
      {/* Keyed on the value: every frag ticks the numeral in. */}
      <span key={value} className='hud-sbox-num hud-tick hud-tick-center'>
        {value}
      </span>
      <span className='hud-sbox-label'>{label}</span>
    </div>
  );
}

// You vs the best other player (FFA / Duel), or Red vs Blue (TDM), with the
// frag limit under them. Your box carries your placement.
export const ScoreBoxes = memo(function ScoreBoxes({
  scores,
  mode,
  teamScores,
  localTeam,
  fragLimit,
  modeState,
  localGgTier,
}: {
  scores: PlayerScore[];
  mode: GameMode;
  teamScores: [number, number] | null;
  localTeam: number | null;
  fragLimit: number | null;
  modeState: ModeState | null;
  localGgTier: number;
}) {
  let boxes: React.ReactNode;
  if ((mode === 'tdm' || mode === 'ctf') && teamScores) {
    boxes = ([0, 1] as const).map((t) => (
      <ScoreBox
        key={t}
        value={teamScores[t]}
        label={localTeam === t ? `${TEAM_NAMES[t]} · you` : TEAM_NAMES[t]}
        tone={t === 0 ? 'red' : 'blue'}
      />
    ));
  } else {
    const st = standingOf(scores);
    if (!st || st.of < 2) return null;
    boxes = (
      <>
        <ScoreBox value={st.frags} label={st.tied ? `Tied ${ordinal(st.place)}` : ordinal(st.place)} tone='self' />
        <ScoreBox value={st.leaderFrags} label={st.leaderName} tone='other' />
      </>
    );
  }
  // Mode-specific line under the boxes (the frag limit is meaningless in the
  // objective modes; LMS shows the survivors, Gun Game your ladder step).
  let objective: string | null = null;
  if (mode === 'ctf') {
    objective = `First to ${modeState?.ctf?.toWin ?? 3} captures`;
  } else if (mode === 'lms') {
    objective = `${modeState?.lms?.alive ?? 0} alive · no respawns`;
  } else if (mode === 'gungame') {
    objective = `Tier ${localGgTier} / ${modeState?.gungame?.toWin ?? 10}`;
  } else if (fragLimit != null) {
    objective = `First to ${fragLimit}`;
  }
  return (
    <div className='absolute inset-x-0 top-3 flex flex-col items-center'>
      <div className='flex items-stretch gap-[3px]'>{boxes}</div>
      {objective && <div className='hud-panel hud-sbox-limit'>{objective}</div>}
      {mode === 'ctf' && modeState?.ctf && (
        <div className='hud-panel hud-sbox-limit mt-1 flex gap-3'>
          {modeState.ctf.flags.map((f) => (
            <span key={f.team} style={{ color: f.team === 0 ? '#ff8f8f' : '#8fb6ff' }}>
              {TEAM_NAMES[f.team]} flag {f.state === 'base' ? 'home' : f.state === 'dropped' ? 'dropped' : 'taken'}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});

/* ── Health + current weapon ────────────────────────────────────────────── */

// Quake-style vitals: your remaining HP bottom-left, the active weapon and the
// 1/2/3 slot list bottom-right. Presentational — the store wrapper in
// LinedClient selects primitives, so this only re-renders when HP or the
// weapon actually changes.
export const Vitals = memo(function Vitals({
  health,
  maxHealth,
  weapon,
  slot,
  loadout,
  slotCooldowns,
  melee,
  utility,
  guardOn,
  shieldHits,
  utilityCharges,
  utilityRecharge,
  blind,
  blockedFlash,
  ammo,
  magSize,
  reloading,
  reloadProgress,
}: {
  health: number;
  maxHealth: number;
  weapon: WeaponId;
  slot: LoadoutSlot;
  loadout: GunLoadout;
  slotCooldowns: Record<LoadoutSlot, number>;
  melee: MeleeId;
  utility: UtilityId;
  guardOn: boolean;
  shieldHits: number; // hits the shield has left (0 = broken)
  utilityCharges: number;
  utilityRecharge: number; // 0..1 toward the next charge
  blind: number; // 0..1 white-out from a flashbang
  blockedFlash: number; // event id of the last blocked hit (0 = never)
  ammo: number;
  magSize: number;
  reloading: boolean;
  reloadProgress: number;
}) {
  const hp = Math.max(0, Math.min(maxHealth, Math.round(health)));
  const pct = maxHealth > 0 ? (hp / maxHealth) * 100 : 0;
  const tone = pct > 60 ? '#7cf3a0' : pct > 30 ? '#ffd36e' : '#ff7a7a';
  // The active slot's readout: guns come from the weapon table; the melee and
  // the utility name their own picks (slot 4 also shows its charge).
  const held =
    slot === 'utility' ? UTILITY_INFO[utility].name : slot === 'melee' ? MELEE_INFO[melee].name : WEAPONS[weapon].name;
  // Magazine readout — only for the two gun slots (melee and utility have none).
  const gunSlot = slot === 'primary' || slot === 'secondary';
  const low = magSize > 0 && ammo <= Math.max(1, Math.ceil(magSize * 0.25));
  const shieldBroken = melee === 'shield' && shieldHits <= 0;
  const meleeLabel = melee === 'shield' ? (shieldBroken ? 'Shield broken' : `Shield \u00d7${shieldHits}`) : MELEE_INFO[melee].name;
  const utilityLabel = utilityCharges > 0 ? `${UTILITY_INFO[utility].name} \u00d7${utilityCharges}` : UTILITY_INFO[utility].name;
  const slots: { id: LoadoutSlot; key: number; label: string; broken?: boolean }[] = [
    { id: 'primary', key: 1, label: WEAPONS[loadout.primary].name.replace('Pulse ', '') },
    { id: 'secondary', key: 2, label: WEAPONS[loadout.secondary].name.replace('Pulse ', '') },
    { id: 'melee', key: 3, label: meleeLabel, broken: shieldBroken },
    { id: 'utility', key: 4, label: utilityLabel },
  ];
  return (
    <>
      <div className='pointer-events-none absolute bottom-5 left-5 flex flex-col gap-1.5'>
        <div
          className='hud-plate clip-deck-sm flex items-end gap-2.5 border-l-[3px] px-3.5 pb-1.5 pt-2'
          style={{ borderLeftColor: tone }}
        >
          <span className='font-display text-[36px] font-bold leading-none tabular-nums' style={{ color: tone }}>
            {hp}
          </span>
          <span className='pb-1 font-display text-[13px] font-bold uppercase tracking-[0.14em] text-white/50'>
            Health
          </span>
        </div>
        <div className='h-[6px] w-[180px] overflow-hidden bg-black/60'>
          <div
            className='h-full transition-[width] duration-150'
            style={{ width: `${pct}%`, background: tone }}
          />
        </div>
      </div>
      {/* Sits above the rail/dash/air pips in the bottom-right corner. */}
      <div className='pointer-events-none absolute bottom-[88px] right-6 hud-plate clip-deck-sm px-3.5 py-2.5 text-right'>
        <div className='font-display text-[16px] font-bold uppercase leading-none tracking-[0.06em] text-white/90'>
          {held}
        </div>
        {guardOn && (
          <div
            className={`ml-auto mt-1 w-fit border px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-[0.12em] ${
              melee === 'shield' ? 'border-amber-300/60 text-amber-200' : 'border-cyan-300/60 text-cyan-200'
            }`}
          >
            Guard
          </div>
        )}
        {gunSlot && (
          <div className='mt-1 flex items-baseline justify-end gap-1 font-display tabular-nums leading-none'>
            <span
              className={`text-[30px] font-bold ${ammo === 0 ? 'text-rose-300' : low ? 'text-amber-300' : 'text-white'}`}
            >
              {ammo}
            </span>
            <span className='text-[14px] font-semibold text-white/40'>/ {magSize}</span>
          </div>
        )}
        {reloading && (
          <div className='ml-auto mt-1 h-[4px] w-[112px] overflow-hidden bg-white/10'>
            <div
              className='h-full bg-cyan-300'
              style={{ width: `${Math.round(reloadProgress * 100)}%` }}
            />
          </div>
        )}
        {slot === 'utility' && utilityCharges <= 0 && (
          <div className='ml-auto mt-1 h-[4px] w-[112px] overflow-hidden bg-white/10'>
            <div
              className='h-full bg-amber-300/70'
              style={{ width: `${Math.round(Math.max(0, Math.min(1, utilityRecharge)) * 100)}%` }}
            />
          </div>
        )}
        <div className='mt-1.5 grid grid-cols-2 justify-items-end gap-x-2.5 gap-y-1 font-display text-[11px] font-semibold uppercase leading-none tracking-[0.06em]'>
          {slots.map((s) => {
            const active = s.id === slot;
            const empty = (s.id === 'utility' && utilityCharges <= 0) || s.broken;
            const cooling = slotCooldowns[s.id] > 0.05;
            return (
              <span
                key={s.id}
                className={
                  active
                    ? s.broken
                      ? 'text-rose-300'
                      : 'text-cyan-200'
                    : cooling
                      ? 'text-amber-200/70'
                      : s.broken
                        ? 'text-rose-300/45'
                        : empty
                          ? 'text-white/20'
                          : 'text-white/40'
                }
              >
                <span
                  className={`mr-1 inline-block px-[3px] ${
                    active ? 'bg-cyan-300 text-[#03181c]' : 'bg-white/10 text-white/50'
                  }`}
                >
                  {s.key}
                </span>
                {s.label}
                {cooling && <span className='ml-1 tabular-nums text-white/35'>{slotCooldowns[s.id].toFixed(1)}</span>}
              </span>
            );
          })}
        </div>
      </div>
      <BlindOverlay blind={blind} />
      <BlockedFlash id={blockedFlash} />
    </>
  );
});

/* ── Flashbang white-out + blocked-hit call ──────────────────────────────── */

// A flashbang's effect is a plain white layer over the view whose opacity is the
// blind value the engine computed (range + how much you were looking at it). It
// is gameplay, not juice, so it does not fade out early under reduced effects —
// only its opacity moves. Sits under the scoreboard/results plates.
const BlindOverlay = memo(function BlindOverlay({ blind }: { blind: number }) {
  const a = Math.max(0, Math.min(1, blind));
  if (a <= 0.005) return null;
  return (
    <div
      aria-hidden
      className='pointer-events-none absolute inset-0 z-20 bg-white'
      style={{ opacity: a }}
    />
  );
});

// "BLOCKED" on a guarded hit: one small centre print, keyed on the event id so
// each block restarts the animation (CSS only).
const BlockedFlash = memo(function BlockedFlash({ id }: { id: number }) {
  if (!id) return null;
  return (
    <div className='pointer-events-none absolute inset-x-0 bottom-[56%] z-20 flex justify-center px-6'>
      <div key={id} className='hud-blocked hud-cprint-sub'>
        Blocked
      </div>
    </div>
  );
});

/* ── Bomb Defusal objective HUD ─────────────────────────────────────────── */

// Round score, clock and spike status for the 5v5 bomb mode. Self-positioned
// (top-centre under the frag boxes + a bottom-centre hold prompt) so it can be
// mounted anywhere in the HUD root. Presentational only: the engine pushes a
// BombHud on the normal ~20 Hz HUD channel and every number here is read from
// it — no timers of our own run in React.
const BOMB_ATTACK = '#ffb35a';
const BOMB_DEFEND = '#7cd4ff';

function bombClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function BombSide({
  name,
  wins,
  toWin,
  you,
  tone,
}: {
  name: string;
  wins: number;
  toWin: number;
  you: boolean;
  tone: string;
}) {
  const pips = Math.max(1, toWin);
  return (
    <div className={`hud-bomb-side${you ? ' is-you' : ''}`} style={{ '--bomb-tone': tone } as React.CSSProperties}>
      <div className='hud-bomb-side-head'>
        <span className='hud-bomb-side-name'>{name}</span>
        {you && <span className='hud-bomb-you'>You</span>}
      </div>
      <span className='hud-bomb-score'>{wins}</span>
      <span className='hud-bomb-pips' aria-label={`${wins} of ${pips} rounds won`}>
        {Array.from({ length: pips }, (_, i) => (
          <i key={i} className={`hud-bomb-pip${i < wins ? ' is-on' : ''}`} />
        ))}
      </span>
    </div>
  );
}

export const BombObjective = memo(function BombObjective({ bomb, touch = false }: { bomb: BombHud; touch?: boolean }) {
  const siteName = bomb.site ? bomb.site.replace(/^site\s*/i, '').toUpperCase() : null;
  const low = bomb.timer <= 10 && (bomb.phase === 'live' || bomb.phase === 'planted');
  let status: string;
  let tone: 'spike' | 'warn' | 'neutral' | 'calm' = 'neutral';
  if (bomb.phase === 'roundOver') {
    status = 'Round over';
    tone = 'calm';
  } else if (bomb.phase === 'freeze') {
    status = `Round ${bomb.round} — get ready`;
    tone = 'calm';
  } else if (bomb.planted) {
    status = `Spike planted${siteName ? ` · site ${siteName}` : ''}`;
    tone = 'spike';
  } else if (bomb.spikeDropped) {
    status = 'Spike dropped';
    tone = 'warn';
  } else if (bomb.youCarry) {
    status = 'You have the spike';
    tone = 'warn';
  } else if (bomb.attacker) {
    status = siteName ? `Plant at site ${siteName}` : 'Spike secured · plant at A or B';
  } else {
    status = 'Defend the sites';
  }
  const action = bomb.prompt ?? (bomb.attacker ? 'plant' : 'defuse');
  const showPrompt = bomb.prompt !== null || bomb.progress > 0 || bomb.youDead;
  const progress = Math.max(0, Math.min(1, bomb.progress));
  return (
    <>
      <div className='hud-bomb-wrap'>
        <div className='hud-bomb-top hud-panel' role='group' aria-label={`Bomb defusal round ${bomb.round}`}>
          <BombSide name='Attack' wins={bomb.score[0]} toWin={bomb.toWin} you={bomb.attacker} tone={BOMB_ATTACK} />
          <div className='hud-bomb-centre'>
            <span className={`hud-bomb-clock${low ? ' is-low' : ''}${bomb.planted ? ' is-fuse' : ''}`}>
              {bombClock(bomb.timer)}
            </span>
            <span className='hud-bomb-round'>Round {bomb.round}</span>
          </div>
          <BombSide name='Defend' wins={bomb.score[1]} toWin={bomb.toWin} you={!bomb.attacker} tone={BOMB_DEFEND} />
        </div>
        <div className={`hud-bomb-status is-${tone}`}>
          <span className='hud-bomb-dot' aria-hidden='true' />
          <span>{status}</span>
        </div>
        {bomb.message && <div className='hud-bomb-msg'>{bomb.message}</div>}
      </div>
      {showPrompt && (
        <div className='hud-bomb-prompt hud-panel' data-action={action}>
          {bomb.youDead ? (
            <div className='hud-bomb-dead'>Eliminated — round in progress</div>
          ) : (
            <>
              <div className='hud-bomb-prompt-row'>
                {!touch && <span className='hud-bomb-key'>E</span>}
                <span>{action === 'defuse' ? 'Hold to defuse' : 'Hold to plant'}</span>
                <span className='hud-bomb-pct'>{Math.round(progress * 100)}%</span>
              </div>
              <div className='hud-bomb-bar'>
                <i key={`${action}-${bomb.progress > 0 ? 1 : 0}`} style={{ width: `${progress * 100}%` }} />
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
});

/* ── Killfeed + Tab scoreboard ──────────────────────────────────────────── */

// Extracted into src/ui/hud/ (killfeed.tsx, scoreboard.tsx); re-exported so
// existing imports keep working.
export { Killfeed } from './hud/killfeed';
export { QuakeScoreboard } from './hud/scoreboard';

/* ── Fight! ─────────────────────────────────────────────────────────────── */

// The warmup's last word: one CSS stamp-and-fade, unmounted on animation end.
export function FightCall({ onDone }: { onDone: () => void }) {
  return (
    <div className='pointer-events-none absolute inset-x-0 top-[36%] flex justify-center'>
      <span className='hud-fight' onAnimationEnd={onDone}>
        Fight!
      </span>
    </div>
  );
}

/* ── XP ticker ──────────────────────────────────────────────────────────── */

// Frags landing inside this window stack into one running "+N" (CoD style).
const XP_CHAIN_MS = 1400;

type XpTickState = {
  id: number; // the KillConfirm id this tick answers (0 = none yet)
  total: number; // running total of the current chain
  at: number; // performance.now() of the last frag in the chain
  lastBest: number; // best streak already paid for
  headshot: boolean;
  streak: boolean;
};

// A small "+16 XP" beside the crosshair on every frag, the XP counterpart of
// the centre-print. A PRESENTATIONAL ESTIMATE from the progression constants
// (kill + headshot + each new best-streak step, halved offline): the server
// computes the real number at match end, and bonuses like the win, accuracy
// or first-win only land there. One CSS animation keyed by the chain step
// (.hud-xp in src/hud.css); React re-renders only when a frag lands.
export const XpTicker = memo(function XpTicker({
  confirm,
  bestStreak,
  offline,
}: {
  confirm: KillConfirm | null;
  bestStreak: number;
  offline: boolean;
}) {
  const [st, setSt] = useState<XpTickState>(() => ({
    id: confirm?.id ?? 0,
    total: 0,
    at: 0,
    lastBest: bestStreak,
    headshot: false,
    streak: false,
  }));
  // Derived from props during render (the documented "previous props" pattern):
  // a new confirm id is a new frag; a best streak that went DOWN is a new match.
  let cur = st;
  if (confirm && confirm.id !== st.id) {
    const scale = offline ? OFFLINE_XP_SCALE : 1;
    const steps = Math.max(0, bestStreak - st.lastBest);
    const raw = XP_PER_KILL + (confirm.headshot ? XP_PER_HEADSHOT : 0) + steps * XP_PER_STREAK;
    const xp = Math.max(1, Math.round(raw * scale));
    const now = performance.now();
    cur = {
      id: confirm.id,
      total: st.total > 0 && now - st.at < XP_CHAIN_MS ? st.total + xp : xp,
      at: now,
      lastBest: bestStreak,
      headshot: confirm.headshot,
      streak: steps > 0 && bestStreak >= 2,
    };
    setSt(cur);
  } else if (bestStreak < st.lastBest) {
    cur = { ...st, lastBest: bestStreak };
    setSt(cur);
  }
  if (!confirm || cur.total <= 0) return null;
  const tags = [cur.headshot && 'Headshot', cur.streak && 'Streak'].filter(Boolean).join(' · ');
  return (
    <div className='hud-xp-anchor'>
      <div key={cur.id} className='hud-xp'>
        <span className='hud-xp-num'>+{cur.total}</span>
        <span className='hud-xp-unit'>XP</span>
        {tags && <div className='hud-xp-tag'>{tags}</div>}
      </div>
    </div>
  );
});

// Store-connected ticker, ready to mount inside the HUD root next to the frag
// centre-print. `enabled` = false for matches that never grant XP (weekly
// challenge, training range); spectators never frag, so they never see it.
export function HudXpTicker({ enabled = true }: { enabled?: boolean }) {
  const confirm = useHudSlice((s) => s.killConfirm);
  const bestStreak = useHudSlice((s) => s.bestStreak);
  const offline = useHudSlice((s) => s.netStatus === 'off');
  const training = useHudSlice((s) => s.training !== null);
  if (!enabled || training) return null;
  return <XpTicker confirm={confirm} bestStreak={bestStreak} offline={offline} />;
}
