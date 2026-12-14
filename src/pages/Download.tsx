import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, replayApiFetch } from '../backend';
import { GITHUB_URL } from '../links';
import type { ReplayViewer } from '../game/replay-viewer';
import './download.css';

// ── Hero footage ─────────────────────────────────────────────────────────
// The banner plays a server replay — the same bytes /r/<id> opens — in first
// person, on a loop, with no HUD and no sound. Any shared replay id works; a
// missing one (or a device that asked for less motion) just leaves the still
// gradient behind the wordmark. Three.js is pulled in lazily, after the page
// has painted.
const BANNER_REPLAY_ID = 'HPAwI_aKPvKO';

const RELEASES_URL = `${GITHUB_URL}/releases`;

type Release = { tag: string | null; exe: string | null; dmg: string | null };

type Load =
  | { status: 'loading' }
  | { status: 'ready'; release: Release }
  | { status: 'error' };

// The latest installer, fetched once from our own server (the CSP is
// same-origin; /api/release caches the GitHub lookup for everyone).
function useDesktopRelease(): Load {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    apiFetch('/api/release', { signal: ctrl.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`release lookup failed: ${res.status}`);
        return res.json() as Promise<Release>;
      })
      .then((release) => setLoad({ status: 'ready', release }))
      .catch(() => {
        // An aborted fetch is the page unmounting, not a failure.
        if (!ctrl.signal.aborted) setLoad({ status: 'error' });
      });
    return () => ctrl.abort();
  }, []);
  return load;
}

// A background nobody asked for: keep it still when motion is reduced, and
// skip the download + GPU work when the device is saving data.
function quietBackdrop(): boolean {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const saveData =
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  return reduce || saveData;
}

function ReplayBanner({ shareId }: { shareId: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Decided before the effect runs, so the banner never mounts a viewer it
  // would only tear down again.
  const [quiet] = useState(quietBackdrop);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (quiet) return;

    let cancelled = false;
    let viewer: ReplayViewer | null = null;
    (async () => {
      try {
        const [res, codec, { ReplayViewer: Viewer }] = await Promise.all([
          replayApiFetch(`/api/replays/${encodeURIComponent(shareId)}`),
          import('../game/replay-codec'),
          import('../game/replay-viewer'),
        ]);
        if (!res.ok) throw new Error(`replay ${res.status}`);
        const data = codec.decodeReplay(new Uint8Array(await res.arrayBuffer()));
        if (cancelled || !canvasRef.current) return;
        const instance = new Viewer(
          canvasRef.current,
          data,
          (state) => {
            // One run, looping: rewind and go again when it reaches the end.
            if (state.atEnd) {
              instance.seek(0);
              instance.play();
            }
          },
          // Silent, cheap, wide: a backdrop, not a rewatch you are driving.
          { fov: 100, resolutionScale: 0.7, lowSpec: true, volume: 0, sfxVolume: 0, announcerVolume: 0, announcerEnabled: false },
        );
        viewer = instance;
        await instance.start();
        if (cancelled) return;
        instance.play();
        setPlaying(true);
      } catch {
        // Decoration only: the still gradient stays behind the wordmark.
      }
    })();

    return () => {
      cancelled = true;
      viewer?.dispose();
    };
  }, [quiet, shareId]);

  return (
    <div className="dl-media" aria-hidden="true">
      {!quiet && <canvas ref={canvasRef} className={playing ? 'dl-replay on' : 'dl-replay'} />}
    </div>
  );
}

function PlatformButton({ url, children }: { url: string | null; children: ReactNode }) {
  if (!url) {
    return (
      <span className="dl-btn" aria-disabled="true">
        {children}
      </span>
    );
  }
  return (
    <a className="dl-btn" href={url}>
      {children}
    </a>
  );
}

function noteFor(load: Load): string {
  if (load.status === 'loading') return 'Checking the latest release…';
  if (load.status === 'error') return 'Downloads are unavailable right now. Please try again soon.';
  const { tag, exe } = load.release;
  if (!exe) return 'The Windows build is coming soon.';
  return `Free. Windows.${tag ? ` Version ${tag}` : ''}`;
}

type Weapon = { name: string; blurb: string; stats: Array<[string, number]>; icon: ReactNode };

const WEAPONS: Weapon[] = [
  {
    name: 'Railgun',
    blurb: 'One shot, one line, no spread. Hold your breath and make it count.',
    icon: (
      <>
        <path d="M8 28h150" />
        <path d="M30 20h100M30 36h100" />
        <path d="M158 28l32 0" />
      </>
    ),
    stats: [
      ['Damage', 95],
      ['Fire rate', 15],
      ['Range', 100],
    ],
  },
  {
    name: 'Pulse rifle',
    blurb: 'Rapid bursts that reward steady aim. The all-rounder for mid-range fights.',
    icon: (
      <>
        <path d="M8 28h60" />
        <path d="M90 28h14M120 28h14M150 28h14M176 28h14" />
      </>
    ),
    stats: [
      ['Damage', 40],
      ['Fire rate', 80],
      ['Range', 65],
    ],
  },
  {
    name: 'Shotgun',
    blurb: 'Devastating up close, useless from across the room. Get in their face.',
    icon: (
      <>
        <path d="M8 28h70" />
        <path d="M78 28l100-18M78 28h112M78 28l100 18" />
      </>
    ),
    stats: [
      ['Damage', 85],
      ['Fire rate', 25],
      ['Range', 20],
    ],
  },
];

