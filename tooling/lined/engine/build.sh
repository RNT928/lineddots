#!/bin/sh
# Build the `lined` runtime from the source in this directory.
#
# The binary lands at ../runtime/node. That directory holds nothing else,
# because `lined` puts it on PATH for `node` and a `lined` beside it would
# shadow the `lined` command in the scripts the runtime runs. ../bin/lined is a
# link to it, for running the runtime by hand.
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

mkdir -p ../runtime ../bin
cp out/Release/node ../runtime/node
strip ../runtime/node 2>/dev/null || true
chmod 755 ../runtime/node
ln -sfn ../runtime/node ../bin/lined
echo "built $here/../runtime/node"
../runtime/node -p "process.release.name + ' ' + process.version"
