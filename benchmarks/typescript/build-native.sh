#!/bin/sh
# Compile vercel-tui.ts to a native executable with scriptc, the way tui's docs
# ship an app. scriptc only uses clang as its linker driver, so where clang is
# missing gcc links the same objects instead.
set -e
cd "$(dirname "$0")"
if ! command -v clang >/dev/null 2>&1; then
  mkdir -p .shim
  printf '#!/bin/sh\n[ "$1" = -target ] && shift 2\nexec gcc "$@"\n' > .shim/clang
  chmod +x .shim/clang
  PATH="$PWD/.shim:$PATH"; export PATH
fi
./node_modules/.bin/scriptc build vercel-tui.ts -o vercel-tui-native
