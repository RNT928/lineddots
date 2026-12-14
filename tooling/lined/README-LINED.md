# Lined

Lined's toolchain source: the `lined` command and the `lined` / `@lined/*` packages behind
Vite, Vitest, Oxlint, Oxfmt, Rolldown, tsdown and oxc-node, owned here, in this repository.

This tree is **the source of truth**. Nothing in it is generated from an upstream clone any
more: no source is fetched to rebuild it, and the old `scripts/build-lined.mjs` (which
cloned the upstream repository and rewrote it) has been removed.

| | |
| --- | --- |
| Upstream base | Vite+ at commit `5e52047dec15182f6127634e4227325385504ecd`, MIT |
| Licence | MIT, `LICENSE` verbatim |
| Upstream checkouts | `rolldown/`, `vite/`, `oxc-node/` vendored here |

## The vendored upstream checkouts

Rolldown, Vite and oxc-node are not npm dependencies — Lined's toolchain builds them from
source, so
the repositories are committed in place, at the commits pinned in
`packages/tools/.upstream-versions.json`:

| Directory | Upstream | Pin |
| --- | --- | --- |
| `rolldown/` | rolldown/rolldown | `7b6091df` |
| `vite/` | vitejs/vite | `eab6b3bb` |
| `oxc-node/` | oxc-project/oxc-node | `9030d292` |

They are committed **without their `.git` directories** and carry the patches
`sync-remote` applies (oxc-node await detection, Vitest alignment, Vite branding), so
Cargo's path dependencies resolve straight from a checkout of this repository. No build
step clones anything: `toolchain.Dockerfile` fails early if one of the three is missing
instead of reaching for the network.

## Moving a pin

`packages/tools/src/sync-remote-deps.ts` is still the way to re-pin. With vendored trees it
is offline by default — an existing directory without `.git` is used as committed, and
nothing is cloned:

```sh
cd tooling/lined
node packages/tools/src/index.ts sync-remote            # merge catalogs, patch, brand
node packages/tools/src/index.ts sync-remote --offline  # same, but refuse to clone
```

To actually move to a newer upstream commit, update the hash in
`.upstream-versions.json` and run `sync-remote --clean`: that deletes the vendored trees
and clones the new pins (the only path that touches the network), after which the
resulting trees are committed again.

## What the rebrand changes

| Upstream | Lined |
| --- | --- |
| `vp`, `vpx`, `vpr` binaries | `lined`, `linedx`, `linedr` |
| `vp_*` crates | `lined_*` |
| `VP_*` environment variables | `LINED_*` |
| `vite-plus` npm package | `lined` |
| `@voidzero-dev/vite-plus-core` / `-prompts` / `-tools` | `@lined/core` / `@lined/prompts` / `@lined/tools` |
| `create-vite-plus` | `create-lined` |
| `vitePlus` config key, `VITE_PLUS` | `lined`, `LINED` |
| `<!--VITE PLUS START/END-->` markers in `AGENTS.md` | `<!--LINED START/END-->` |
| `Vite+` product name | `Lined` |
| `voidzero-dev/vite-plus`, `viteplus.dev`, `vite.plus` | `lineddots/lined`, `lineddots.up.railway.app` |
| `voidzero-dev/setup-vp` | `lineddots/setup-lined` |

An `AGENTS.md` written by an older release still carries the old markers. Lined reads
them, so the next update replaces that block where it stands instead of adding a
second one, and the file ends up with the new markers.

## What the rebrand leaves alone

- `LICENSE` and the copyright notice — MIT, verbatim.
- The names of the bundled sub-tools that are real npm packages (Vite, Vitest, Oxlint,
  Oxfmt, Rolldown, tsdown, oxc-node, `vite-task`) and `vite.config.ts`, the config file
  those tools read. Renaming a package specifier would break the install; the product
  name in prose is `Lined`.
- The engine under `engine/`, which is a fork of Node.js (MIT), not Vite+ content. Its
  upstream licence and notices stay in `engine/LICENSE` and `NOTICE`.

## The runtime: our own, built here

Lined runs the project on its own runtime, built from the engine fork in `engine/`:

```sh
./engine/build.sh          # configure + make + strip, then install ../runtime/node
```

`build.sh` writes `runtime/node`, and `bin/lined` is a link to it. The runtime
lives alone in `runtime/` because the toolchain puts that directory on PATH for
`node`, and a `lined` beside it would shadow the `lined` command in the scripts
the runtime runs. Both are build output and gitignored; the source in `engine/`
is committed.

When `runtime/node` is present, the toolchain runs it for the project:

- `download_runtime_for_project` returns that binary instead of resolving a version or
  downloading an archive, so `lined run dev`, `lined build` and `linedx` never fetch a
  Node.js release.
- The shims (`linedx`, `node`) and `lined env` name it as the runtime in use
  (`JsRuntime::for_version`, `ensure_installed`).
- `LINED_NODE_BINARY` points at a different local binary.
- `LINED_NODE_DIST_MIRROR` switches back to downloaded Node.js runtimes, which is what
  the mocked tests and any mirror-based CI use.

An explicit version request (`lined env exec 20`, `lined install -g`) still installs a
managed Node.js when that version is not in the cache, because those paths need the npm
that ships beside it. Without `runtime/node` every path works as before.

The images use it too: `toolchain.Dockerfile` builds the engine in its first stage and
every later stage runs on `/opt/lined-runtime/node`, so no image starts from a Node.js
base or downloads a release.

## Building the `lined` binary

`rust-toolchain.toml` pins `nightly-2026-08-02` with `rust-src` and two `*-none` targets;
`.cargo/config.toml` enables `-Z bindeps`. Cargo takes Rolldown as a **path** dependency
(`./rolldown/crates/rolldown_binding`), which is why the vendored trees are committed:

```sh
cd tooling/lined
rustup toolchain install                            # honours rust-toolchain.toml
pnpm install
pnpm bootstrap-cli                                  # rolldown, @lined/core, CLI, $LINED_HOME
```

That compiles Rolldown and Oxc from source: a long first build and a multi-GB `target/`
directory, both gitignored. `toolchain.Dockerfile` does exactly this and publishes the
result as `ghcr.io/lineddots/lined-toolchain`, so the app image never compiles Rust.


