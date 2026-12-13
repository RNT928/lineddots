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
| `Vite+` product name | `Lined` |
| `voidzero-dev/vite-plus`, `viteplus.dev`, `vite.plus` | `lineddots/lined`, `lineddots.up.railway.app` |
| `voidzero-dev/setup-vp` | `lineddots/setup-lined` |

## What the rebrand leaves alone

- `LICENSE` and the copyright notice — MIT, verbatim.
- The names of the bundled sub-tools that are real npm packages (Vite, Vitest, Oxlint,
  Oxfmt, Rolldown, tsdown, oxc-node, `vite-task`) and `vite.config.ts`, the config file
  those tools read. Renaming a package specifier would break the install; the product
  name in prose is `Lined`.
- Node.js download URLs (`nodejs.org`), which `lined env` installs runtimes from.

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

## C++ port

`cpp/` holds a C++20 port of the `linedx` command layer: the argument parser, script
detection, and the decisions the command makes before it runs anything. It has no
dependency, and it replays `crates/lined_global_cli/src/commands/linedx_script_cases.json`,
the same table the Rust command and the project-local bin use. `make test` in that
directory runs the table. See `cpp/README.md` for what is not ported: running Node.js,
`pnpm dlx`, and the binary lookups.
