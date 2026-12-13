# `linedx` in C++

A C++20 port of the `linedx` command layer: the argument parser, script
detection and the decisions `execute_linedx` makes. No dependency: standard
library only.

## Scope

| Ported | Source |
| --- | --- |
| `parse_linedx_args`, `has_version_spec`, `extract_command_name` | `crates/lined_global_cli/src/commands/linedx.rs` |
| `detect`, `check_explicit_program`, the Node.js option lists, the shebang and path tests | `crates/lined_global_cli/src/commands/linedx_script.rs` |
| The decision order of `execute_linedx`: help, version, script, error, package | `crates/lined_global_cli/src/commands/linedx.rs` |

| Not ported yet | Why it needs more than a port |
| --- | --- |
| Running Node.js with the loader, `pnpm dlx`, shell mode | Needs process spawn and the `lined/dist` entries |
| Local `node_modules/.bin`, global install, `PATH` lookup | Needs the install layout and `LINED_ENV_FORBIDDEN` rules |
| The rest of the toolchain | Rolldown, Oxc, Vite and Vitest are 469k lines of Rust and TypeScript |

A token that is not a script falls through to `RunPackage`, which says what
`linedx` would look up.

## Behaviour

`crates/lined_global_cli/src/commands/linedx_script_cases.json` stays the contract.
The Rust command, the project-local bin in TypeScript and this port all replay
the same table, so the three cannot drift apart.

## Build and test

```sh
cd tooling/lined/cpp
make            # build/linedx-decide
make test       # replays the shared case table: 53 cases, 7 package specs, 5 programs
```

`CMakeLists.txt` builds the same two targets with CMake 3.20 or newer.

## Use

```sh
build/linedx-decide <cwd> [args...]
```

```text
$ build/linedx-decide . --watch --tsconfig cli.json ./main.ts
run-script
arg	./main.ts
tsconfig	cli.json
watch	true
```
