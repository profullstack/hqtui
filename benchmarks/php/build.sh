#!/bin/sh
# Install php-tui from composer.lock into ./vendor. Fetches composer.phar
# (checksum-verified, gitignored) when composer is not on PATH.
set -eu
cd "$(dirname "$0")"
if command -v composer >/dev/null 2>&1; then
  composer install -n --quiet --no-dev
  exit 0
fi
if [ ! -f composer.phar ]; then
  curl -fsSLo composer.phar.part https://getcomposer.org/download/latest-stable/composer.phar
  expected=$(curl -fsSL https://getcomposer.org/download/latest-stable/composer.phar.sha256sum | cut -d' ' -f1)
  actual=$(sha256sum composer.phar.part | cut -d' ' -f1)
  [ "$expected" = "$actual" ] || { rm -f composer.phar.part; echo "composer.phar checksum mismatch" >&2; exit 1; }
  mv composer.phar.part composer.phar
fi
php composer.phar install -n --quiet --no-dev
