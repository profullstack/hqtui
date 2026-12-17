#!/bin/sh
# Rebuild the checked-in C11 kernel. The Tavi app binary stays in a scratch directory.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tavi build examples/dashboard.tavi --out "$tmp/build"
for file in kernel.c kernel.h; do
    if [ "${1:-}" = --check ]; then
        cmp "$tmp/build/$file" "generated/$file"
    else
        cp "$tmp/build/$file" "generated/$file"
    fi
done
