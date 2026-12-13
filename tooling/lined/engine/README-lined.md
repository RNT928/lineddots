# lined engine

This directory is a fork of the Node.js source tree, renamed to `lined`.

- Upstream: https://github.com/nodejs/node, branch `v24.x`
- Licence: MIT, with the third-party notices in `LICENSE`
- Binary name: `lined`
- `process.release.name` reports `lined`

Node.js is a trademark of the OpenJS Foundation. This fork is not the Node.js
project, is not published by it, and does not use its name or logo as its own.

## What is here

What a build needs: `src/`, `lib/`, `deps/`, `tools/`, `configure`, the gyp
files, `Makefile`, `BUILDING.md` and `LICENSE`.

## What is not here

`doc/`, `test/`, `benchmark/`, `deps/v8/test/`, the OpenSSL test and doc trees,
the changelog, the governance and contribution files, and `.github/`. None of
them is needed to build the runtime.

## Build

```sh
cd tooling/lined/engine
./configure --prefix="$PWD/../../.lined"
make -j2
make install
```

The build needs Python 3, a C/C++ toolchain that V8 accepts (GCC 13 works), about
8 GB of memory for `-j2`, and roughly 3 GB of disk for `out/`. It takes 30 to 60
minutes on four cores. On a machine with less memory, use `-j1`: a single V8
compiler unit can need more than 2 GB.

`make install` puts the binary at `<prefix>/bin/node`. Copy it to `bin/lined`, or
run `tools/rename-to-lined.sh <prefix>/bin` after an install.
