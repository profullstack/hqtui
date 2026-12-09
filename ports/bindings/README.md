# Shared native bindings: Ruby, PHP, Perl, Nim

Experimental bindings, not independent renderer ports. Custom applications build
widget trees in their own language; a versioned C ABI parses a bounded batch and
uses the C++ layout/widgets plus the C11 framebuffer/diff renderer. The JSON tree
is retained and only reparsed on `set`, not on every render. No per-cell FFI calls,
JSON subprocess pipe, JavaScript runtime or child demo executable is involved.

Nim compiles the engine from source into the program (no shared library) and
requires Nim 2.2.4+; it installs with Nimble, see [Nim](../nim/README.md).
Ruby uses Fiddle. Perl uses FFI::Platypus. PHP prefers a tiny compiled Zend adapter
to the same C ABI (so FFI need not be enabled); an FFI path is available otherwise.
The full eleven-screen example calls the shared C++ demo **inside the language VM**,
including its Linux collectors, responsive layouts, input and terminal loop.
This explicit reuse is how demo fixes reach all four bindings together.

All twenty-eight widgets cross the ABI, the same list the native ports draw. The
one thing that does not is a widget whose *content* is another container: a
scene travels as JSON, so a modal takes a title, a message and buttons rather
than an arbitrary subtree. See [PROTOCOL.md](PROTOCOL.md) for the field list.

## Launch latest

```sh
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --mise ruby
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --mise php
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --mise perl
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --mise nim
```

Replace `--mise` with `--system` for installed runtimes/build tools. Every launch
fetches current main and prints the source revision. First builds compile native
code; later launches reuse that revision. Host GCC/Clang and Make are required.
Build scratch also lives under the demo cache, so a separate `/tmp` quota does
not break linking. Failed builds are retried; they never get a ready marker.
Mise supplies pinned CMake and runtimes; PHP uses `conda:php` prebuilt packages.
Vanilla additionally requires CMake, Ruby Fiddle, Perl cpanm (if Platypus is missing),
and PHP development headers/php-config or enabled FFI. Perl dependencies go in a
private ABI-keyed cache, never into the global Perl installation.

Linux/macOS terminals are supported; live data requires Linux, with sample mode
defaulting on macOS. Use `--sim`, `--snapshot`, `--screen traffic`, and 1–9/0/Tab.
Host permissions and available utilities determine actual live rows.

## Build locally

```sh
cmake -S ports/cpp -B ports/cpp/build-bindings \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF \
  -DHQTUI_BUILD_BINDINGS=ON
cmake --build ports/cpp/build-bindings --target hqtui_bindings --parallel 2
ruby ports/ruby/examples/hello.rb
```

For the PHP native adapter, add `-DHQTUI_PHP_CONFIG=/absolute/path/to/php-config`
matching the PHP binary, then build target `hqtui_php`. Run PHP with
`-d extension=/absolute/path/to/build-bindings/hqtui_php.so`. This flag is scoped
to the current invocation and does not edit php.ini. Without the adapter, PHP
must provide its FFI extension and permit CLI FFI calls.

The Ruby, PHP and Perl loaders find this conventional checkout build or use
`HQTUI_NATIVE_LIB` to select an explicitly installed shared library. Copying one of
those packages alone does not install the engine. RubyGems/Composer/CPAN metadata is
included, but those packages have **not** been published to their registries.

## API and tests

- [Ruby example](../ruby/examples/hello.rb), [PHP example](../php/examples/hello.php), [Perl example](../perl/examples/hello.pl), [Nim example](../nim/examples/hello.nim).
- `Scene.set(tree)` sends a batch; `render` returns text, full ANSI or ANSI diff.
- `with_terminal` / `withTerminal` acquires/restores the terminal; `present` handles
  resize and output, `poll` returns raw key/escape bytes for application handling.
  Use structured cleanup even when application code raises an exception.
- [Protocol and limits](PROTOCOL.md), [C ABI](include/hqtui_bindings.h).

Compile Nim first with `sh ports/nim/tests/build.sh` from the repository root.
The acceptance runner `tests/check.py` uses the actual language runtimes, checks 268 shared
TypeScript demo-body frames per binding, exercises independent widget builders,
UTF-8, errors, ownership, diff/resize, eleven-tab PTYs, custom interactive apps and
signal cleanup. Linux additionally checks live snapshots and injected sensor,
traffic, session, HTTP and container data through the real collectors. Core memory/error-path
checks run through the native ABI under address/undefined-behavior sanitizers.

The APIs are experimental: the builders expose every widget in the shared
protocol, including overlays. They do not expose the complete TypeScript API
or a normalized high-level input API.
Shared demo parity does not imply complete library/control parity. JSON batching
avoids per-cell crossings but still costs serialization/parsing on updates; no
zero-allocation or end-to-end speed claim is made without measurements.
