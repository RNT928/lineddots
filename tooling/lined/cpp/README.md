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
| Which `lined/dist` holds the loader, and the argv Node.js gets (`build_node_args`, `file_url`) | `linedx_script.rs`: `resolve_loader_dir`, `choose_loader_dir`, `execute` |
| The `node_modules/.bin` directories a run sees first on `PATH`, and the `PATH` rewrite | `linedx.rs`: `local_bin_env`, `prepend_node_modules_bin_to_path` |
| Process spawn: inherited stdio, the child's `PATH` and cwd, exit code, 128 + signal | `shim/exec.rs`: `exec_tool` |
| `node_modules/.bin` lookup and `PATH` lookup for a command | `linedx.rs`: `find_local_binary`; `shim/dispatch.rs`: `find_system_tool` |

| Not ported yet | Why it needs more than a port |
| --- | --- |
| The `lined node` shim dispatch, the global install lookup, `pnpm dlx`, shell mode | Needs the install layout and the `LINED_ENV_FORBIDDEN` rules |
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
make            # build/linedx-decide, build/linedx-bundle, build/lined-js
make test       # 53 shared cases, 7 package specs, 5 programs, the loader, PATH
                # and argv checks, and the bundle that Node.js runs
make js-test    # runs tests/js/main.js through build/lined-js, then diffs the output
```

`CMakeLists.txt` builds the same three targets with CMake 3.20 or newer.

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

## Bundler

`linedx-bundle` is Lined's own bundler, written in C++. It has no Rust original:
the Rust toolchain gets this from Rolldown, and this file does the small part of
that job that `lined dev` and `lined build` need for simple projects.

```sh
build/linedx-bundle src/index.js -o dist/bundle.js
node dist/bundle.js
```

It reads the entry, follows its `import` statements, and writes one file. Each
module runs inside a wrapper function, and `__require` caches it, so the module
graph keeps its scopes and runs once.

Supported:

| Form | Written as |
| --- | --- |
| `import d from "x"` | `.default` of the module |
| `import { a, b as c } from "x"` | destructured from the module |
| `import * as ns from "x"` | the module object |
| `import "x"` | `__require` for its side effects |
| `export default`, `export const/let/var`, `export function`, `export class` | `__exports` properties |
| `export { a as b }`, `export * from "x"`, `export { a } from "x"` | `__exports` properties |
| `*.json` files | a default export |
| bare names | `node_modules`, with `module` then `main` |

Not supported: TypeScript or JSX syntax, CommonJS `require`, dynamic `import()`,
and top-level `await`. A module that does not resolve stops the bundle with the
file and the specifier. Files are copied as text; nothing is minified.

## Runtime

`lined-js` is Lined's own JavaScript runtime, in C++. It is a start, not a copy of
Node.js: the engine is QuickJS (vendored in `runtime/quickjs`, MIT), and the code
around it is ours.

```sh
build/lined-js tests/js/main.js one two
```

It reads a `.js` file and runs it. It gives the file:

| Name | What it does |
| --- | --- |
| `console.log`, `console.info`, `console.warn`, `console.error` | Prints values; objects print as JSON |
| `process.argv` | `["lined", <script>, ...arguments]` |
| `process.exit(code)` | Stops with that code |
| `process.cwd()` | The current directory |
| `fs.readFileSync`, `fs.writeFileSync`, `fs.existsSync` | Text files |
| `require` | CommonJS modules, JSON files, `node_modules` with `main`, and `require("fs")` / `require("path")` |
| `path` | `join`, `dirname`, `basename`, `extname`, `resolve`, `isAbsolute`, `sep` |
| `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` | Timers that run after the entry file |
| `__dirname` | The module's own directory |
| `import` / `export` | A `.mjs` file runs as a module: relative paths, `node_modules`, and a JSON file as its default export |
| `node:fs`, `node:path`, `node:os` | The same objects, as modules with named exports |
| `node:child_process` | `execSync`, `spawnSync` through the system shell |
| `node:util` | `format` and `inspect` |
| `node:url` | `URL`, `URLSearchParams`, `fileURLToPath`, `pathToFileURL` |
| `node:module` | `createRequire`, `builtinModules`, `isBuiltin`; `require.resolve` |
| `node:fs/promises` | `readFile`, `writeFile`, `readdir`, `mkdir`, `stat`, `rm`, `access`, with Node's error codes |
| `process.env` | The environment the process started with |
| `module`, `exports` | The CommonJS module object |

Each module runs once: the exports object is cached before the body runs, so two
modules that import each other see the other's first exports.

A `.js` file runs as CommonJS and a `.mjs` file runs as a module. Top-level
`await` works. A bare name resolves from the current directory upward.

`scripts/lan-url.mjs` from this repository runs on it, and prints the same lines as
Node.js does.

`make parity` runs the same files under Node.js and under `lined-js` and compares
stdout, stderr and the exit code, byte for byte:

| Case | What it covers |
| --- | --- |
| `scripts/lan-url.mjs` | `node:os` on the live interfaces |
| `scripts/build-engine.mjs`, no `three` installed | the script's error path |
| `scripts/build-engine.mjs`, prepared `three` tree | read, rewrite, `mkdir`, `readdir` with types, `stat`, `copyFile`, `rm` |
| `tests/js/parity/stdlib.mjs` | `node:url`, `node:module`, `node:fs/promises`, and five error codes |

`make parity` needs Node.js installed, because Node.js is the reference it
compares against.

Not there yet: TypeScript or JSX syntax, the other `node:` modules (`module`, `url`,
`crypto`, `http`, `stream`, `zlib`, `fs/promises`, `worker_threads`, `events`, `net`,
`vm`), the network, and `.js` files that use `import`. This repository's own files stop at the first
`node:` module:

```text
$ build/lined-js server/pg-worker.mjs
InternalError cannot load 'node:worker_threads': the node: modules are not there yet
```

So this runs small scripts, not this repository's app, and not the toolchain. Node.js
stays until the `node:` modules exist and something reads TypeScript.
