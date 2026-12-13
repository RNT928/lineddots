#!/usr/bin/env bash
# Differential harness: run one file under Node.js and under `lined-js`, and
# compare stdout, stderr and the exit code, byte for byte.
#
#   make parity                     # from tooling/lined/cpp
#   LINED=/path/to/lined-js tests/js/parity.sh
#
# A case that needs its own directory gets one under a temporary root, so a
# script that writes files never touches the repository.
set -u

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../../.." && pwd)
lined=${LINED:-$here/../../build/lined-js}

if ! command -v node >/dev/null 2>&1; then
  echo "parity: node is needed for the comparison, and it is not installed" >&2
  exit 2
fi
if [ ! -x "$lined" ]; then
  echo "parity: $lined is missing; run 'make build/lined-js' first" >&2
  exit 2
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
status=0

# compare <name> <directory> <script> [arguments...]
compare() {
  local name=$1 dir=$2 script=$3
  shift 3
  mkdir -p "$work/$name" "$dir"
  ( cd "$dir" && node "$script" "$@" ) >"$work/$name/node.out" 2>"$work/$name/node.err"
  echo $? >"$work/$name/node.code"
  ( cd "$dir" && "$lined" "$script" "$@" ) >"$work/$name/lined.out" 2>"$work/$name/lined.err"
  echo $? >"$work/$name/lined.code"

  local ok=1
  diff -u "$work/$name/node.out" "$work/$name/lined.out" || ok=0
  diff -u "$work/$name/node.err" "$work/$name/lined.err" || ok=0
  diff -u "$work/$name/node.code" "$work/$name/lined.code" || ok=0
  if [ "$ok" = 1 ]; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    status=1
  fi
}

# A case we cannot run yet, with the import that blocks it. Printed on every
# run, so an exclusion is never silent.
skip() {
  printf 'skip %s\n     %s\n' "$1" "$2"
}

# A small, real `three` + `@types/three` tree, so `scripts/build-engine.mjs` can
# run its whole job: read, rewrite, mkdir, readdir, stat, copy and remove.
prepare_engine_input() {
  local dir=$1
  python3 - "$dir" <<'PY'
import json, pathlib, sys

root = pathlib.Path(sys.argv[1])
addons = [
    'controls/OrbitControls.js',
    'environments/RoomEnvironment.js',
    'geometries/ConvexGeometry.js',
    'geometries/RoundedBoxGeometry.js',
    'math/ConvexHull.js',
    'modifiers/TessellateModifier.js',
    'objects/Reflector.js',
    'postprocessing/EffectComposer.js',
    'postprocessing/MaskPass.js',
    'postprocessing/OutputPass.js',
    'postprocessing/Pass.js',
    'postprocessing/RenderPass.js',
    'postprocessing/SMAAPass.js',
    'postprocessing/ShaderPass.js',
    'postprocessing/UnrealBloomPass.js',
    'shaders/CopyShader.js',
    'shaders/LuminosityHighPassShader.js',
    'shaders/OutputShader.js',
    'shaders/SMAAShader.js',
    'shaders/VignetteShader.js',
    'utils/BufferGeometryUtils.js',
]

def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)

three = root / 'node_modules' / 'three'
types = root / 'node_modules' / '@types' / 'three'

write(three / 'package.json', json.dumps({'name': 'three', 'version': '0.184.0'}))
write(three / 'LICENSE', 'MIT (c) three.js authors\n')
write(three / 'build' / 'three.module.js',
      "// Copyright 2010-2026 Three.js Authors\nimport './three.core.js';\nexport * from './three.core.js';\nexport const name = 'three';\n")
write(three / 'build' / 'three.core.js',
      "// Copyright 2010-2026 Three.js Authors\nexport const core = 1;\n")
for rel in addons:
    write(three / 'examples' / 'jsm' / rel,
          "// Copyright 2010-2026 Three.js Authors\nexport const value = 1;\n")

write(types / 'index.d.ts', "export declare const value: number;\n")
write(types / 'src' / 'Three.d.ts', "export declare const value: number;\n")
for rel in addons:
    decl = rel.replace('.js', '.d.ts')
    write(types / 'examples' / 'jsm' / decl, "export declare const value: number;\n")
PY
}

# 1. A repository script that reads the network interfaces.
compare lan-url "$repo" "$repo/scripts/lan-url.mjs"

# 2. The build-engine script's error path: no installed `three`.
mkdir -p "$work/no-three"
compare build-engine-no-three "$work/no-three" "$repo/scripts/build-engine.mjs"

# 3. The build-engine script's whole job on a prepared tree.
prepare_engine_input "$work/engine-input"
compare build-engine-run "$work/engine-input" "$repo/scripts/build-engine.mjs"

