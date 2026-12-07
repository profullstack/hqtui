#!/bin/sh
# Create .venv with the pinned competitor (Rich) if it is missing or stale.
# Idempotent: a matching .venv/.requirements stamp skips everything.
set -eu
cd "$(dirname "$0")"
if [ -x .venv/bin/python ] && cmp -s requirements.txt .venv/.requirements; then
  exit 0
fi
rm -rf .venv
python3 -m venv .venv
.venv/bin/python -m pip install --quiet --disable-pip-version-check -r requirements.txt
cp requirements.txt .venv/.requirements
