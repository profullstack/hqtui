#!/bin/sh
# Install the pinned illwill into ./nimbledeps (if missing) and build both
# benchmarks with identical flags (-d:release). Idempotent.
set -eu
cd "$(dirname "$0")"
ILLWILL=0.4.1
if ! ls -d nimbledeps/pkgs2/illwill-$ILLWILL-* >/dev/null 2>&1; then
  nimble --nimbleDir:./nimbledeps -y install "illwill@$ILLWILL"
fi
ILLWILL_DIR=$(ls -d nimbledeps/pkgs2/illwill-$ILLWILL-* | head -n1)
FLAGS="-d:release --hints:off --verbosity:0"
nim c $FLAGS --path:../../ports/nim/src --nimcache:build/nimcache-hqtui --out:build/hqtui_bench hqtui_bench.nim
nim c $FLAGS --path:"$ILLWILL_DIR" -d:illwillVersion=$ILLWILL --nimcache:build/nimcache-illwill \
  --out:build/illwill_bench illwill_bench.nim
