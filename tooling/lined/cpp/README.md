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
| `console.log`, `console.info`, `console.warn`, `console.error` | Prints values the way Node.js prints them |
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
| `node:child_process` | `spawn` with real pipes, `execFileSync` without a shell, `execSync` and `spawnSync` through the system shell |
| `node:util` | `format` and `inspect` |
| `node:url` | `URL`, `URLSearchParams`, `fileURLToPath`, `pathToFileURL` |
| `node:module` | `createRequire`, `builtinModules`, `isBuiltin`; `require.resolve` |
| `node:fs/promises` | `readFile`, `writeFile`, `readdir`, `mkdir`, `stat`, `rm`, `access`, with Node's error codes |
| `node:crypto` | `createHash` and `createHmac` for `sha1`, `sha256`, `sha512`, with `hex` and `base64` digests, `randomUUID`, `randomBytes` and `timingSafeEqual` |
| `Buffer` | `from`, `alloc`, `allocUnsafe`, `concat`, `isBuffer`, `byteLength`, `toString` and `slice`, with the `utf8`, `hex`, `base64`, `latin1`, `ascii` and `utf16le` encodings |
| `node:assert` | `ok`, `equal`, `strictEqual`, `deepEqual`, `deepStrictEqual`, the `not` forms, `throws`, `doesNotThrow`, `fail`, `ifError`, `strict` |
| `node:util` | `format`, `inspect`, `isDeepStrictEqual` |
| `process.env` | The environment the process started with |
| `module`, `exports` | The CommonJS module object |

Each module runs once: the exports object is cached before the body runs, so two
modules that import each other see the other's first exports.

A `.js` file runs as CommonJS, unless its source has `import` or `export`, and a
`.mjs` file runs as a module. Top-level `await` works. A bare name resolves from the current directory upward.

`scripts/lan-url.mjs` from this repository runs on it, and prints the same lines as
Node.js does.

`make parity` runs the same files under Node.js and under `lined-js` and compares
stdout, stderr and the exit code, byte for byte:

| Case | What it covers |
| --- | --- |
| `scripts/lan-url.mjs` | `node:os` on the live interfaces |
| `scripts/build-engine.mjs`, no `three` installed | the script's error path |
| `scripts/build-engine.mjs`, prepared `three` tree | read, rewrite, `mkdir`, `readdir` with types, `stat`, `copyFile`, `rm` |
| `packages/browser-tests/scripts/check-fixture-freshness.mjs` | `node:url` `fileURLToPath` and `node:fs` `statSync` |
| `packages/perf-kit/lib/build.mjs` | `node:url` `fileURLToPath` and `pathToFileURL` |
| `packages/perf-kit/lib/rolldown-support.mjs` | `node:module` `createRequire` and `node:url` |
| `packages/rolldown/tests/behaviors/inline-common-chunks/run-root.mjs` | `node:url` `pathToFileURL`; prints a JSON summary |
| `crates/rolldown/tests/rolldown/function/format/export_proto_namespace/_test.mjs` | `node:module` and `node:assert`; exits 0 |
| `vite/playground/ssr-deps/read-file-content/index.js` | `node:fs/promises` through `require`; exits 0 |
| `crates/rolldown/tests/rolldown/function/inline_common_chunks/kept_as_file/computed_require/first.mjs` | prints a value from an imported CommonJS file |
| `crates/rolldown/tests/rolldown/issues/3529/main.mjs` | prints two objects whose values are `[Getter]` accessors |
| `crates/rolldown/tests/rolldown/function/output_paths_namespace_star_external/_test.mjs` | `node:assert/strict` and `node:module`; exits 0 |
| `crates/rolldown/src/runtime/runtime-head-node.js` | `node:module` in a `.js` module; exits 0 |
| `packages/perf-kit/lib/field/build-match.mjs` | `node:crypto` `createHash("sha256")` over a whole tree, `node:fs`, `node:path`; exits 0 |
| `tests/js/parity/child.mjs` | `spawn` and `execFileSync`: output, exit codes, signals, `ENOENT`, a working directory, an environment, stdin-free pipes |
| `tests/js/parity/buffer.mjs` | `Buffer` encodings, `alloc`, `concat`, a view from `slice`, `equals`, JSON, random bytes, `timingSafeEqual`, and how a Buffer prints |
| `packages/perf-kit/lib/replay/model.mjs` | `node:child_process` `spawn`, `node:crypto`, `node:fs`; exits 0 |
| `packages/perf-kit/lib/parity/anchor.mjs` | `node:child_process` `execFileSync`, `node:crypto`, `node:fs`; exits 0 |
| `packages/perf-kit/lib/cdp.mjs` | `node:child_process` `spawn` for a browser launch; exits 0 |
| `tests/js/parity/stdlib.mjs` | `node:url`, `node:module`, `node:fs/promises`, `node:crypto`, six error codes, and a `stat` of a fixed file |

The three `packages/...` files are real repository files, not fixtures. They load
their module graph and exit, so their parity is the same imports and the same exit.

A read of a directory fails the way Node.js fails it, from both `readFile` and
`readFileSync`:

```text
EISDIR -21 read true EISDIR: illegal operation on a directory, read
```

