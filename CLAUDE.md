# Lined — working notes for Claude

Browser railgun FPS. Three.js 0.184 (WebGL) client + React 19 / Tailwind 4 UI, a
`lined`-run `ws` server, SQLite. Live at lineddots.up.railway.app on Railway. Architecture: `docs/ARCHITECTURE.md`.
Roadmap: `docs/ROADMAP.md`.

## Commands
- `lined run dev` — `lined` dev server + game server (`linedx --watch server/index.ts`).
  `lined run <task>` (or `linedr <task>`) runs the `package.json` scripts; `lined install`
  installs (`--frozen-lockfile` in CI/Docker).
- Dev and build run on `lined`, this repo's toolchain (vendored in
  `tooling/lined`; its upstream provenance is in `NOTICE`). `lined.config.ts`
  imports `@lined/core`, and `scripts/rebrand-plugins.mjs` rewrites the `vite`
  specifier inside the installed React and Tailwind plugins to `@lined/core`, so
  no other build-tool name is in the graph. Its `dist/` is build output and is
  not committed, so on a clean checkout `scripts/link-core.mjs` links it into
  `node_modules` first —
  build it through the Dockerfile / toolchain image (README “Toolchain”) instead
  of expecting `lined run build` to work.
- `lined run typecheck && lined run lint` — must pass before any commit. `lined run build`
  for a production bundle check.
- No test suite. Verification is typecheck + lint + build + a visual check.
- Commit and push every finished change straight to `master` (no PR branch) once the
  touched files pass typecheck + eslint and the build succeeds.

## Visual test scenes
- `/play` → Solo vs bots (offline; no server needed) for in-match visuals and HUD.
- `/lockerlab` — cosmetic preview harness. `/podiumlab` — end-of-match podium harness.
- Screenshots for critique go in `design/shots/`. Reference images live in `design/refs/`.

## Hard rules
- Skill stays sacred: nothing cosmetic may affect aim, movement, hit detection, or visibility
  in a way that is an advantage. Server is authoritative; the client never reports scores/XP.
- All juice is frame-rate independent: use `1 - Math.exp(-k * dt)` smoothing, never
  per-frame constants. Respect the `reducedEffects` and `lowSpec` settings and the
  `effects.setQuality()` knob; expensive visuals must degrade on the low tier.
- The 3D loop runs full-rate; the React HUD receives a `HudState` at ~20 Hz. Never drive
  60 fps motion from React state — use CSS animations keyed by id, or the 3D loop.
- No new runtime dependencies without asking. Prefer `three/addons`.
- Dispose geometry/materials you create; share via `userData.shared` where cloned.

## Scope
Deliver what was asked at the scope intended. If you find a pre-existing bug, perf issue,
or behavior the task doesn't mention, don't fix or extend it in this change unless the
requested behavior cannot work without it; report it as a follow-up. Where the task is
ambiguous, implement the reading the surrounding code most directly supports and state the
assumption. Prefer targeted edits over whole-file rewrites; `src/LinedClient.tsx` is
large, edit surgically.

## Subagents
Delegate only for large, genuinely independent tracks (one owner per file; never split a
file across two builders). Don't use subagents to verify your own work — use typecheck,
lint, build, and screenshots. For visual work, a *fresh-context* critic that sees only
screenshots plus the references in `design/refs/` is the review mechanism.
