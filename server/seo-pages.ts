// Crawlable content pages. The game itself is a JS-only SPA, so search engines
// (and the social/AI scrapers that don't run JS) only ever saw the landing
// shell. These are small server-rendered HTML pages — no scripts, inline CSS,
// self-hosted fonts — that answer what people actually search for: what
// lined is, how to play, the maps, and the live leaderboard. Each links to
// /play. Listed in public/sitemap.xml.

import type { Express, Response } from 'express';
import { CDN, setCdnCache } from './cdn';
import { findAccountByName, getLeaderboard, type LeaderboardEntry } from './db';
import { serviceOrigins } from './security';
import { sqlite } from './sqlite';
import {
  DUEL_FRAG_LIMIT,
  MATCH_FRAG_LIMIT,
  MAX_PLAYERS,
  RANKED_DUEL_FRAG_LIMIT,
  TDM_FRAG_LIMIT,
} from '../src/game/constants';

const ORIGIN = 'https://lineddots.up.railway.app';

// Default binds, as in src/controls.ts. Restated here because the runtime image
// ships only src/game alongside server/ (see Dockerfile).
const CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ['WASD', 'Move'],
  ['Mouse', 'Aim'],
  ['Left click', 'Fire railgun — recharges after each shot'],
  ['Space', 'Jump (double-jump in the air)'],
  ['Shift', 'Dash (directional, short cooldown)'],
  ['Right click', 'Boost-jump off a nearby surface'],
  ['Wall + Space', 'Wall-jump for height + speed'],
  ['Tab', 'Scoreboard'],
  ['Esc', 'Release mouse / menu'],
];

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export type Page = {
  path: string;
  title: string; // <title> (≤ 60 chars reads best in results)
  description: string; // meta description (≤ 160 chars)
  heading: string;
  body: string; // trusted HTML (built here, user data escaped)
  styles?: string; // page-specific CSS, appended after the shared sheet
};

const NAV: ReadonlyArray<readonly [string, string]> = [
  ['/what-is-lined', 'What is Lined?'],
  ['/how-to-play', 'How to play'],
  ['/maps', 'Maps'],
  ['/leaderboard', 'Leaderboard'],
  ['/support', 'Support'],
  ['/status', 'Status'],
];

// Player-facing support channels. Restated here (like CONTROLS) because the
// runtime image ships only src/game alongside server/ — src/links.ts isn't
// available to this module at runtime.
const REPO_URL = 'https://github.com/lineddots/lineddots';
const ISSUE_URL = `${REPO_URL}/issues/new/choose`;
const SECURITY_URL = `${REPO_URL}/security`;

const STYLE = `
@font-face{font-family:Geist;src:url(/fonts/Geist-var-latin.woff2) format('woff2');font-weight:100 900;font-display:swap}
@font-face{font-family:'Chakra Petch';src:url(/fonts/ChakraPetch-700-latin.woff2) format('woff2');font-weight:700;font-display:swap}
*{box-sizing:border-box}
body{margin:0;background:#0a0d13;color:#d9e2ec;font:16px/1.65 Geist,system-ui,sans-serif}
a{color:#5ce1ff}
header,main,footer{max-width:760px;margin:0 auto;padding:0 20px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-top:22px;padding-bottom:22px}
.brand{font:700 20px 'Chakra Petch',sans-serif;letter-spacing:.08em;color:#fff;text-decoration:none}
.brand span{color:#5ce1ff}
nav{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:14px}
nav a{color:rgba(255,255,255,.6);text-decoration:none}
nav a:hover,nav a[aria-current]{color:#fff}
h1,h2{font-family:'Chakra Petch',sans-serif;color:#fff;line-height:1.2}
h1{font-size:34px;margin:18px 0 8px}
h2{font-size:21px;margin:34px 0 8px}
.lede{font-size:18px;color:rgba(255,255,255,.75)}
.play{display:inline-block;margin:20px 0 8px;padding:12px 26px;background:#00d595;color:#04110c;font:700 16px 'Chakra Petch',sans-serif;letter-spacing:.08em;text-transform:uppercase;text-decoration:none;clip-path:polygon(10px 0,100% 0,100% calc(100% - 10px),calc(100% - 10px) 100%,0 100%,0 10px)}
table{width:100%;border-collapse:collapse;font-size:15px;margin:10px 0}
th,td{padding:7px 10px;text-align:left;border-bottom:1px solid rgba(255,255,255,.08)}
th{color:rgba(255,255,255,.5);font-weight:500;font-size:12px;text-transform:uppercase;letter-spacing:.08em}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
kbd{display:inline-block;min-width:2em;padding:1px 7px;border:1px solid rgba(92,225,255,.35);color:#5ce1ff;font:600 13px ui-monospace,monospace;text-align:center}
.map{margin:22px 0;padding:16px 18px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.02)}
.map h2{margin-top:0}
.meta{font-size:13px;color:rgba(255,255,255,.5);text-transform:uppercase;letter-spacing:.08em}
footer{padding-top:40px;padding-bottom:40px;font-size:13px;color:rgba(255,255,255,.4)}
`;

