#!/bin/sh
# Build ncurses (pinned, checksummed) into vendor/ — the box has the ncursesw
# runtime but no headers — then both benchmark binaries. Everything is -O2.
set -eu
cd "$(dirname "$0")"
V=6.6
SHA256=355b4cbbed880b0381a04c46617b7656e362585d52e9cf84a67e2009b749ff11
JOBS=${JOBS:-4}
PREFIX="$PWD/vendor/install"
if [ ! -f "$PREFIX/lib/libncursesw.a" ]; then
  mkdir -p vendor
  [ -f "vendor/ncurses-$V.tar.gz" ] || curl -fsSL -o "vendor/ncurses-$V.tar.gz" "https://ftp.gnu.org/gnu/ncurses/ncurses-$V.tar.gz"
  echo "$SHA256  vendor/ncurses-$V.tar.gz" | sha256sum -c - >/dev/null
  rm -rf "vendor/ncurses-$V"
  tar -C vendor -xzf "vendor/ncurses-$V.tar.gz"
  (cd "vendor/ncurses-$V" && CFLAGS=-O2 ./configure --prefix="$PREFIX" \
      --without-shared --with-normal --without-debug --enable-widec --enable-ext-colors \
      --without-progs --without-tests --without-manpages --without-cxx --without-cxx-binding \
      --without-ada --disable-db-install --disable-stripping \
      --with-terminfo-dirs=/etc/terminfo:/lib/terminfo:/usr/share/terminfo:/usr/lib/terminfo \
      --with-default-terminfo-dir=/usr/share/terminfo >/dev/null \
    && make -j"$JOBS" libs >/dev/null && make install.libs >/dev/null)
fi
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DNCURSES_PREFIX="$PREFIX" >/dev/null
cmake --build build --parallel "$JOBS"
