#!/bin/sh
# Give the installed runtime the name `lined`.
#
#   tools/rename-to-lined.sh /path/to/prefix/bin
#
# It copies `node` to `lined`, so both names work while the rename is checked.
set -eu

directory=${1:-}
if [ -z "$directory" ] || [ ! -f "$directory/node" ]; then
  echo "usage: $0 <bin directory that holds the installed runtime>" >&2
  exit 2
fi

cp "$directory/node" "$directory/lined"
echo "made $directory/lined"
"$directory/lined" -p "process.release.name"
