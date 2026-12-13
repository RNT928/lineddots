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

# 2. The same script's error path: no installed `three`.
mkdir -p "$work/no-three"
compare build-engine-no-three "$work/no-three" "$repo/scripts/build-engine.mjs"

# 3. The script's whole job on a prepared tree.
prepare_engine_input "$work/engine-input"
compare build-engine-run "$work/engine-input" "$repo/scripts/build-engine.mjs"

# 4. node:url, node:module and node:fs/promises, with deliberate errors.
compare stdlib "$here/parity" "$here/parity/stdlib.mjs"

if [ "$status" != 0 ]; then
  echo "parity: at least one case differs" >&2
fi
exit "$status"
