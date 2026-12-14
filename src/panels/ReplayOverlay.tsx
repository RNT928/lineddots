import { apiFetch, replayApiFetch } from '../backend';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Settings } from '../app-types';
import { useModalStack } from '../deck-core';
import { DeckButton, SegButton, UtilButton } from '../deck';
import { ReplayViewer, type ReplayViewerState } from '../game/replay-viewer';
import { decodeReplay, type ReplayData, type ReplayKill } from '../game/replay-codec';
import { replayShareUrl, uploadReplayForShare, downloadReplayFile, copyToClipboard } from '../game/replay-share';
import { CanvasClipRecorder, clipFileName, clipSupported, saveClip } from '../game/clip-recorder';
import { mapById } from '../game/map';
import { fmtChallengeTime } from './shared';

// Full-screen rewatch of a recorded run (first-person, scrubbable). Opens either
// a weekly-challenge entry (`playerId`) or a shared link (`shareId`); either way
// the bytes it fetched can be published as a permanent share link.
const REPLAY_SPEEDS = [0.25, 0.5, 1, 2] as const;
const SKIP_SEC = 5; // ←/→ nudge
const KILL_LEAD_SEC = 0.2; // land just before the shot so you see it

export function ReplayViewerOverlay({
  playerId,
  shareId,
  matchReplayId,
  playerName,
  settings,
  admin = false,
  onClose,
}: {
  playerId?: string;
  shareId?: string;
  matchReplayId?: string;
  playerName: string;
  settings: Settings;
  admin?: boolean;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<ReplayViewer | null>(null);
  const [state, setState] = useState<ReplayViewerState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isFs, setIsFs] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  // What the run itself holds: the map + every kill in it (the scrubber's tick
  // marks and the kill feed are drawn from this, not from live state).
  const [info, setInfo] = useState<{ mapId: string; kills: ReplayKill[]; frags: number } | null>(null);
  // Sharing. A replay opened by link already has a link; a fresh share fills
  // `createdLink` in. (Derived in render, so a route change never leaves a stale
  // link behind.)
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const link = createdLink ?? (shareId ? replayShareUrl(shareId) : null);
  const [sharing, setSharing] = useState(false);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  // Clip export: records the canvas through the browser's own encoder, so a
  // replay becomes a store/social video without a screen recorder.
  const recorderRef = useRef<CanvasClipRecorder | null>(null);
  const recordingRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [clipMsg, setClipMsg] = useState<string | null>(null);
  // "Make trailer" (admins): the cinematic camera cut down to the run's best
  // frags and rendered straight to a video file. The cinema camera belongs to
  // the trailer now — there is no separate toggle for it.
  const [trailerBusy, setTrailerBusy] = useState(false);
  const trailerRef = useRef(false);
  // Whole-replay export: exact output size + frame rate, one press, no need to
  // play the run through first.
  const [exportRes, setExportRes] = useState('1920x1080');
  const [exportFps, setExportFps] = useState(60);
  const [exporting, setExporting] = useState(false);
  const bytesRef = useRef<Uint8Array | null>(null);
  const sharingRef = useRef(false);
  // Snapshot the graphics settings once so the viewer matches the game's look
  // without re-creating on every settings change mid-watch.
  const gfxRef = useRef({
    fov: settings.fov,
    resolutionScale: settings.resolutionScale,
    lowSpec: settings.lowSpec,
    volume: settings.volume,
    sfxVolume: settings.sfxVolume,
    announcerVolume: settings.announcerVolume,
    announcerEnabled: settings.announcerEnabled,
    announcerPack: settings.announcerPack,
  });
  // onClose changes identity on every parent (Lobby) re-render — keep it in a ref
  // so the viewer effect can depend only on the replay identity. Otherwise the
  // Lobby's polling re-renders would tear down + recreate the viewer mid-watch,
  // snapping playback back to 0.
  const onCloseRef = useRef(onClose);
  // Stable handles for the keyboard handler (registered once per replay).
  const killsRef = useRef<ReplayKill[]>([]);
  const tRef = useRef(0);
  const durationRef = useRef(0);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    killsRef.current = info?.kills ?? [];
  }, [info]);
  useEffect(() => {
    tRef.current = state?.t ?? 0;
    durationRef.current = state?.duration ?? 0;
  }, [state?.t, state?.duration]);
  // Sit on top of the modal stack so the Weekly dialog underneath ignores the
  // Escape that closes this viewer (instead of both closing at once).
  useModalStack();

  useEffect(() => {
    let cancelled = false;
    let viewer: ReplayViewer | null = null;
    (async () => {
      try {
        // A shared replay or a stored match replay may live on the replays
        // container; the weekly challenge replay is an API route on the site.
        const shared = !!(shareId || matchReplayId);
        const source = shareId
          ? `/api/replays/${encodeURIComponent(shareId)}`
          : matchReplayId
            ? `/api/match-replays/${encodeURIComponent(matchReplayId)}`
            : `/api/challenge/weekly/replay?player=${encodeURIComponent(playerId ?? '')}`;
        const res = shared
          ? await replayApiFetch(source)
          : await apiFetch(source, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('unavailable');
        const buf = await res.arrayBuffer();
        // Keep the bytes: sharing and downloading are both "hand these back".
        const bytes = new Uint8Array(buf);
        bytesRef.current = bytes;
        let data: ReplayData;
        try {
          data = decodeReplay(bytes);
        } catch {
          throw new Error('corrupt');
        }
        if (cancelled) return;
        setInfo({
          mapId: data.mapId,
          kills: data.kills,
          frags: data.kills.filter((k) => k.killerId === data.localId).length,
        });
        if (!canvasRef.current) return;
        viewer = new ReplayViewer(
          canvasRef.current,
          data,
          (s) => {
            if (!cancelled) setState(s);
          },
          gfxRef.current,
        );
        viewerRef.current = viewer;
        await viewer.start(); // starts paused on the first frame
      } catch {
        if (!cancelled) setError('This replay could not be loaded.');
      }
    })();
    return () => {
      cancelled = true;
      viewer?.dispose();
      viewerRef.current = null;
    };
  }, [playerId, shareId, matchReplayId]);

  // Jump to the neighbouring kill, landing a beat before the shot.
  const jumpKill = useCallback((dir: 1 | -1) => {
    const list = killsRef.current;
    const now = tRef.current;
    const target =
      dir > 0
        ? list.find((k) => k.t > now + 0.05)
        : [...list].reverse().find((k) => k.t < now - 0.05);
    if (!target) return;
    const at = Math.max(0, target.t - KILL_LEAD_SEC);
    viewerRef.current?.seek(at);
  }, []);

  // Esc closes (or exits fullscreen first); Space toggles play; ←/→ scrub 5 s,
  // Shift+←/→ step kill to kill.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) return; // browser handles fullscreen exit
        onCloseRef.current();
      } else if (e.code === 'Space') {
        e.preventDefault();
        viewerRef.current?.togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        e.preventDefault();
        if (e.shiftKey) jumpKill(dir);
        else {
          const end = durationRef.current || 0;
          const at = Math.max(0, Math.min(end || Infinity, tRef.current + dir * SKIP_SEC));
          viewerRef.current?.seek(at);
        }
      }
    };
    const onFsChange = () => setIsFs(!!document.fullscreenElement);
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [jumpKill]);

  // Once the scene is loaded + the first frame is rendering (behind the black
  // cover), run a short 3-2-1 countdown, then auto-play. The cover masks the
  // initial load/first-frame warm-up so the rewatch never flashes a blank frame.
  const ready = state?.ready ?? false;
  const startedRef = useRef(false);
  useEffect(() => {
    if (!ready || error || startedRef.current) return;
    startedRef.current = true;
    let n = 3;
    setCountdown(n);
    const id = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(id);
        setCountdown(null);
        viewerRef.current?.play();
      } else {
        setCountdown(n);
      }
    }, 700);
    return () => clearInterval(id);
  }, [ready, error]);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  }, []);

  // Publish (once) and copy the link. A replay opened by share link already has
  // one, so re-sharing is just a copy.
  const onShare = useCallback(async () => {
    if (sharingRef.current) return;
    let url = link;
    if (!url) {
      const bytes = bytesRef.current;
      if (!bytes) return;
      sharingRef.current = true;
      setSharing(true);
      setShareMsg(null);
      try {
        url = replayShareUrl(await uploadReplayForShare(bytes));
        setCreatedLink(url);
      } catch (err) {
        sharingRef.current = false;
        setSharing(false);
        setShareMsg(
          err instanceof Error && err.message === 'login'
            ? 'Log in to share this replay.'
            : 'Could not create a link.',
        );
        return;
      }
      sharingRef.current = false;
      setSharing(false);
    }
    const copied = await copyToClipboard(url);
    setShareMsg(copied ? 'Link copied' : 'Copy the link below');
    // Clipboard API can be blocked (permissions, iframe); never lose the link.
    if (!copied) window.prompt('Copy this replay link', url);
  }, [link]);

  const onDownload = useCallback(() => {
    const bytes = bytesRef.current;
    if (!bytes) return;
    const map = info?.mapId ?? 'replay';
    downloadReplayFile(bytes, `lined-${map}-${shareId ?? playerId ?? 'run'}.igr`);
  }, [info?.mapId, shareId, playerId]);

  const stopClip = useCallback(async () => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    recordingRef.current = false;
    setRecording(false);
    if (!rec) return;
    const blob = await rec.stop();
    if (!blob.size) {
      setClipMsg('Clip came out empty');
      return;
    }
    saveClip(blob, clipFileName(info?.mapId ?? 'replay', rec.format.ext));
    setClipMsg(`Clip saved · ${(blob.size / 1e6).toFixed(1)} MB`);
  }, [info?.mapId]);

  // Render the whole replay straight to a file at the chosen size and rate,
  // first-person: the trailer is the tool that films it cinematically.
  const onExport = useCallback(async () => {
    const viewer = viewerRef.current;
    if (!viewer || exporting) return;
    const [w, h] = exportRes.split('x').map(Number);
    setExporting(true);
    setClipMsg(null);
    try {
      const { blob, format } = await viewer.exportClip({
        width: w,
        height: h,
        fps: exportFps,
        cinematic: false,
      });
      saveClip(blob, clipFileName(info?.mapId ?? 'replay', format.ext));
      setClipMsg(`Export saved · ${(blob.size / 1e6).toFixed(1)} MB · ${w}×${h} ${exportFps} fps`);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setClipMsg(code === 'unsupported' ? 'This browser cannot record a clip' : 'Export failed');
    } finally {
      setExporting(false);
    }
  }, [exporting, exportRes, exportFps, info]);

  // Admins only: one press turns the replay into a trailer — the cinema camera,
  // the star's best frags cut head to tail, letterboxed, with title and end
  // cards. 1080p60, one file, straight into the downloads folder.
  const onMakeTrailer = async () => {
    const viewer = viewerRef.current;
    if (!viewer || trailerRef.current) return;
    trailerRef.current = true;
    setTrailerBusy(true);
    setClipMsg(null);
    try {
      const { blob, format } = await viewer.exportTrailer({ width: 1920, height: 1080, fps: 60 });
      saveClip(blob, clipFileName(`trailer-${info?.mapId ?? 'replay'}`, format.ext));
      setClipMsg(`Trailer saved · ${(blob.size / 1e6).toFixed(1)} MB`);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setClipMsg(
        code === 'unsupported'
          ? 'This browser cannot record a video'
          : code === 'empty'
            ? 'This replay has no frags to cut'
            : 'Trailer failed',
      );
    } finally {
      trailerRef.current = false;
      setTrailerBusy(false);
    }
  };

  const toggleClip = useCallback(() => {
    if (recordingRef.current) {
      void stopClip();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!clipSupported()) {
      setClipMsg('This browser cannot record a clip');
      return;
    }
    try {
      recorderRef.current = new CanvasClipRecorder(canvas);
    } catch {
      setClipMsg('This browser cannot record a clip');
      return;
    }
    recordingRef.current = true;
    setRecording(true);
    setClipMsg(null);
    // A still frame is a wasted take — start the run with the recording.
    viewerRef.current?.play();
  }, [stopClip]);

  // A take ends with the run: save instead of recording a frozen end frame.
  useEffect(() => {
    if (state?.atEnd && recordingRef.current) void stopClip();
  }, [state?.atEnd, stopClip]);

  // Leaving mid-take must not leave a capture stream holding the canvas.
  useEffect(() => () => {
    recorderRef.current?.dispose();
    recorderRef.current = null;
  }, []);

  const duration = state?.duration ?? 0;
  const t = state?.t ?? 0;
  const exportPct = duration > 0 ? Math.min(99, Math.round((t / duration) * 100)) : 0;
  const playing = state?.playing ?? false;
  const kills = info?.kills ?? [];
  const mapName = info ? mapById(info.mapId)?.name ?? info.mapId : '';
  // The last few frags up to the playhead — a kill feed you can scrub through.
  const recent = kills.filter((k) => k.t <= t + 0.001).slice(-4).reverse();
  // Cover the canvas (black) until the scene is loaded AND the intro countdown has
  // finished — masks the initial load + first-frame warm-up so it never flashes.
  const showCover = !!error || !ready || countdown !== null;

  // Portal to <body> so the overlay escapes the modal's clip-path / transform
  // (which otherwise traps a position:fixed child into a tiny clipped square).
  return createPortal(
    <div ref={rootRef} className='fixed inset-0 z-[200] flex flex-col bg-black font-mono'>
      <canvas ref={canvasRef} className='absolute inset-0 block h-full w-full' />

      {/* Loading / countdown cover */}
      {showCover && (
        <div
          className={`absolute inset-0 z-[5] flex flex-col items-center justify-center ${
            countdown !== null ? 'bg-black/55' : 'bg-black'
          }`}
        >
          {error ? (
            <div className='text-[13px] text-rose-300'>{error}</div>
          ) : countdown !== null ? (
            <>
              <div className='text-[10px] uppercase tracking-[0.3em] text-cyan-300/80'>Starting run</div>
              <div className='mt-1 font-display text-7xl font-bold tabular-nums text-white drop-shadow-[0_0_24px_rgba(34,211,238,0.5)]'>
                {countdown}
              </div>
            </>
          ) : (
            <div className='flex flex-col items-center gap-3'>
              <div className='h-7 w-7 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300' />
              <div className='text-[12px] uppercase tracking-[0.2em] text-white/55'>Loading replay…</div>
            </div>
          )}
        </div>
      )}

      {/* Top bar: who + which map, and the share/download actions. */}
      <div className='relative z-10 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 to-transparent px-5 py-3'>
        <div className='min-w-0'>
          <div className='flex items-baseline gap-2'>
            <span className='text-[10px] uppercase tracking-[0.2em] text-cyan-300'>Replay</span>
            <span className='truncate font-display text-sm font-semibold text-white/90'>{playerName}</span>
          </div>
          <div className='mt-0.5 truncate font-mono text-[10px] uppercase tracking-[0.12em] text-white/40'>
            {mapName}
            {info ? ` · ${info.frags} frag${info.frags === 1 ? '' : 's'}` : ''}
            {info ? ` · ${kills.length} kill${kills.length === 1 ? '' : 's'} recorded` : ''}
          </div>
        </div>
        <div className='flex shrink-0 items-center gap-2'>
          {(clipMsg || shareMsg) && (
            <span className='font-mono text-[10px] text-cyan-200/90'>{clipMsg ?? shareMsg}</span>
          )}
          {admin && (
            <UtilButton
              onClick={() => void onMakeTrailer()}
              disabled={trailerBusy || !ready}
              aria-label='Make a trailer from this replay'
              title='Cut this replay into a trailer: film camera, hard cuts, the best frags, 2.39:1 letterbox, title and end cards. Saves a 1080p60 video.'
              className={trailerBusy ? 'text-amber-200' : 'text-cyan-100'}
            >
              {trailerBusy ? 'Trailer…' : 'Make trailer'}
            </UtilButton>
          )}
          <UtilButton
            onClick={toggleClip}
            aria-label={recording ? 'Stop recording and save the clip' : 'Record a clip of this replay'}
            title={
              recording
                ? 'Stop and save the clip'
                : 'Record the 3D view to a video file (no UI). Use a 1920×1080 window or fullscreen for a 16:9 master.'
            }
            className={recording ? 'text-rose-200' : ''}
          >
            {recording ? '● Stop' : 'Record clip'}
          </UtilButton>
          <UtilButton onClick={onShare} aria-label='Copy share link' title='Copy a permanent link to this replay'>
            {sharing ? 'Sharing…' : link ? 'Copy link' : 'Share'}
          </UtilButton>
          <UtilButton onClick={onDownload} aria-label='Download replay' title='Save the replay file'>
            Download
          </UtilButton>
          <UtilButton onClick={toggleFullscreen}>{isFs ? '⤢ Windowed' : '⛶ Fullscreen'}</UtilButton>
          <UtilButton onClick={onClose} sound='uiBack'>
            Close ✕
          </UtilButton>
        </div>
      </div>

      {/* Kill feed, up to the playhead. */}
      {ready && recent.length > 0 && (
        <div className='pointer-events-none absolute right-5 top-16 z-10 flex w-60 flex-col items-end gap-1'>
          {recent.map((k, i) => (
            <div
              key={`${k.t}-${k.killerId}-${k.victimId}-${i}`}
              className={`clip-deck-sm border border-white/[0.08] bg-black/55 px-2 py-1 text-[10px] leading-none text-white/65 ${
                i === 0 ? 'opacity-100' : 'opacity-55'
              }`}
            >
              <span className='text-white/90'>{k.killerName}</span>
              <span className='mx-1 text-rose-300/90' aria-hidden='true'>
                ▸
              </span>
              <span>{k.victimName}</span>
              {k.headshot && (
                <span className='ml-1 text-amber-300' title='Headshot'>
                  ◎
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className='flex-1' />

      {/* Bottom controls */}
      <div className='relative z-10 bg-gradient-to-t from-black/85 to-transparent px-5 pb-5 pt-8'>
        {error ? (
          <div className='text-center text-[13px] text-rose-300'>{error}</div>
        ) : !ready ? (
          <div className='text-center text-[11px] uppercase tracking-[0.2em] text-white/50'>Loading replay…</div>
        ) : (
          <div
            className={`mx-auto flex max-w-6xl items-center gap-2.5${
              exporting || trailerBusy ? ' pointer-events-none opacity-50' : ''
            }`}
          >
            <DeckButton
              onClick={() => viewerRef.current?.togglePlay()}
              solid
              accent='cyan'
              size='sm'
              center
              className='w-16'
              aria-label={playing ? 'Pause' : 'Play'}
              sound='uiClick'
            >
              {playing ? '❚❚' : '▶'}
            </DeckButton>
            <UtilButton onClick={() => jumpKill(-1)} aria-label='Previous kill' title='Previous kill (Shift+←)'>
              ⏮
            </UtilButton>
            <UtilButton onClick={() => jumpKill(1)} aria-label='Next kill' title='Next kill (Shift+→)'>
              ⏭
            </UtilButton>
            <span className='w-14 shrink-0 text-right text-[11px] tabular-nums text-white/70'>
              {fmtChallengeTime(t * 1000)}
            </span>
            {/* Scrubber with a tick per kill; a tick is clickable. */}
            <div className='relative flex-1'>
              <input
                type='range'
                aria-label='Scrub'
                min={0}
                max={Math.max(0.1, duration)}
                step={0.05}
                value={Math.min(t, duration)}
                onChange={(ev) => viewerRef.current?.seek(parseFloat(ev.target.value))}
                className='deck-range h-1.5 w-full'
              />
              <div className='pointer-events-none absolute inset-x-2 top-1/2 h-3 -translate-y-1/2'>
                {duration > 0 &&
                  kills.map((k, i) => (
                    <button
                      key={`${k.t}-${i}`}
                      type='button'
                      title={`${k.killerName} → ${k.victimName}${k.headshot ? ' (headshot)' : ''} · ${fmtChallengeTime(k.t * 1000)}`}
                      aria-label={`Jump to kill at ${fmtChallengeTime(k.t * 1000)}`}
                      onClick={() => viewerRef.current?.seek(Math.max(0, k.t - KILL_LEAD_SEC))}
                      className='pointer-events-auto absolute top-1/2 h-3 w-2 -translate-x-1/2 -translate-y-1/2 cursor-pointer bg-transparent p-0'
                      style={{ left: `${Math.min(100, Math.max(0, (k.t / duration) * 100))}%` }}
                    >
                      <span className='mx-auto block h-2 w-0.5 bg-amber-300/80' />
                    </button>
                  ))}
              </div>
            </div>
            <span className='w-14 shrink-0 text-[11px] tabular-nums text-white/40'>
              {fmtChallengeTime(duration * 1000)}
            </span>
            <div className='flex items-center gap-1' role='group' aria-label='Playback speed'>
              {REPLAY_SPEEDS.map((s) => (
                <SegButton
                  key={s}
                  active={state?.speed === s}
                  onClick={() => viewerRef.current?.setSpeed(s)}
                  className='px-2 py-1 font-mono text-[11px] normal-case tabular-nums tracking-normal'
                >
                  {s}×
                </SegButton>
              ))}
            </div>
            {/* Export controls: size + rate for the whole-run render. */}
            <div className='ml-1 flex shrink-0 items-center gap-1.5 border-l border-white/10 pl-2.5'>
              <select
                aria-label='Export resolution'
                title='Output resolution of the exported video'
                value={exportRes}
                onChange={(ev) => setExportRes(ev.target.value)}
                disabled={exporting}
                className='clip-deck-sm border border-white/15 bg-black/70 px-1.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-white/75 disabled:opacity-40'
              >
                <option value='1280x720'>720p</option>
                <option value='1920x1080'>1080p</option>
                <option value='2560x1440'>1440p</option>
                <option value='3840x2160'>4K</option>
              </select>
              <select
                aria-label='Export frame rate'
                title='Frame rate of the exported video'
                value={exportFps}
                onChange={(ev) => setExportFps(Number(ev.target.value))}
                disabled={exporting}
                className='clip-deck-sm border border-white/15 bg-black/70 px-1.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-white/75 disabled:opacity-40'
              >
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
              <UtilButton
                onClick={() => void onExport()}
                disabled={exporting || !ready}
                title='Render the whole replay first-person at this size and rate (the trailer button films it cinematically)'
                className={exporting ? 'text-amber-200' : 'text-cyan-100'}
              >
                {exporting ? `Exporting ${exportPct}%` : 'Export'}
              </UtilButton>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