const FAQ: Array<[string, string]> = [
  ['Is Lined free?', 'Yes. Download it from this page and play.'],
  ['Which systems does it run on?', 'Windows 10 and 11.'],
  [
    'Why does my computer warn me when I open the installer?',
    'Windows shows a warning for apps from developers it doesn’t recognize yet. The steps in the Installing section get you past it.',
  ],
  [
    'How do I get the latest version?',
    'The download button always points to the newest release, and the version number appears under it. Download again to update.',
  ],
  [
    'The download button is greyed out. What now?',
    'The release file couldn’t be loaded. Refresh the page in a minute, or get the installer from the releases page on GitHub.',
  ],
];

export default function Download() {
  const [stuck, setStuck] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const load = useDesktopRelease();
  const release = load.status === 'ready' ? load.release : null;

  // Cards and stat bars rise in as they enter the fold.
  useEffect(() => {
    const nodes = scrollRef.current?.querySelectorAll<HTMLElement>('.dl-rv');
    if (!nodes || nodes.length === 0) return;
    if (!('IntersectionObserver' in window)) {
      nodes.forEach((node) => node.classList.add('dl-in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('dl-in');
          io.unobserve(entry.target);
        }
      },
      { threshold: 0.2 },
    );
    nodes.forEach((node) => io.observe(node));
    return () => io.disconnect();
  }, []);

  return (
    <div className="dl-page">
      <nav className={stuck ? 'dl-nav stuck' : 'dl-nav'}>
        <div className="dl-wrap">
          <Link to="/" className="dl-brand">
            Lined
          </Link>
          <ul className="dl-navlinks">
            <li>
              <a href="#weapons">Weapons</a>
            </li>
            <li>
              <a href="#install">Installing</a>
            </li>
            <li>
              <a href="#faq">FAQ</a>
            </li>
          </ul>
          <a className="dl-mini" href="#get">
            Download
          </a>
        </div>
      </nav>

      <div
        className="dl-scroll"
        ref={scrollRef}
        onScroll={(e) => setStuck(e.currentTarget.scrollTop > 40)}
      >
        <header className="dl-banner">
          <ReplayBanner shareId={BANNER_REPLAY_ID} />
          <div className="dl-scan" aria-hidden="true" />
          <div className="dl-wrap">
            <div className="dl-beam" aria-hidden="true" />
            <h1 className="dl-wordmark" aria-label="Lined">
              {['L', 'I', 'N', 'E', 'D'].map((letter, i) => (
                <span key={letter} className="dl-ch" style={{ '--i': i } as CSSProperties} aria-hidden="true">
                  {letter}
                </span>
              ))}
            </h1>
            <div className="dl-sub">
              <i aria-hidden="true" />
              Arena shooter
            </div>
          </div>
        </header>

        <main>
          <section className="dl-get" id="get">
            <div className="dl-wrap">
              <p className="dl-tag">Railgun. Pulse rifle. Shotgun. One arena.</p>
              <div className="dl-btns">
                <PlatformButton url={release?.exe ?? null}>Download for Windows</PlatformButton>
              </div>
              <p role="status" className="dl-note">
                {noteFor(load)}
              </p>
              <p className="dl-inbrowser">
                Not sure yet?{' '}
                <Link to="/play">Play free in the browser</Link> — no install.
              </p>
            </div>
          </section>

          <section className="dl-section dl-weapons" id="weapons">
            <div className="dl-wrap">
              <h2 className="dl-h2">Three weapons. Pick your range.</h2>
              <p className="dl-lede">
                Every fight in the arena comes down to which gun you’re holding and how far away the other player
                is.
              </p>
              <div className="dl-grid">
                {WEAPONS.map((weapon, index) => (
                  <article
                    key={weapon.name}
                    className="dl-card dl-rv"
                    style={{ '--d': index } as CSSProperties}
                    onPointerMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      e.currentTarget.style.setProperty('--mx', `${e.clientX - rect.left}px`);
                      e.currentTarget.style.setProperty('--my', `${e.clientY - rect.top}px`);
                    }}
                  >
                    <svg className="dl-ico" viewBox="0 0 200 56" aria-hidden="true">
                      {weapon.icon}
                    </svg>
                    <h3>{weapon.name}</h3>
                    <p>{weapon.blurb}</p>
                    <ul className="dl-stats">
                      {weapon.stats.map(([label, value]) => (
                        <li key={label}>
                          {label}
                          <div className="dl-bar" aria-hidden="true">
                            <span style={{ '--v': value, '--d': index } as CSSProperties} />
                          </div>
                          <em>{value}</em>
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
            </div>
          </section>

          <section className="dl-section" id="install">
            <div className="dl-wrap">
              <h2 className="dl-h2">Installing</h2>
              <div className="dl-card dl-rv dl-install-card" style={{ '--d': 0 } as CSSProperties}>
                <h3>Windows</h3>
                <p>Run the setup file and follow the steps.</p>
                <p>
                  If Windows says “Windows protected your PC,” click <b>More info</b>, then <b>Run anyway</b>.
                </p>
              </div>
            </div>
          </section>

          <section className="dl-section dl-faq" id="faq">
            <div className="dl-wrap">
              <h2 className="dl-h2">Questions</h2>
              <div className="dl-list">
                {FAQ.map(([question, answer]) => (
                  <details key={question}>
                    <summary>{question}</summary>
                    <p>{answer}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>
        </main>

        <footer className="dl-footer">
          <div className="dl-wrap">
            <span>© Lined. All rights reserved.</span>
            <nav>
              <Link to="/">Home</Link>
              <Link to="/play">Play in browser</Link>
              <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                All releases on GitHub
              </a>
            </nav>
          </div>
        </footer>
      </div>
    </div>
  );
}
