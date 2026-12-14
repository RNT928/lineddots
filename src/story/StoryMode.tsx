import { useMemo, useState } from 'react';
import {
  ALL_COLLECTIBLES,
  STORY_INTRO,
  STORY_NPCS,
  STORY_REWARDS,
  STORY_WORLDS,
  collectibleById,
  storyLevelsFor,
  worldPercent,
} from '../game/story/campaign';
import type { StoryLevel, StoryLine, StoryNpc, StorySpeaker } from '../game/story/types';
import {
  isLevelCleared,
  isLevelUnlocked,
  loadStorySave,
  markSeen,
  resetStorySave,
  type StorySave,
} from '../game/story/save';
import './story.css';

// The campaign hub. A world map, the five regions, the mission list for the
// selected region, the station's NPCs and the recovered archive. It is a
// menu surface, not a walkable space: every entry here launches a real level.
const GOAL_LABEL: Record<string, string> = {
  reach: 'movement route',
  clear: 'arena sweep',
  shoot: 'precision trial',
  boss: 'boss encounter',
};

const SPEAKER_NAME: Record<StorySpeaker, string> = {
  kestrel: 'Kestrel',
  warden: 'The Warden',
  vantage: 'Vantage',
  record: 'Recovered record',
};

function ShardRow({ id }: { id: string }) {
  const c = collectibleById(id);
  if (!c) return null;
  return (
    <li className='story-archive-row'>
      <span className='story-archive-dot' aria-hidden='true' />
      <span className='min-w-0'>
        <b>{c.title}</b>
        <span>{c.text}</span>
      </span>
    </li>
  );
}

