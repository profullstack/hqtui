# HQTUI PHP bindings (experimental)

Language-friendly widget APIs over the shared native C/C++ engine. These are
bindings, not a separately implemented renderer. The eleven-screen demo runs inside
the PHP runtime; it does not launch the C++ executable.

```sh
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --mise php
curl -fsSL https://hqtui.com/demo.sh | sh -s -- --system php
```

Both update before launch. GCC/Clang and Make are required. Mise also provides
CMake and the pinned runtime. See [build prerequisites, native library setup and
API limitations](../bindings/README.md). Linux supplies live collectors; macOS
uses sample mode by default.

[Build your own CLI](examples/hello.php) using panels, text, meters, graphs,
tables and the native terminal transport. The example renders a headless frame
by default; add `--interactive` to run it, then press q to quit.

Package metadata is provided for future distribution; this new binding has not
been published to its language package registry yet.

## Kit

Widgets for forms and reading (slider, choices, text area, Markdown, scroll
area, pixels), and the pure functions that go with them: what a key does to a
control, fuzzy filtering, and Markdown as lines. Fields and functions are in the
[protocol](../bindings/PROTOCOL.md).

```php
$ui->slider(40, ['label'=>'Volume']);
$ui->markdown('Some **bold** text', ['size'=>3]);
\Hqtui\Kit::fuzzyFilter(['docs', 'src/main.ts'], 'main'); // ['src/main.ts']
```
