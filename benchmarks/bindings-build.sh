#!/bin/sh
# Build the shared Ruby/PHP/Perl binding engine (libhqtui_bindings.so plus the
# PHP Zend adapter hqtui_php.so) into benchmarks/bindings-build, Release.
# Idempotent: skips when both libraries exist and no engine source is newer.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
out="$here/bindings-build"
lib="$out/libhqtui_bindings.so"
php="$out/hqtui_php.so"
if [ -f "$lib" ] && [ -f "$php" ]; then
  newer=$(find "$root/ports/cpp" "$root/ports/c" "$root/ports/bindings" "$root/ports/php/native" \
    -path '*/build*' -prune -o -type f \
    \( -name '*.c' -o -name '*.h' -o -name '*.cpp' -o -name '*.hpp' -o -name 'CMakeLists.txt' \) \
    -newer "$lib" -print 2>/dev/null | head -1)
  if [ -z "$newer" ]; then
    echo "bindings-build: up to date" >&2
    exit 0
  fi
fi
php_config=${HQTUI_PHP_CONFIG:-}
if [ -z "$php_config" ]; then
  php_config=$(mise which php-config 2>/dev/null || command -v php-config)
fi
cmake -S "$root/ports/cpp" -B "$out" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF \
  -DHQTUI_BUILD_BINDINGS=ON -DHQTUI_PHP_CONFIG="$php_config" >&2
cmake --build "$out" --target hqtui_bindings hqtui_php --parallel 4 >&2