function DialogueSheet({
  title,
  subtitle,
  lines,
  onClose,
}: {
  title: string;
  subtitle: string;
  lines: StoryLine[];
  onClose: () => void;
}) {
  const [i, setI] = useState(0);
  const line = lines[Math.min(i, lines.length - 1)];
  const last = i >= lines.length - 1;
  return (
    <div className='story-sheet-backdrop' role='dialog' aria-modal='true' aria-label={`${title} dialogue`}>
      <div className='story-sheet'>
        <div className='story-sheet-head'>
          <div>
            <div className='story-kicker'>{subtitle}</div>
            <div className='story-sheet-title'>{title}</div>
          </div>
          <button type='button' className='story-x' onClick={onClose} aria-label='Close dialogue'>
            ✕
          </button>
        </div>
        <p className='story-line'>
          <span className='story-line-who'>{SPEAKER_NAME[line.speaker]}</span>
          {line.text}
        </p>
        <div className='story-sheet-foot'>
          <span className='story-count'>
            {i + 1} / {lines.length}
          </span>
          <button
            type='button'
            className='story-btn story-btn-primary'
            onClick={() => (last ? onClose() : setI(i + 1))}
          >
            {last ? 'Close' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function StoryMode({
  onStartLevel,
  onClose,
}: {
  onStartLevel: (level: StoryLevel) => void;
  onClose: () => void;
}) {
  const [save, setSave] = useState<StorySave>(() => loadStorySave());
  const [world, setWorld] = useState(1);
  const [selected, setSelected] = useState<StoryLevel | null>(null);
  const [talking, setTalking] = useState<StoryNpc | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // First contact plays once, the first time the hub is opened.
  const [intro, setIntro] = useState(() => !loadStorySave().seen.includes('intro'));

  const data = useMemo(() => {
    const levelShards = save.collectibles.length;
    const totalShards = ALL_COLLECTIBLES.length;
    return { levelShards, totalShards, cleared: save.cleared.length };
  }, [save]);

  const activeWorld = STORY_WORLDS.find((w) => w.id === world) ?? STORY_WORLDS[0];
  const levels = storyLevelsFor(activeWorld.id);
  const npc = (id: string) => STORY_NPCS.find((n) => n.id === id) ?? null;

  const openDialogue = (who: StoryNpc) => {
    setTalking(who);
    setSave(markSeen(save, `npc:${who.id}`));
  };

  const selectWorld = (id: number) => {
    setWorld(id);
    setSelected(storyLevelsFor(id)[0] ?? null);
  };

  return (
    <div className='story-root'>
      <div className='story-shell'>
        <header className='story-header'>
          <div className='min-w-0'>
            <div className='story-kicker'>Lined · single player</div>
            <h1 className='story-title'>Story Mode</h1>
            <p className='story-sub'>
              The network is dark and something is still holding the doors. Find the relaying
              stations, recover what the crews left behind, and reach the Core.
            </p>
          </div>
          <div className='flex shrink-0 items-center gap-4'>
            <div className='story-stat'>
              <b>{data.cleared}</b>
              <span>levels cleared</span>
            </div>
            <div className='story-stat'>
              <b>
                {data.levelShards}/{data.totalShards}
              </b>
              <span>records found</span>
            </div>
            <button type='button' className='story-btn' onClick={onClose}>
              Back
            </button>
          </div>
        </header>

        <div className='story-body'>
          {/* ── region rail (the world map) ─────────────────────────────── */}
          <nav className='story-map' aria-label='World map'>
            {STORY_WORLDS.map((w, i) => {
              const pct = Math.round(worldPercent(w.id, save.cleared) * 100);
              const open = w.playable;
              return (
                <div key={w.id} className='story-map-node-wrap'>
                  {i > 0 && <span className={`story-map-link ${open ? '' : 'is-sealed'}`} aria-hidden='true' />}
                  <button
                    type='button'
                    className={`story-map-node ${world === w.id ? 'is-active' : ''} ${open ? '' : 'is-sealed'}`}
                    onClick={() => selectWorld(w.id)}
                    aria-current={world === w.id}
                  >
                    <span className='story-map-dot' style={{ background: w.accent }} aria-hidden='true' />
                    <span className='min-w-0'>
                      <b>
                        {w.id}. {w.name}
                      </b>
                      <span>{open ? (pct === 0 ? 'unvisited' : `${pct}% cleared`) : 'sealed'}</span>
                    </span>
                    {open && pct === 100 && <span className='story-map-done'>✓</span>}
                  </button>
                </div>
              );
            })}
          </nav>

          {/* ── selected region ─────────────────────────────────────────── */}
          <section className='story-main'>
            <div className='story-region'>
              <div>
                <div className='story-kicker'>{activeWorld.region}</div>
                <h2 className='story-region-title'>{activeWorld.name}</h2>
                <p className='story-sub'>{activeWorld.blurb}</p>
              </div>
              {!activeWorld.playable && (
                <div className='story-seal'>
                  <span className='story-seal-tag'>Sealed</span>
                  {activeWorld.sealNote}
                </div>
              )}
            </div>

            {activeWorld.playable ? (
              <ul className='story-levels'>
                {levels.map((l) => {
                  const cleared = isLevelCleared(save, l.id);
                  const unlocked = isLevelUnlocked(save, l.id);
                  const found = l.collectibles.filter((c) => save.collectibles.includes(c.id)).length;
                  return (
                    <li key={l.id}>
                      <button
                        type='button'
                        className={`story-level ${selected?.id === l.id ? 'is-active' : ''} ${unlocked ? '' : 'is-locked'}`}
                        onClick={() => setSelected(l)}
                      >
                        <span className='story-level-index'>{String(l.index).padStart(2, '0')}</span>
                        <span className='min-w-0 flex-1 text-left'>
                          <b>{l.name}</b>
                          <span>{l.blurb}</span>
                        </span>
                        <span className='story-level-meta'>
                          {cleared ? <span className='story-chip is-done'>cleared</span> : null}
                          {!unlocked ? <span className='story-chip is-locked'>locked</span> : null}
                          <span className='story-shards'>
                            {found}/{l.collectibles.length} ◈
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className='story-empty'>
                <p>
                  {activeWorld.sealNote} Restore the Outpost relay to open the next sector — the
                  campaign adds its missions as the network comes back online.
                </p>
              </div>
            )}

            {selected && activeWorld.playable && (
              <div className='story-detail'>
                <div className='story-detail-head'>
                  <div>
                    <div className='story-kicker'>
                      Mission {selected.index} · {GOAL_LABEL[selected.goal]}
                      {selected.timeLimit ? ` · ${selected.timeLimit}s limit` : ''}
                    </div>
                    <h3>{selected.name}</h3>
                  </div>
                  {isLevelCleared(save, selected.id) && <span className='story-chip is-done'>cleared</span>}
                </div>
                <p className='story-detail-brief'>{selected.brief}</p>
                <div className='story-detail-row'>
                  <span>Goal</span>
                  <b>
                    {selected.goal === 'reach'
                      ? 'Follow the beacons to the exit'
                      : selected.goal === 'clear'
                        ? `Frag ${selected.goalTarget} sentries`
                        : selected.goal === 'shoot'
                          ? `Break ${selected.goalTarget} relay spines`
                          : `Break ${selected.goalTarget} Warden cores`}
                  </b>
                </div>
                <div className='story-detail-row'>
                  <span>Records</span>
                  <b>
                    {selected.collectibles.filter((c) => save.collectibles.includes(c.id)).length}/
                    {selected.collectibles.length} recovered
                  </b>
                </div>
                {selected.reward && STORY_REWARDS[selected.reward] && (
                  <div className='story-detail-row'>
                    <span>Reward</span>
                    <b>
                      {STORY_REWARDS[selected.reward].name} — {STORY_REWARDS[selected.reward].kind}{' '}
                      cosmetic, story only
                    </b>
                  </div>
                )}
                <div className='story-actions'>
                  <button
                    type='button'
                    className='story-btn story-btn-primary'
                    disabled={!isLevelUnlocked(save, selected.id)}
                    onClick={() => onStartLevel(selected)}
                  >
                    {isLevelCleared(save, selected.id) ? 'Replay mission' : 'Enter mission'}
                  </button>
                  {selected.intro.length > 0 && (
                    <button
                      type='button'
                      className='story-btn'
                      onClick={() => {
                        setTalking({
                          id: 'brief',
                          name: selected.name,
                          role: 'Mission briefing',
                          accent: '#6fe3ff',
                          requires: null,
                          lines: selected.intro,
                        });
                      }}
                    >
                      Briefing
                    </button>
                  )}
                </div>
                {!isLevelUnlocked(save, selected.id) && (
                  <p className='story-lock-note'>Clear the previous mission in this region to open it.</p>
                )}
              </div>
            )}
          </section>

          {/* ── cast + archive ──────────────────────────────────────────── */}
          <aside className='story-side'>
            <div className='story-side-block'>
              <div className='story-side-head'>Station</div>
              <ul className='story-npcs'>
                {STORY_NPCS.map((n) => {
                  const open = !n.requires || save.cleared.includes(n.requires);
                  const npcName = npc(n.id)?.name ?? n.name;
                  return (
                    <li key={n.id}>
                      <button
                        type='button'
                        className={`story-npc ${open ? '' : 'is-locked'}`}
                        disabled={!open}
                        onClick={() => openDialogue(n)}
                      >
                        <span className='story-npc-avatar' style={{ borderColor: n.accent }}>
                          {npcName.slice(0, 1)}
                        </span>
                        <span className='min-w-0 text-left'>
                          <b>{open ? npcName : '???'}</b>
                          <span>{open ? n.role : 'Not on the line yet'}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {save.seen.some((s) => s.startsWith('npc:')) && (
                <p className='story-side-note'>New lines are marked once you have heard them.</p>
              )}
            </div>

            <div className='story-side-block story-side-archive'>
              <div className='story-side-head'>
                Archive <span>{save.collectibles.length}</span>
              </div>
              {save.collectibles.length === 0 ? (
                <p className='story-side-note'>
                  Nothing recovered yet. Green shards sit off the main route in every mission.
                </p>
              ) : (
                <ul className='story-archive'>
                  {save.collectibles.map((id) => (
                    <ShardRow key={id} id={id} />
                  ))}
                </ul>
              )}
            </div>

            <button
              type='button'
              className='story-btn story-btn-quiet'
              onClick={() => {
                if (confirmReset) {
                  setSave(resetStorySave());
                  setConfirmReset(false);
                  setSelected(null);
                } else setConfirmReset(true);
              }}
            >
              {confirmReset ? 'Tap again to erase campaign progress' : 'Reset campaign progress'}
            </button>
          </aside>
        </div>
      </div>

      {intro && (
        <DialogueSheet
          title='Kestrel'
          subtitle='First contact · relay station'
          lines={[...STORY_INTRO]}
          onClose={() => {
            setIntro(false);
            setSave(markSeen(save, 'intro'));
          }}
        />
      )}
      {talking && (
        <DialogueSheet
          title={talking.name}
          subtitle={talking.role}
          lines={talking.lines}
          onClose={() => setTalking(null)}
        />
      )}
    </div>
  );
}