export const SUPPORT_CSS = `
.toc{display:flex;flex-wrap:wrap;gap:6px 16px;margin:20px 0 4px;padding:14px 0 0;border-top:1px solid rgba(255,255,255,.09);font-size:13px}
.toc a{color:rgba(255,255,255,.6);text-decoration:none}
.toc a:hover{color:#fff}
.channels{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin:16px 0 8px}
.channel{padding:14px 16px;border:1px solid rgba(255,255,255,.09);border-top:2px solid #5ce1ff;background:rgba(255,255,255,.02)}
.channel h3{font-family:'Chakra Petch',sans-serif;font-size:16px;margin:0 0 5px;color:#fff}
.channel p{margin:0 0 8px;font-size:14px;line-height:1.55;color:rgba(255,255,255,.68)}
.channel p:last-child{margin-bottom:0}
.channel .where{font-size:13px;color:#5ce1ff}
.channel .where b{color:#fff}
.note{margin:16px 0;padding:12px 16px;border-left:3px solid #00d595;background:rgba(0,213,149,.06);font-size:14px;color:rgba(255,255,255,.75)}
.note b{color:#fff}
.checklist{margin:10px 0;padding-left:20px}
.checklist li{margin:4px 0}
.fix td:first-child{width:38%;color:#fff;font-weight:600}
.fix td{vertical-align:top}
.faq{border-bottom:1px solid rgba(255,255,255,.08)}
.faq summary{cursor:pointer;list-style:none;position:relative;padding:11px 28px 11px 0;font-weight:600;color:#fff}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:'+';position:absolute;right:2px;top:8px;color:#5ce1ff;font:700 18px 'Chakra Petch',sans-serif}
.faq[open] summary::after{content:'−'}
.faq summary:hover{color:#5ce1ff}
.faq summary:focus-visible{outline:2px solid #5ce1ff;outline-offset:2px}
.faq-a{padding:0 0 14px;font-size:15px;color:rgba(255,255,255,.7)}
.faq-a p{margin:0 0 8px}
.faq-a p:last-child{margin-bottom:0}
.faq-a b{color:#fff}
.ticket-form{display:flex;flex-direction:column;gap:14px;margin:18px 0 8px;max-width:560px}
.ticket-form label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:rgba(255,255,255,.78)}
.ticket-form .hint{font-size:12px;color:rgba(255,255,255,.45)}
.ticket-form input,.ticket-form select,.ticket-form textarea{width:100%;padding:9px 11px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.16);border-radius:0;color:#fff;font:15px Geist,system-ui,sans-serif}
.ticket-form textarea{min-height:120px;resize:vertical;line-height:1.5}
.ticket-form input:focus-visible,.ticket-form select:focus-visible,.ticket-form textarea:focus-visible{outline:2px solid #5ce1ff;outline-offset:1px;border-color:#5ce1ff}
.ticket-form .play{margin:2px 0 0;align-self:flex-start;padding:11px 24px;border:0;font-size:14px;cursor:pointer}
.ticket-code{margin:14px 0;padding:16px 18px;border:1px solid rgba(92,225,255,.4);background:rgba(92,225,255,.07);font:700 clamp(20px,5vw,30px) 'Chakra Petch',ui-monospace,monospace;letter-spacing:.18em;color:#fff}
.ticket-status{display:inline-block;margin:2px 0 10px;padding:2px 9px;border:1px solid currentColor;font-size:11px;font-weight:600;letter-spacing:.1em;text-transform:uppercase}
.ticket-status[data-status='open']{color:#fbbf24}
.ticket-status[data-status='answered']{color:#34d399}
.ticket-status[data-status='resolved']{color:#5ce1ff}
.ticket-status[data-status='spam']{color:rgba(255,255,255,.4)}
.ticket-text{margin:8px 0;font-size:15px;color:rgba(255,255,255,.78);white-space:pre-wrap;word-break:break-word}
.ticket-reply{margin:20px 0;padding:14px 18px;border-left:3px solid #00d595;background:rgba(0,213,149,.06)}
.ticket-reply .meta{margin-bottom:6px}
@media(max-width:600px){.fix td:first-child{width:42%}.fix td{font-size:14px}}
`;

export const STATUS_CSS = `
.status-summary{display:flex;align-items:center;gap:12px;margin:18px 0 6px;padding:14px 18px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.02);font:700 18px 'Chakra Petch',sans-serif;color:#fff}
.status-summary .dot{width:12px;height:12px;flex:none}
.status-summary.up{border-left:3px solid #00d595}
.status-summary.up .dot{background:#00d595}
.status-summary.down{border-left:3px solid #fb7185}
.status-summary.down .dot{background:#fb7185}
.status-when{margin:0 0 18px;font-size:13px;color:rgba(255,255,255,.5)}
.status-list{list-style:none;margin:0;padding:0;border-top:1px solid rgba(255,255,255,.08)}
.status-list li{padding:13px 2px;border-bottom:1px solid rgba(255,255,255,.08)}
.svc-row{display:flex;align-items:center;gap:12px}
.status-list .dot{width:10px;height:10px;border-radius:50%;flex:none}
.status-list .svc{flex:1;min-width:0}
.status-list .svc b{display:block;font-weight:600;color:#fff}
.status-list .svc small{display:block;font-size:13px;color:rgba(255,255,255,.55)}
.status-list .state{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}
.status-list li.up .dot{background:#00d595}
.status-list li.up .state{color:#34d399}
.status-list li.down .dot{background:#fb7185}
.status-list li.down .state{color:#fb7185}
.history{display:flex;align-items:center;gap:10px;margin:9px 0 1px 22px}
.bars{display:flex;gap:2px;flex:1;min-width:0;height:18px}
.bar{flex:1;min-width:2px;background:rgba(255,255,255,.08)}
.bar.up{background:#00d595}
.bar.down{background:#fb7185}
.uptime{font-size:12px;color:rgba(255,255,255,.55);white-space:nowrap;font-variant-numeric:tabular-nums}
.status-legend{margin:4px 0 0;font-size:13px;color:rgba(255,255,255,.5)}
@media(max-width:520px){.history{margin-left:0}.uptime{font-size:11px}}
`;

// One FAQ row: native <details> so it works without scripts and is keyboard
// operable. Answers are trusted HTML built in this module.
const faq = (q: string, a: string): string =>
  `<details class="faq"><summary>${esc(q)}</summary><div class="faq-a">${a}</div></details>`;

