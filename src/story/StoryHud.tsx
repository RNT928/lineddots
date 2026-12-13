import { collectibleById } from '../game/story/campaign';
import type { StoryLevel } from '../game/story/types';
import type { StoryHud as StoryHudState, StoryResultHud } from '../game/story/types';
import { STORY_REWARDS } from '../game/story/campaign';
import { recordLevelRun, loadStorySave } from '../game/story/save';
import { useEffect, useRef, useState } from 'react';
import './story.css';

// In-match mission panel: the objective, the clock, the record count and the
// boss bar. It reads the ~20 Hz HUD push (a shallow-stable slice), so it is
// cheap and never drives the 3D loop.
export function StoryObjective({ hud }: { hud: StoryHudState }) {
  const timer = hud.timeLeft !== null ? Math.max(0, Math.ceil(hud.timeLeft)) : null;
  return (
    <div className='story-objective'>
      <div className='story-objective-head'>
        <span className='story-objective-kicker'>Story · {hud.name}</span>
        {timer !== null && (
          <span className={`story-objective-clock ${timer <= 15 ? 'is-low' : ''}`}>
            {Math.floor(timer / 60)}:{String(timer % 60).padStart(2, '0')}
          </span>
        )}
      </div>
      <div className='story-objective-line'>{hud.objective}</div>
      <div className='story-objective-foot'>
        <span>
          ◈ {hud.collectibles}/{hud.collectiblesTotal}
        </span>
        {hud.gates > 0 && (
          <span>
            Beacons {hud.gate}/{hud.gates}
          </span>
        )}
        {hud.bossMax !== null && (
          <span className='story-boss'>
            {hud.bossHp ?? 0} of {hud.bossMax} cores left
          </span>
        )}
      </div>
      {hud.bossMax !== null && (
        <div className='story-boss-bar' aria-hidden='true'>
          {Array.from({ length: hud.bossMax }).map((_, i) => (
            <i key={i} className={i < (hud.bossMax ?? 0) - (hud.bossHp ?? 0) ? 'is-broken' : ''} />
          ))}
        </div>
      )}
      {hud.notice && <div className='story-objective-notice'>{hud.notice}</div>}
    </div>
  );
}

// The end-of-mission screen. Records the run once, then offers the hub or a
// retry. Everything is campaign-local: no stats POST, no online inventory.
export function StoryResults({
  level,
  result,
  onReturn,
  onRetry,
  onMenu,
}: {
  level: StoryLevel | null;
  result: StoryResultHud;
  onReturn: () => void;
  onRetry: () => void;
  onMenu: () => void;
}) {
  const saved = useRef(false);
  const [grant, setGrant] = useState<{ reward: string | null; newShards: string[] }>({
    reward: null,
    newShards: [],
  });
  // Written once per results screen, then shown: the save must not be touched
  // by a re-render, but the player has to see what the run just unlocked.
  useEffect(() => {
    if (saved.current || !level) return;
    saved.current = true;
    const run = recordLevelRun(loadStorySave(), level.id, result.won, result.collectibles);
    setGrant({ reward: run.reward, newShards: run.newCollectibles });
  }, [level, result]);

  const reward = grant.reward ? STORY_REWARDS[grant.reward] : null;
  return (
    <div className='story-results-backdrop' role='dialog' aria-modal='true' aria-label='Mission results'>
      <div className={`story-results ${result.won ? 'is-win' : 'is-loss'}`}>
        <div className='story-kicker'>{result.won ? 'Mission complete' : 'Signal lost'}</div>
        <h2>
          {result.won
            ? level?.goal === 'boss'
              ? `${level?.name ?? 'The boss'} defeated`
              : `${level?.name ?? 'Mission'} cleared`
            : 'Run failed'}
        </h2>
        <p className='story-results-reason'>{result.reason}</p>

        <div className='story-results-grid'>
          <div>
            <b>{formatTime(result.seconds)}</b>
            <span>time</span>
          </div>
          <div>
            <b>{result.kills}</b>
            <span>{level?.goal === 'clear' ? 'frags' : 'progress'}</span>
          </div>
          <div>
            <b>
              {result.collectibles.length}/{level?.collectibles.length ?? 0}
            </b>
            <span>records</span>
          </div>
        </div>

        {result.collectibles.length > 0 && (
          <ul className='story-results-shards'>
            {result.collectibles.map((id) => {
              const c = collectibleById(id);
              if (!c) return null;
              return (
                <li key={id}>
                  <b>{c.title}</b>
                  <span>{c.text}</span>
                </li>
              );
            })}
          </ul>
        )}

        {reward && <div className='story-results-reward'>Unlocked · {reward.name} — {reward.note}</div>}
        {!result.won && level?.goal === 'reach' && (
          <p className='story-results-tip'>The beacons are in order. Only the lit one counts.</p>
        )}
        {!result.won && level?.goal === 'shoot' && (
          <p className='story-results-tip'>Keep moving between shots. The clock is the real enemy.</p>
        )}

        <div className='story-actions story-actions-end'>
          <button type='button' className='story-btn story-btn-primary' onClick={onReturn}>
            Return to the hub
          </button>
          <button type='button' className='story-btn' onClick={onRetry}>
            Retry mission
          </button>
          <button type='button' className='story-btn story-btn-quiet' onClick={onMenu}>
            Main menu
          </button>
        </div>
      </div>
    </div>
  );
}

function formatTime(s: number): string {
  const total = Math.max(0, Math.floor(s));
  const m = Math.floor(total / 60);
  return `${m}:${String(total % 60).padStart(2, '0')}`;
}
