#!/bin/sh
# Build the `lined` runtime from the source in this directory and put the binary
# at ../bin/lined.
#
#   ./build.sh            # 2 compile jobs, about 8 GB of memory
#   LINED_BUILD_JOBS=4 ./build.sh
#
# The first build takes 30 to 60 minutes on four cores. Later builds are
# incremental: a change to src or lib rebuilds in minutes.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
jobs=${LINED_BUILD_JOBS:-2}

cd "$here"

if [ ! -f config.gypi ] || [ ! -d out ]; then
  ./configure --prefix="$here/out-install"
fi

make -j"$jobs"

mkdir -p ../bin
cp out/Release/node ../bin/lined
strip ../bin/lined 2>/dev/null || true
# `lined` puts this directory on PATH for `node`, and the runtime is the only
# Node it ships, so expose the binary under both names.
ln -sfn lined ../bin/node
echo "built $here/../bin/lined"
../bin/lined -p "process.release.name + ' ' + process.version"
