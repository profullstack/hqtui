#!/bin/sh
# Install the Curses CPAN module (and FFI::Platypus for the hqtui binding, if
# the perl lacks it) into ./local with cpanm. Idempotent.
#
# Curses needs the ncurses headers. When the system has no libncurses-dev
# (no root here), use any ncursesw 6 headers we can find (mise's conda PHP
# ships them) and link against the system's runtime libncursesw.so.6 through
# unversioned symlinks in local/ncurses-lib.
set -eu
cd "$(dirname "$0")"
if perl -Ilocal/lib/perl5 -MCurses -MFFI::Platypus -e1 2>/dev/null; then
  echo "perl deps: up to date" >&2
  exit 0
fi
command -v cpanm >/dev/null || { echo "cpanm is required" >&2; exit 1; }
perl -MFFI::Platypus -e1 2>/dev/null || cpanm -q -n -L local FFI::Platypus

if [ ! -f /usr/include/curses.h ] && [ -z "${CURSES_CFLAGS:-}" ]; then
  inc=""
  for d in ${NCURSES_INCLUDE:-} \
           "$(mise where conda:php 2>/dev/null || true)/include/ncursesw" \
           /usr/local/include/ncursesw /opt/homebrew/opt/ncurses/include/ncursesw; do
    [ -n "$d" ] && [ -f "$d/curses.h" ] && { inc=$d; break; }
  done
  [ -n "$inc" ] || { echo "no ncurses headers found (install libncurses-dev or set NCURSES_INCLUDE)" >&2; exit 1; }
  sys=""
  for d in /usr/lib/x86_64-linux-gnu /usr/lib64 /usr/lib /lib/x86_64-linux-gnu; do
    [ -f "$d/libncursesw.so.6" ] && { sys=$d; break; }
  done
  [ -n "$sys" ] || { echo "no runtime libncursesw.so.6 found" >&2; exit 1; }
  mkdir -p local/ncurses-lib
  for l in ncursesw panelw menuw formw tinfo; do
    [ -f "$sys/lib$l.so.6" ] && ln -sf "$sys/lib$l.so.6" "local/ncurses-lib/lib$l.so"
  done
  L="-L$(pwd)/local/ncurses-lib"
  export CURSES_CFLAGS="-I$inc -I$(dirname "$inc")" CURSES_LDFLAGS="$L -lncursesw -ltinfo"
  export CURSES_PANEL_CFLAGS="$CURSES_CFLAGS" CURSES_PANEL_LDFLAGS="$L -lpanelw"
  export CURSES_MENU_CFLAGS="$CURSES_CFLAGS" CURSES_MENU_LDFLAGS="$L -lmenuw"
  export CURSES_FORM_CFLAGS="$CURSES_CFLAGS" CURSES_FORM_LDFLAGS="$L -lformw"
fi
cpanm -q -n -L local Curses
