#!/bin/sh
# Copies the recorded demo run (and the release manifest, when it exists) into this app's data/ folder.
# Run from anywhere; paths are resolved relative to this script. Copies only; never deletes source data.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
mkdir -p "$HERE/data"
SRC="$REPO/data/rc1/demo/demo_run.json"
[ -f "$SRC" ] || { echo "missing $SRC: run script/rc/demo.sh first" >&2; exit 1; }
cp "$SRC" "$HERE/data/demo_run.json"
echo "copied data/rc1/demo/demo_run.json"
FORK="$REPO/data/rc1/demo/demo_run_fork.json"
if [ -f "$FORK" ]; then
  cp "$FORK" "$HERE/data/demo_run_fork.json"
  echo "copied data/rc1/demo/demo_run_fork.json"
fi
MAN="$REPO/data/rc1/RC1_RELEASE_MANIFEST.json"
if [ -f "$MAN" ]; then
  cp "$MAN" "$HERE/data/RC1_RELEASE_MANIFEST.json"
  echo "copied data/rc1/RC1_RELEASE_MANIFEST.json"
else
  echo "no data/rc1/RC1_RELEASE_MANIFEST.json yet: the Security page will say the manifest is not generated"
fi