# 4. Real repository files that import node:url or node:module. They load their
#    module graph and exit 0; the harness proves the same imports and exit.
perfkit=$repo/tooling/lined/rolldown/packages/perf-kit/lib
browsertests=$repo/tooling/lined/rolldown/packages/browser-tests/scripts
compare freshness "$browsertests" "$browsertests/check-fixture-freshness.mjs"
compare perf-build "$perfkit" "$perfkit/build.mjs"
compare perf-support "$perfkit" "$perfkit/rolldown-support.mjs"

# 5. Real repository files that print, or run and exit 0, through the new
#    modules: node:assert, node:util isDeepStrictEqual, node:module, node:url.
behaviors=$repo/tooling/lined/rolldown/packages/rolldown/tests/behaviors/inline-common-chunks
compare run-root "$behaviors" "$behaviors/run-root.mjs"
format=$repo/tooling/lined/rolldown/crates/rolldown/tests/rolldown/function/format/export_proto_namespace
compare export-proto-namespace "$format" "$format/_test.mjs"
ssr=$repo/tooling/lined/vite/playground/ssr-deps/read-file-content
compare ssr-read-file "$ssr" "$ssr/index.js"
computed=$repo/tooling/lined/rolldown/crates/rolldown/tests/rolldown/function/inline_common_chunks/kept_as_file/computed_require
compare cjs-default "$computed" "$computed/first.mjs"

# 6. Object printing: accessors from an imported CommonJS file, and a namespace
#    with the same shape, both print as Node.js prints them.
issued=$repo/tooling/lined/rolldown/crates/rolldown/tests/rolldown/issues/3529
compare issue-3529 "$issued" "$issued/main.mjs"
exports_ns=$repo/tooling/lined/rolldown/crates/rolldown/tests/rolldown/function/output_paths_namespace_star_external
compare output-namespace "$exports_ns" "$exports_ns/_test.mjs"
runtime=$repo/tooling/lined/rolldown/crates/rolldown/src/runtime
compare runtime-head "$runtime" "$runtime/runtime-head-node.js"
field=$repo/tooling/lined/rolldown/packages/perf-kit/lib/field
compare crypto-field "$field" "$field/build-match.mjs"

# 7. node:url, node:module and node:fs/promises, with deliberate errors and a
#    stat whose size and mtime both runtimes must report the same way.
compare stdlib "$here/parity" "$here/parity/stdlib.mjs"
compare child-process "$here/parity" "$here/parity/child.mjs"
compare buffer "$here/parity" "$here/parity/buffer.mjs"
compare replay-model "$repo/tooling/lined/rolldown/packages/perf-kit/lib/replay" \
  "$repo/tooling/lined/rolldown/packages/perf-kit/lib/replay/model.mjs"
compare replay-anchor "$repo/tooling/lined/rolldown/packages/perf-kit/lib/parity" \
  "$repo/tooling/lined/rolldown/packages/perf-kit/lib/parity/anchor.mjs"
compare cdp "$repo/tooling/lined/rolldown/packages/perf-kit/lib" \
  "$repo/tooling/lined/rolldown/packages/perf-kit/lib/cdp.mjs"

# Candidates that a later item blocks. Each line names the import.
skip "scripts/ensure-native.mjs" \
  "node:module — the run ends in an uncaught MODULE_NOT_FOUND, and Node.js prints that stack from its own internals, so stderr cannot match byte for byte"
skip "packages/perf-kit/lib/node/measure.mjs" \
  "node:net — sockets are a later item"
skip "packages/perf-kit/lib/replay/run.mjs" \
  "node:crypto — crypto is a later item"
skip "packages/rolldown/bin/cli.mjs" \
  "node:module — it loads ../dist/cli.mjs, which this checkout has not built"
skip "rolldown *_test.mjs fixtures" \
  "the dist/ next to each fixture is build output, and this checkout has not built it"
skip "oxc-node/core/importer.mjs" \
  "node:vm — a later item"
skip "scripts/shot.mjs, scripts/sfx-render.mjs, scripts/supervisor.mjs, server/pg-worker.mjs" \
  "node:net, node:http, node:crypto, node:worker_threads — later items"
skip "packages/perf-kit/replay.mjs" \
  "node:crypto, then node:zlib, node:http2 and node:net — later items"
skip "rolldown cjs_compat/require/create_require/main.js" \
  "node:module — it runs, but Node.js adds a MODULE_TYPELESS_PACKAGE_JSON warning that contains the process id"
skip "oxc-node importer host.mjs" \
  "node:vm, and its own output quotes a Node-internal stack"
skip "rolldown output_paths_namespace_star_external/barrel.js, and every .js file with module syntax" \
  "node:url — it runs, but Node.js adds a MODULE_TYPELESS_PACKAGE_JSON warning that contains the process id"
skip "rolldown scripts/misc/split-debuginfo.mjs" \
  "it runs rustc -vV, and rustc is not installed here, so both runtimes stop"
skip "rolldown tree_shaking/require_module_determined_in_runtime/main.mjs" \
  "prints a function but imports no node: module, and Node.js adds the typeless-package warning"

if [ "$status" != 0 ]; then
  echo "parity: at least one case differs" >&2
fi
exit "$status"