`code` is `EISDIR`, `errno` is -21, `syscall` is `read`, `path` is absent and the
message has no path. `stat()` returns the real `size`, `mtimeMs`, `ctimeMs` and
`atimeMs`, so the fixture compares `size` and the rounded `mtimeMs` of one file
that neither run changes.

`make parity` needs Node.js installed, because Node.js is the reference it
compares against.

`console.log`, `console.error` and `util.inspect` print a value the way Node.js
prints it: unquoted keys, single quotes (double when the string holds a single
quote), `[Getter]`, `[Setter]`, `[Getter/Setter]`, `[Object: null prototype]`,
`Map(2) { ... }`, `Set(2) { ... }`, `[Function: name]`, `[class Name]`, class name
prefixes, `[Circular *1]`, depth 2 with `[Object]`/`[Array]`, and a break at 80
columns into one entry per line. A getter is never called to print it.

An array of more than six entries groups its short entries into columns with the
same widths, padding and line breaks as Node.js, and an array past 100 entries
ends with `... N more items`. An `Error` prints `Name: message`, then the frames
with `file://` URLs and Node's indentation, then the three module-entry frames
while the module is still in its synchronous part; after an `await` those three
frames are gone, as in Node.js. An error inside an object or array keeps the
indentation of its place.

A `.js` file whose source has `import` or `export` at the start of a line runs as
a module, which is how Node.js repares such a file.

`Buffer` is a `Uint8Array` with Node.js's encodings: `utf8`, `hex`, `base64`,
`latin1`, `ascii` and `utf16le`. `from` copies, `slice` is a view, `concat`,
`alloc`, `isBuffer` and `byteLength` work, and printing a Buffer shows its bytes
in hex and stops at 50 bytes, as Node.js does.

`node:crypto` hashes the same bytes as Node.js: `sha1`, `sha256` and `sha512`,
with `hex` and `base64` digests, `update` calls that join, and HMAC.
`randomUUID` gives a version 4 identifier, `randomBytes` gives a `Buffer` of
random bytes, and `timingSafeEqual` compares two Buffers of equal length.

`node:child_process` starts a real program. `spawn` gives the child a pid, pipes,
`on('data')`, `once('exit')`, `once('close')`, `kill()` and a text `stdin`; the
runtime polls the pipes in its event loop and drains promise jobs between events,
so `await` works. `spawn` does not use a shell: an argument keeps its spaces,
quotes and `$`. `stdio` takes `pipe`, `ignore` or `inherit` for each stream. A
missing program emits an `error` event with `code: 'ENOENT'`, `errno: -2`,
`syscall: 'spawn <command>'` and `path`, then `close` with the error number, as
Node.js does. A killed child reports `(null, 'SIGTERM')`. `execFileSync` returns
stdout as text, and throws with `status`, `signal`, `stdout` and `stderr` on a
non-zero exit, and with `code: 'ENOENT'` on a missing program; it writes the
child's stderr through to ours, as Node.js does.

`import` of a `.cjs` file gives its `module.exports` as the default export, and a
`#!` line at the top of a file is dropped before the module prologue, so a
repository command-line script loads. `process.stdout.write` and
`process.stderr.write` print without a newline.

Candidates that a later item blocks are printed by the harness with the import
that blocks them, so an exclusion is never silent: `scripts/ensure-native.mjs`
(`node:module`, but the run ends in an uncaught `MODULE_NOT_FOUND` and Node.js
prints that stack from its own internals), `packages/perf-kit/lib/node/measure.mjs`
(`node:net`), `packages/perf-kit/lib/replay/run.mjs` (`node:http2`, after the
hashes, the files and the child processes),
`packages/rolldown/bin/cli.mjs` (`node:module`, but `../dist/cli.mjs` is not built),
the rolldown `_test.mjs` fixtures (their `dist/` is build output that this checkout
does not have), `packages/perf-kit/replay.mjs` (`node:zlib`, `node:http2`,
`node:net`), the oxc-node importer (`node:vm`), an uncaught
`MODULE_NOT_FOUND` that Node.js prints from its own internals, and `scripts/shot.mjs`,
`scripts/sfx-render.mjs`, `scripts/supervisor.mjs`, `server/pg-worker.mjs`
(`node:net`, `node:http`, `node:worker_threads`). The app code in
`server/` and `src/` is TypeScript, so it is out of reach until something reads
TypeScript.

Not there yet: TypeScript or JSX syntax, `node:http`, `node:net`, `node:https`,
`node:stream`, `node:zlib`, `node:vm`, `node:events`, `node:worker_threads`,
`fs.watch` and real asynchronous I/O. `Buffer` has no `write`, `copy` or
`readUInt32BE`, and no byte-level `fs` calls: `fs.readFileSync` still returns
text, and a child's output still arrives as text, not as bytes. `node:child_process`
has no `exec` or `execFile` (the asynchronous forms), no `shell: true`, no
`maxBuffer` and no Windows support. A script that needs one of them stops at that
import:

```text
$ build/lined-js tooling/lined/rolldown/packages/perf-kit/lib/node/measure.mjs
InternalError cannot find module 'node:net'
```

So this runs small scripts, not this repository's app, and not the toolchain. Node.js
stays until the `node:` modules exist and something reads TypeScript.
