# QuickJS, vendored for `lined-js`

Lined's own JavaScript runtime needs an engine to run JavaScript. This folder is
that engine: [QuickJS-ng](https://github.com/quickjs-ng/quickjs), version 0.18.0,
commit `6ec2310`, MIT licensed.

The files are copied unchanged from the release tree:

| File | Why it is here |
| --- | --- |
| `quickjs.c`, `quickjs.h`, `quickjs-atom.h`, `quickjs-opcode.h`, `quickjs-c-atomics.h` | The engine and its API |
| `libregexp.c`, `libregexp.h`, `libregexp-opcode.h` | Regular expressions, which JavaScript needs |
| `libunicode.c`, `libunicode.h`, `libunicode-table.h` | Unicode tables for strings and regular expressions |
| `dtoa.c`, `dtoa.h` | Number to text |
| `cutils.h`, `list.h`, `unicode_gen_def.h` | Helper headers the sources include |
| `builtin-*.h` | Built-in JavaScript source the engine embeds |
| `LICENSE` | The MIT notice, kept as the licence requires |

The helpers we do not use (`qjs`, `qjsc`, the libc layer, the tests, the WASI
builds) were not copied.

Lined's own code is `../lined_js.cpp`: the module loader, `console`, `process`,
`fs`, and the command line. Nothing in this folder is ours.

To update: copy the same files from a newer QuickJS-ng release, then run
`make build/lined-js && make js-test` in the folder above. If a build fails on a
missing file, add it to this table with the reason.