export function render(p: Page): string {
  const nav = NAV.map(
    ([href, label]) => `<a href="${href}"${href === p.path ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  const url = `${ORIGIN}${p.path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${url}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Lined">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:image" content="${ORIGIN}/social-cover.webp?v=2">
<style>${STYLE}${p.styles ?? ''}</style>
</head>
<body>
<header><a class="brand" href="/">LINED <span>ARENA SHOOTER</span></a><nav>${nav}</nav></header>
<main>
<h1>${esc(p.heading)}</h1>
${p.body}
<a class="play" href="/play">Play free in your browser</a>
</main>
<footer>Lined — a free, source-available browser FPS. No download, no install. <a href="/">Home</a> · <a href="/play">Play</a></footer>
</body>
</html>`;
}

const controlsTable = `<table><tbody>${CONTROLS.map(
  ([key, action]) => `<tr><td><kbd>${esc(key)}</kbd></td><td>${esc(action)}</td></tr>`,
).join('')}</tbody></table>`;

const STATIC_PAGES: Page[] = [
  {
    path: '/what-is-lined',
    title: 'What Is Lined? One Shot, One Kill — Lined',
    description:
      'Lined is the arena-shooter mode where every weapon kills in one hit. Learn where it comes from, why it is pure skill, and play it free in your browser.',
    heading: 'What is Lined?',
    body: `
<p class="lede">Lined is the arena-shooter format where every hit kills. No health, no armor, no pickups: one weapon, one shot, one frag.</p>
<h2>Where it comes from</h2>
<p>One-shot railgun formats started as mutators in the classic arena shooters of the late 1990s and early 2000s, most famously in Unreal Tournament and Quake III Arena. Strip out every weapon but a one-hit rifle and the game becomes a pure test of aim and movement. It has been a fixture of competitive and casual arena play ever since.</p>
<h2>Why it's pure skill</h2>
<p>With no damage to trade and no items to control, there is nothing to hide behind. Whoever lands the shot first wins the exchange. That makes Lined fast to learn and endless to master: the gap between players is all crosshair placement, timing, and how well they move.</p>
<ul>
<li><strong>Aim</strong> — a hit is a kill, so a miss is everything. The railgun recharges after each shot, so every shot counts.</li>
<li><strong>Movement</strong> — staying hard to hit matters as much as hitting. Strafing, dashing, double-jumps and wall-jumps keep you alive.</li>
<li><strong>Positioning</strong> — high ground, sight lines and spawn awareness decide who sees whom first.</li>
</ul>
<h2>Lined in your browser</h2>
<p>Lined is a free, server-authoritative railgun FPS that runs in any modern desktop browser. Play free-for-all, team deathmatch, casual and ranked 1v1 duels, or practice against bots — no download, no install. Cosmetics never affect combat: the only advantage is skill.</p>
<p>New to the format? Start with <a href="/how-to-play">how to play</a>, then pick a <a href="/maps">map</a>.</p>`,
  },
  {
    path: '/how-to-play',
    title: 'How to Play Lined — Controls, Movement & Modes',
    description:
      'Controls, movement tech (dash, double-jump, wall-jump, boost-jump) and game modes for Lined, the free one-shot-one-kill browser FPS.',
    heading: 'How to play Lined',
    body: `
<p class="lede">One railgun. Every hit is a kill. The railgun recharges after each shot, so the game is about landing your shot first — and not being where the other player's shot lands.</p>
<h2>Controls</h2>
${controlsTable}
<p>Every key can be rebound in Settings, along with mouse sensitivity, field of view and your crosshair.</p>
<h2>Movement</h2>
<ul>
<li><strong>Double-jump</strong> — jump again in mid-air to change direction or reach a ledge.</li>
<li><strong>Dash</strong> — a quick directional burst on a short cooldown. Use it to break line of sight or close a gap.</li>
<li><strong>Wall-jump</strong> — jump into a wall in mid-air for extra height and speed.</li>
<li><strong>Boost-jump</strong> — right-click near a wall or floor to launch off it. It's how you reach the highest platforms.</li>
</ul>
<p>Moving targets are hard targets. Keep moving, change direction often, and use height — a player above you has to aim down at a moving target, while you get a clear silhouette against the sky.</p>
<h2>Game modes</h2>
<table><thead><tr><th>Mode</th><th>Goal</th></tr></thead><tbody>
<tr><td>Free-for-all</td><td>Everyone for themselves — first to ${MATCH_FRAG_LIMIT} frags, up to ${MAX_PLAYERS} players.</td></tr>
<tr><td>Team deathmatch</td><td>Red vs Blue — first team to ${TDM_FRAG_LIMIT} frags.</td></tr>
<tr><td>Duel</td><td>One on one — first to ${DUEL_FRAG_LIMIT} frags.</td></tr>
<tr><td>Ranked duel</td><td>A 1v1 race to ${RANKED_DUEL_FRAG_LIMIT} on an Elo ladder (free account required).</td></tr>
<tr><td>Solo vs bots</td><td>Offline matches against bots at the difficulty you choose.</td></tr>
<tr><td>Training range</td><td>Aim drills and a movement course to warm up.</td></tr>
</tbody></table>
<p>If nobody else is online when you queue, you can practice against bots in the same arena — they leave the moment a real player joins.</p>
<h2>Tips for new players</h2>
<ul>
<li>Lead moving targets slightly and fire when your crosshair crosses them — don't chase.</li>
<li>After you fire, move: the railgun is recharging, so your next job is not getting hit.</li>
<li>Spawn protection ends when you fire or move, so pick your moment.</li>
<li>Play a few rounds in the training range to find a sensitivity you can flick with.</li>
</ul>
<p>A free account saves your XP, levels and cosmetics and puts you on the <a href="/leaderboard">leaderboard</a>.</p>`,
  },
  {
    path: '/maps',
    title: 'Maps — Lined',
    description:
      'Every arena in Lined: four large free-for-all and team maps and two symmetric 1v1 duel maps, built for vertical one-shot-one-kill fights.',
    heading: 'Maps',
    body: `
<p class="lede">Every arena is built for vertical lined: multiple height tiers, long sight lines, and routes you can only reach with a wall-jump or boost-jump.</p>
<div class="map"><h2>Causeway</h2><p class="meta">FFA · TDM · 96 × 72 m</p>
<p>A symmetric complex floating in deep space. A raised ring of islands and keeps loops around a central spire, with a real floor underneath for players who drop into the pit. The Crown, high over the spire, is the map's most contested perch.</p></div>
<div class="map"><h2>Reactor</h2><p class="meta">FFA · TDM · 96 × 72 m</p>
<p>A power-plant interior: a turbine hall and a pump room flank the central reactor core, with balconies, catwalks and gantries stacked up the walls. Close-quarters fights below, long rails across the hall above.</p></div>
<div class="map"><h2>Lounge</h2><p class="meta">FFA · TDM · 96 × 72 m</p>
<p>You're rat-sized in a giant open-plan living room and kitchen. Sofas, tables, bookcases and the fridge are the terrain — every piece of furniture is a step up to the next.</p></div>
<div class="map"><h2>Nuketown</h2><p class="meta">FFA · TDM · 96 × 72 m</p>
<p>A suburban cul-de-sac at golden hour: two mirrored houses, a street of parked cars, backyards and a water tower whose catwalk overlooks the whole block.</p></div>
<div class="map"><h2>Container Yard</h2><p class="meta">Duel · 68 × 58 m</p>
<p>A floodlit night terminal for 1v1. Each player owns a warehouse; between them, container stacks form lanes and decks under a gantry crane whose girder is the contested high ground.</p></div>
<div class="map"><h2>Derrick</h2><p class="meta">Duel · 68 × 58 m</p>
<p>An oil-refinery yard at dusk, symmetric around a lattice drilling tower. Pipe racks cross the yard, and gantries spiral up the tower to a crown you can only reach with a boost.</p></div>
<p>Public matches rotate maps by vote at the end of every match. Learn the movement on <a href="/how-to-play">how to play</a>.</p>`,
  },
  {
    path: '/support',
    title: 'Support & Help — Lined',
    description:
      'Player support for Lined: fix lag and low FPS, recover your account, report bugs and cheaters, appeal a ban, and reach the developer.',
    heading: 'Support',
    styles: SUPPORT_CSS,
    body: `
<p class="lede">Something broken, slow or unfair? Most answers are on this page. If you still need a person, open a ticket below — staff read every one — or use the in-game feedback form.</p>
<nav class="toc" aria-label="On this page">
<a href="#ticket">Open a ticket</a>
<a href="#contact">Contact</a>
<a href="#before">Before you report</a>
<a href="#fixes">Quick fixes</a>
<a href="#account">Account &amp; progress</a>
<a href="#gameplay">Gameplay</a>
<a href="#moderation">Reports &amp; bans</a>
<a href="#economy">Cosmetics &amp; economy</a>
</nav>

<h2 id="ticket">Open a ticket</h2>
<p>Use a ticket when you need staff to look at your account, a player, or a problem the answers below do not cover. It works signed in or as a guest, and staff reply on the ticket page — with a copy in your in-game Inbox when you are signed in.</p>
<form class="ticket-form" method="post" action="/support/ticket">
<label>What is it about?
<select name="category" required>
<option value="account">Account &amp; sign-in</option>
<option value="bug">Bug or technical problem</option>
<option value="player">Report a player</option>
<option value="ban">Ban appeal</option>
<option value="economy">Cosmetics, credits &amp; trades</option>
<option value="other">Something else</option>
</select>
</label>
<label>Subject<input name="subject" required minlength="3" maxlength="120" autocomplete="off" placeholder="One line: what do you need help with?"></label>
<label>Details<textarea name="details" required minlength="10" maxlength="4000" rows="7" placeholder="What happened, when, and what you already tried."></textarea></label>
<label>Your in-game name <span class="hint">optional when signed in</span><input name="name" maxlength="32" autocomplete="off" placeholder="Guest"></label>
<button type="submit" class="play ticket-send">Open ticket</button>
</form>
<p class="note">You get a reference code after sending. That code opens the ticket page, where the staff reply appears — keep it somewhere safe. Anyone holding the link can read the ticket, so do not share it.</p>
<details class="faq"><summary>Already have a ticket? Check its status</summary><div class="faq-a">
<form class="ticket-form" method="get" action="/support/ticket">
<label>Reference code<input name="ref" required maxlength="20" autocomplete="off" spellcheck="false" placeholder="AB12-CD34"></label>
<button type="submit" class="play ticket-send">Check ticket</button>
</form>
</div></details>

<h2 id="contact">Contact &amp; channels</h2>
<div class="channels">
<div class="channel">
<h3>In-game feedback</h3>
<p>Fastest route for bugs, ideas and account problems. Every message lands in the developer's admin panel.</p>
<p class="where">Launcher → <b>Feedback</b>, or in game under Settings.</p>
</div>
<div class="channel">
<h3>GitHub issues</h3>
<p>Public tracker for reproducible bugs, feature requests and documentation fixes. The project is source-available.</p>
<p class="where"><a href="${ISSUE_URL}" target="_blank" rel="noreferrer">Open an issue ↗</a></p>
</div>
<div class="channel">
<h3>Security &amp; cheats</h3>
<p>Never post a working exploit or cheat publicly. Report it privately so it can be fixed before it spreads.</p>
<p class="where"><a href="${SECURITY_URL}" target="_blank" rel="noreferrer">Private report ↗</a></p>
</div>
</div>
<p class="note"><b>Make it actionable.</b> Include your in-game username, your browser, and the steps that reproduce the problem. For performance problems, also say your FPS and ping.</p>

<h2 id="before">Before you report</h2>
<p>A good report gets fixed faster. Four things cover almost every case:</p>
<ul class="checklist">
<li><b>What happened</b> and what you expected instead.</li>
<li><b>The shortest steps to reproduce it</b> — which mode, which map, what you clicked.</li>
<li><b>Your setup</b> — browser and version, operating system, and whether it happens every match or once.</li>
<li><b>Evidence</b> — a screenshot or clip, plus roughly when it happened if it involves another player.</li>
</ul>
<p>The FPS and ping readouts can be switched on in <b>Settings → Video</b>; they make performance and netcode reports far easier to diagnose.</p>

<h2 id="fixes">Quick fixes</h2>
<table class="fix"><thead><tr><th>Problem</th><th>Try this</th></tr></thead><tbody>
<tr><td>Black screen, or the game never loads</td><td>Update your browser and check hardware acceleration is on (Chrome: Settings → System; Firefox: Settings → Performance). Lined needs WebGL — an outdated GPU driver is the usual cause. Try Chrome or Edge.</td></tr>
<tr><td>Low FPS, stutter or input delay</td><td>Settings → Video: turn on <b>Low-spec mode</b>, lower the <b>resolution scale</b>, and set the <b>FPS limit</b> to your monitor's refresh rate. Close other tabs, streams and overlays.</td></tr>
<tr><td>High ping or rubber-banding</td><td>Use a wired connection if you can, pause downloads and streaming, and watch the ping readout (Settings → Video). Practice against bots runs offline, so it stays smooth while your connection recovers.</td></tr>
<tr><td>Mouse look stops, or the cursor escapes the game</td><td>Click the arena to capture the mouse; <kbd>Esc</kbd> releases it. If aiming feels accelerated, turn on <b>Raw input</b> in Settings → Controls. A browser shortcut can steal a key — rebind it if so.</td></tr>
<tr><td>Keys do nothing</td><td>Click the game first so it has keyboard focus. Check your bindings in Settings → Controls; keyboard layout also changes which physical key is which.</td></tr>
<tr><td>No sound</td><td>Click the page once — browsers block autoplay until you interact. Check Settings → Audio, then your operating system's output device.</td></tr>
<tr><td>No server, or can't join a match</td><td>Refresh the server browser and retry. If no lobbies are open, start a match yourself; bots fill the arena. Solo vs bots also works fully offline.</td></tr>
<tr><td>Progress, rank or a cosmetic is missing</td><td>Check you are signed in (Account) and equip items in the Locker. Guest progress lives in this browser's cookie — it is not on an account.</td></tr>
<tr><td>Playing on a phone or tablet</td><td>Lined is a mouse-and-keyboard game and is not playable on touch devices. Open it on a desktop computer.</td></tr>
<tr><td>Fans loud, laptop hot</td><td>Cap the frame rate and enable Low-spec mode in Settings → Video, or lower the resolution scale.</td></tr>
</tbody></table>

<h2 id="account">Account &amp; progress</h2>
${faq(
  'Do I need an account to play?',
  '<p>No. You can play all public matches as a guest, and your stats and XP are kept by a cookie in this browser.</p><p>A free account keeps your XP, levels, credits and cosmetics on any device, puts you on the <a href="/leaderboard">leaderboards</a> and unlocks Ranked Duel.</p>',
)}
${faq(
  'How do I create an account or log in?',
  '<p>Press Play, then open <b>Account</b> in the menu (or use the prompt in the lobby). Pick a username of 3–20 letters, numbers or underscores and a password of at least 6 characters. An email address is optional; add one to reset a forgotten password.</p>',
)}
${faq(
  'I forgot my password. Can I reset it by email?',
  '<p>Yes, when the account has an email address. Open the login sheet and choose <b>Forgot password?</b>, then enter the address on the account. Lined emails a link that lets you choose a new password; the link works once and expires in 30 minutes, and every older login is signed out.</p><p>Lined also has a <b>recovery code</b>: a 16-character code (in groups of four) that signs you back into your account on any browser. While logged in, open <b>Account → Recovery code</b> to create one and store it somewhere safe. To use it, open the login sheet and choose the <b>Recover</b> tab.</p>',
)}
${faq(
  'Can I change my username?',
  '<p>No. Your username is your identity in matches and on the leaderboards, so it is fixed when you register. Choose carefully.</p>',
)}
${faq(
  'My guest progress is not on my new account.',
  '<p>Progress is tracked per identity: an account keeps its own XP, levels, credits and cosmetics, while guest progress stays with the browser cookie that earned it. Clearing site data loses guest progress for good, so create an account and a recovery code once you care about it.</p>',
)}
${faq(
  'How do I delete my account or my data?',
  '<p>There is no self-serve delete button yet. Open a ticket from the account you want removed (category <b>Account &amp; sign-in</b>) and say what you want deleted; staff handle it manually.</p>',
)}

<h2 id="gameplay">Gameplay</h2>
${faq(
  'My shot clearly hit, but it did not kill.',
  '<p>Lined is server-authoritative: hits, movement and match results are decided by the server, not your client. A shot that only landed in your local prediction can be corrected. If you can reproduce it, send a clip with the match and approximate time — that is a real bug worth fixing.</p>',
)}
${faq(
  'Why are there bots in my match?',
  '<p>Bots fill the arena when there are not enough players. They leave the moment a real player joins. If the lobby stays empty, nobody may be online — start a match and bots will keep it playable.</p>',
)}
${faq(
  'Do practice and bot matches count?',
  '<p>Practice and bot matches can earn a reduced amount of XP, but they never touch career totals, titles or the leaderboards. Only online matches count for those.</p>',
)}
${faq(
  'Why did my spawn protection stop?',
  '<p>Spawn protection ends as soon as you fire or move. Pick your moment — moving early trades safety for position.</p>',
)}
${faq(
  'How does ranked work?',
  '<p>Ranked Duel is 1v1 on an Elo ladder and needs a free account. The season ladder resets when a new season starts; the all-time ladder keeps its history. Your placement, rating and season record are on your <a href="/leaderboard">leaderboard</a> and public profile.</p>',
)}
${faq(
  'How do other players move like that?',
  '<p>Double-jump, dash, wall-jump and boost-jump off surfaces. The full key list and movement tips are in <a href="/how-to-play">how to play</a>; every key is rebindable in Settings → Controls.</p>',
)}

<h2 id="moderation">Reports &amp; bans</h2>
${faq(
  'How do I report a cheater?',
  '<p>Open a ticket with category <b>Report a player</b> and include the player name, roughly when it happened, and what you saw. Do not post working cheats, exploit steps or ways to forge scores publicly — report those privately through the <a href="' +
    SECURITY_URL +
    '">repository Security tab</a>.</p>',
)}
${faq(
  'I was banned and think it is a mistake.',
  '<p>Open a ticket with category <b>Ban appeal</b> and include the banned username and why you think it is wrong. Guests can open tickets too; public posts are not an appeal channel.</p>',
)}
${faq(
  'Someone is abusive in chat.',
  '<p>Open a ticket with the name and roughly when it happened. Chat is sanitised, length-capped, filtered and rate-limited on the server, and repeat offenders are removed.</p>',
)}
${faq(
  'I found a vulnerability or a way to cheat.',
  '<p>Report it privately through <a href="' +
    SECURITY_URL +
    '" target="_blank" rel="noreferrer">GitHub private vulnerability reporting</a>. Please do not test denial-of-service or load attacks against the live server — use a local build.</p>',
)}

<h2 id="economy">Cosmetics &amp; economy</h2>
${faq(
  'Do cosmetics affect gameplay?',
  '<p>No. Cosmetics never change aim, movement, hit detection, or give a visibility advantage. Every player has the same railgun and the same hitbox — the only edge is skill.</p>',
)}
${faq(
  'How do I earn credits, cases and items?',
  '<p>Credits come from playing. The <b>Locker</b> is where you open cases and buy, sell or trade items, and anything you unlock stays on your account.</p>',
)}
${faq(
  'A trade or case reward is stuck or missing.',
  '<p>Trade offers expire after 48 hours — an expired offer cannot be revived and must be sent again. If an item never arrived after a completed trade or case, open a ticket with the item name and roughly when it happened.</p>',
)}

<h2 id="still">Still stuck?</h2>
<p>Open a ticket at the top of this page with your username, your browser, what you tried and what happens. Reports with clear steps and a screenshot get fixed fastest. Prefer a quick note without a reference code? The in-game feedback form also goes straight to the developer.</p>`,
  },
  {
    path: '/terms',
    title: 'Terms of Service — Lined',
    description:
      'The short rules for playing Lined online: play fair, keep your account safe, and what to expect from the free service.',
    heading: 'Terms of Service',
    body: `
<p class="lede">The short rules for playing Lined online.</p>
<h2>Play fair</h2>
<p>Lined is a game of aim and movement. Do not cheat, exploit bugs, or forge stats, scores, Elo or match results. The game rules are the same for everyone.</p>
<h2>Your account</h2>
<p>Accounts are optional. If you create one, keep your password safe and do not share it. You are responsible for what happens on your account. Account names and chat must follow the <a href="${REPO_URL}/blob/master/CODE_OF_CONDUCT.md" target="_blank" rel="noreferrer">Code of Conduct</a>.</p>
<h2>Moderation</h2>
<p>Staff can suspend or ban accounts that break these rules or try to harm the game or other players. If you think a ban is a mistake, open a ticket on <a href="/support">Support</a>.</p>
<h2>The service</h2>
<p>Lined is free to play and provided as-is. Features may change or go offline, and progress or cosmetics have no cash value. The source code is available under the <a href="${REPO_URL}/blob/master/LICENSE" target="_blank" rel="noreferrer">Lined License 1.0</a>.</p>
<p>Questions about these rules? Open a ticket on <a href="/support">Support</a>.</p>`,
  },
  {
    path: '/privacy',
    title: 'Privacy Policy — Lined',
    description:
      'What Lined stores when you play as a guest or with an optional account, and how to keep online features off.',
    heading: 'Privacy Policy',
    body: `
<p class="lede">What Lined stores when you play.</p>
<h2>No account needed</h2>
<p>You can play as a guest. Guest settings, keybinds and local progress stay in this browser's local storage.</p>
<h2>Optional account</h2>
<p>If you register, we store your username, a password hash, and your progress (XP, levels, credits, cosmetics, stats and ranked Elo). Email is optional and is only used for account recovery and mail; it is encrypted on the server.</p>
<h2>Online play</h2>
<p>Online matches send your in-game inputs and results to the game server so matches stay in sync and the leaderboards stay fair. Public profile pages show your username, stats and cosmetics.</p>
<h2>Usage counts</h2>
<p>We record simple page-step counts (for example: menu opened, match started) to see how the game is used. They hold no personal data.</p>
<h2>Turning online features off</h2>
<p>Choose <b>Decline</b> on the welcome card, or turn <b>Online features</b> off in Settings → Accessibility. You stay offline: no online matches, lobbies, chat, friends, parties or usage counts. Solo, story and training still work. You can turn it back on at any time.</p>
<h2>Your choices</h2>
<p>Questions about your data? Open a ticket on <a href="/support">Support</a>.</p>`,
  },
];

// The live board: re-rendered at most once a minute (it's a full-table sort).
const BOARD_TTL_MS = 60_000;
let boardCache: { at: number; html: string } | null = null;

function leaderboardPage(): string {
  const now = Date.now();
  if (boardCache && now - boardCache.at < BOARD_TTL_MS) return boardCache.html;
  let rows: LeaderboardEntry[] = [];
  try {
    rows = getLeaderboard({ sort: 'kills', limit: 50 });
  } catch {
    rows = [];
  }
  const table = rows.length
    ? `<table><thead><tr><th class="n">#</th><th>Player</th><th class="n">Frags</th><th class="n">Wins</th><th class="n">K/D</th><th class="n">Best streak</th></tr></thead><tbody>${rows
        .map((r, i) => {
          // Accounts get a public profile page; guests have no durable identity
          // (and no page), so their name stays plain text.
          const acct = findAccountByName(r.userName.toLowerCase());
          const name = acct
            ? `<a href="/u/${encodeURIComponent(acct.username)}">${esc(r.userName)}</a>`
            : esc(r.userName);
          return `<tr><td class="n">${i + 1}</td><td>${name}</td><td class="n">${r.totalKills}</td><td class="n">${r.totalWins}</td><td class="n">${r.kd.toFixed(2)}</td><td class="n">${r.bestKillStreak}</td></tr>`;
        })
        .join('')}</tbody></table>`
    : '<p>No players on the board yet — be the first.</p>';
  const html = render({
    path: '/leaderboard',
    title: 'Leaderboard — Top Lined Players',
    description:
      'The top 50 Lined players by career frags, with wins, K/D and best kill streak. Updated live from the game server.',
    heading: 'Leaderboard',
    body: `<p class="lede">The top 50 players by career frags, straight from the game server. Daily, weekly and accuracy boards are in the game.</p>${table}<p>Only online matches count — practice and bot matches never touch the board. <a href="/how-to-play">Learn the basics</a> and get on it.</p>`,
  });
  boardCache = { at: now, html };
  return html;
}

export const SEO_PAGE_PATHS = [...STATIC_PAGES.map((p) => p.path), '/leaderboard', '/status'];

// ── Service status ──────────────────────────────────────────────────────────
// Public health page. In the split stack each service answers /api/health on
// its own subdomain; in a single-process deployment every part runs here. The
// database check runs in this process, so it covers the shared store either way.

type StatusService = { key: string; name: string; detail: string; origin?: string };
type StatusRow = { key: string; name: string; detail: string; up: boolean };

const STATUS_SERVICES: readonly StatusService[] = [
  { key: 'site', name: 'Game site', detail: 'Pages, lobby and live matches' },
  { key: 'auth', name: 'Accounts', detail: 'Sign in, register and account security', origin: serviceOrigins.auth },
  { key: 'player', name: 'Player data', detail: 'Profile, stats, season and leaderboards', origin: serviceOrigins.player },
  { key: 'economy', name: 'Economy', detail: 'Inventory, cases, market and trades', origin: serviceOrigins.economy },
  { key: 'moderation', name: 'Moderation', detail: 'Reports, verdict and feedback', origin: serviceOrigins.moderation },
  { key: 'chat', name: 'Chat', detail: 'Community chat', origin: serviceOrigins.chat },
  { key: 'replays', name: 'Replays', detail: 'Shared replays and match replays', origin: serviceOrigins.replays },
];

// One row per check run and service. Kept for 7 days; the page shows 24 hours.
sqlite.exec(`
CREATE TABLE IF NOT EXISTS lined_status_history (
  checked_at INTEGER NOT NULL,
  service TEXT NOT NULL,
  up INTEGER NOT NULL,
  PRIMARY KEY (checked_at, service)
);
CREATE INDEX IF NOT EXISTS idx_status_history_time ON lined_status_history(checked_at);
`);
const statusInsertStmt = sqlite.prepare(
  `INSERT OR IGNORE INTO lined_status_history (checked_at, service, up) VALUES (?, ?, ?)`,
);
const statusPruneStmt = sqlite.prepare(`DELETE FROM lined_status_history WHERE checked_at < ?`);
const statusHistoryStmt = sqlite.prepare(
  `SELECT service, checked_at, up FROM lined_status_history WHERE checked_at >= ? ORDER BY checked_at ASC`,
);

const STATUS_CACHE_MS = 10_000;
const STATUS_HOUR_MS = 3_600_000;
const STATUS_KEEP_MS = 7 * 86_400_000;
let statusCache: { at: number; remote: boolean; rows: StatusRow[] } | null = null;
let lastStatusPrune = 0;
let statusMonitorStarted = false;

function recordStatusRows(at: number, rows: StatusRow[]): void {
  const bucket = Math.floor(at / 60_000) * 60_000;
  try {
    for (const r of rows) statusInsertStmt.run(bucket, r.key, r.up ? 1 : 0);
    if (at - lastStatusPrune >= STATUS_HOUR_MS) {
      lastStatusPrune = at;
      statusPruneStmt.run(at - STATUS_KEEP_MS);
    }
  } catch {
    // Status history is best-effort; never break the page over a store error.
  }
}

async function probeHealth(origin: string): Promise<boolean> {
  try {
    const res = await fetch(`${origin}/api/health`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: unknown };
    return body?.ok === true;
  } catch {
    return false;
  }
}

function databaseUp(): boolean {
  try {
    sqlite.prepare('SELECT 1 AS n').get();
    return true;
  } catch {
    return false;
  }
}

async function statusRows(remote: boolean, force = false): Promise<StatusRow[]> {
  const now = Date.now();
  if (!force && statusCache && statusCache.remote === remote && now - statusCache.at < STATUS_CACHE_MS) {
    return statusCache.rows;
  }
  const checks = await Promise.all(
    STATUS_SERVICES.map(async (s) => ({
      key: s.key,
      name: s.name,
      detail: s.detail,
      up: remote && s.origin ? await probeHealth(s.origin) : true,
    })),
  );
  const rows = [...checks];
  rows.splice(1, 0, {
    key: 'database',
    name: 'Database',
    detail: 'Shared account, stats and economy store',
    up: databaseUp(),
  });
  statusCache = { at: now, remote, rows };
  recordStatusRows(now, rows);
  return rows;
}

type StatusHistoryRow = { service: string; checked_at: number; up: number };
type StatusHistoryView = {
  bars: { state: 'up' | 'down' | 'none'; label: string }[];
  uptime: number | null;
};

function readStatusHistory(now: number): StatusHistoryRow[] {
  const start = Math.floor(now / STATUS_HOUR_MS) * STATUS_HOUR_MS - 23 * STATUS_HOUR_MS;
  try {
    return statusHistoryStmt.all(start) as StatusHistoryRow[];
  } catch {
    return [];
  }
}

function statusHistoryFor(service: string, rows: StatusHistoryRow[], now: number): StatusHistoryView {
  const end = Math.floor(now / STATUS_HOUR_MS) * STATUS_HOUR_MS;
  const start = end - 23 * STATUS_HOUR_MS;
  const up = new Array<number>(24).fill(0);
  const down = new Array<number>(24).fill(0);
  let totalUp = 0;
  let total = 0;
  for (const r of rows) {
    if (r.service !== service) continue;
    const idx = Math.floor((r.checked_at - start) / STATUS_HOUR_MS);
    if (idx < 0 || idx > 23) continue;
    if (r.up) {
      up[idx]! += 1;
      totalUp += 1;
    } else {
      down[idx]! += 1;
    }
    total += 1;
  }
  const bars = Array.from({ length: 24 }, (_, i) => {
    const hour = new Date(start + i * STATUS_HOUR_MS).toISOString().slice(11, 13);
    const state: 'up' | 'down' | 'none' = up[i]! + down[i]! === 0 ? 'none' : down[i]! > 0 ? 'down' : 'up';
    const label = `${hour}:00 UTC — ${state === 'none' ? 'no data' : state === 'up' ? 'operational' : 'unavailable'}`;
    return { state, label };
  });
  return { bars, uptime: total > 0 ? Math.round((totalUp / total) * 1000) / 10 : null };
}

function startStatusMonitor(remote: boolean): void {
  if (statusMonitorStarted) return;
  statusMonitorStarted = true;
  const tick = () => {
    void statusRows(remote, true).catch(() => {});
  };
  tick();
  setInterval(tick, 60_000).unref();
}

async function statusPage(remote: boolean): Promise<string> {
  const now = Date.now();
  const rows = await statusRows(remote);
  const history = readStatusHistory(now);
  const allUp = rows.every((r) => r.up);
  const list = rows
    .map((r) => {
      const h = statusHistoryFor(r.key, history, now);
      const bars = h.bars
        .map((b) => `<span class="bar ${b.state}" title="${esc(b.label)}"></span>`)
        .join('');
      const uptime = h.uptime === null ? 'No history yet' : `${h.uptime}% uptime · 24h`;
      return `<li class="${r.up ? 'up' : 'down'}"><div class="svc-row"><span class="dot" aria-hidden="true"></span><span class="svc"><b>${esc(r.name)}</b><small>${esc(r.detail)}</small></span><span class="state">${r.up ? 'Operational' : 'Unavailable'}</span></div><div class="history"><div class="bars" role="img" aria-label="Last 24 hours history for ${esc(r.name)}: ${h.uptime === null ? 'no data' : `${h.uptime}% uptime`}">${bars}</div><span class="uptime">${uptime}</span></div></li>`;
    })
    .join('');
  const body = `
<div class="status-summary ${allUp ? 'up' : 'down'}" role="status"><span class="dot" aria-hidden="true"></span>${allUp ? 'All systems operational' : 'Some services are unavailable'}</div>
<p class="status-when">Checked at ${new Date(now).toISOString().slice(11, 19)} UTC. Reload the page to check again.</p>
<ul class="status-list">${list}</ul>
<p class="status-legend">History covers the last 24 hours. Each bar is one hour: green means every check passed, red means at least one check failed, and gray means no data. Checks run about once a minute.</p>
<p>If a service is unavailable, some parts of the game may not work. Try again in a minute. If the problem stays, report it on <a href="/support">Support</a>.</p>`;
  return render({
    path: '/status',
    title: 'Service Status — Lined',
    description:
      'Live status of the Lined game site, database, accounts, player data, economy, moderation, chat and replays.',
    heading: 'Service status',
    styles: STATUS_CSS,
    body,
  });
}

function send(res: Response, html: string, maxAge: number) {
  // Browser-cached only: a page held in the edge cache would be served before
  // the origin, bypassing under-attack mode and keeping an old deploy alive.
  setCdnCache(res, maxAge >= 3600 ? CDN.pageLong : CDN.page);
  res.type('html').send(html);
}

// Unknown URLs get a real 404 (not the app shell with a 200, which search
// engines index as duplicate "soft 404" pages).
export const NOT_FOUND_HTML = render({
  path: '/404',
  title: 'Page not found — Lined',
  description: 'This page does not exist.',
  heading: 'Page not found',
  body: '<p class="lede">That page doesn\'t exist. The arena does.</p>',
}).replace('<meta name="color-scheme" content="dark">', '<meta name="color-scheme" content="dark">\n<meta name="robots" content="noindex">');

export function mountSeoPages(app: Express, opts: { remoteServices?: boolean } = {}): void {
  const remoteServices = opts.remoteServices === true;
  startStatusMonitor(remoteServices);
  for (const page of STATIC_PAGES) {
    const html = render(page);
    app.get(page.path, (_req, res) => send(res, html, 3600));
  }
  app.get('/leaderboard', (_req, res) => send(res, leaderboardPage(), 60));
  app.get('/status', (_req, res, next) => {
    statusPage(remoteServices)
      .then((html) => {
        setCdnCache(res, CDN.private);
        res.type('html').send(html);
      })
      .catch(next);
  });
}
