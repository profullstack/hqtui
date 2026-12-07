<?php
/**
 * hqtui PHP binding (Zend adapter -> shared C++ engine) side of benchmarks/README.md.
 *   php -d extension=../bindings-build/hqtui_php.so hqtui.php [iterations]   JSON lines
 *   php -d extension=../bindings-build/hqtui_php.so hqtui.php --show         plain text
 */
declare(strict_types=1);

require __DIR__ . '/../../ports/php/src/Hqtui.php';

use Hqtui\Scene;
use Hqtui\UI;

const WIDTH = 200;
const HEIGHT = 50;
const COLUMNS = ['PID', 'Name', 'CPU%', 'MEM%'];
const BINDING_NOTE = 'binding table columns take no width/alignment, so they size to content and are left-aligned '
    . '(spec: 8/7/7 right-aligned); hqb_set paints once to validate and hqb_render paints again';

if (!extension_loaded('hqtui_native')) {
    fwrite(STDERR, "load the adapter: php -d extension=../bindings-build/hqtui_php.so hqtui.php\n");
    exit(1);
}

/** @return list<array{string,string,string,string}> */
function baseRows(): array
{
    $rows = [];
    for ($i = 0; $i < 60; $i++) {
        $rows[] = [(string) (1000 + $i), "process-$i", sprintf('%.1f', ($i % 100) / 2), sprintf('%.1f', ($i % 40) / 3)];
    }
    return $rows;
}

function build(array $rows): UI
{
    return (new UI())->panel('Processes', static fn (UI $p) => $p->table(COLUMNS, $rows));
}

if (in_array('--show', $argv, true)) {
    $scene = new Scene(WIDTH, HEIGHT);
    echo $scene->set(build(baseRows()))->render('text');
    $scene->close();
    exit(0);
}

$iterations = (int) ($argv[1] ?? 2000);
if ($iterations < 100) throw new RuntimeException('iterations must be an integer >= 100');
$sceneIterations = max(100, intdiv($iterations, 4));
// The PHP package has no version constant; the engine is ports/cpp.
preg_match('/project\(hqtui_cpp VERSION ([0-9.]+)/', file_get_contents(__DIR__ . '/../../ports/cpp/CMakeLists.txt'), $m);
$version = $m[1] ?? 'unknown';
$runtime = 'php ' . PHP_VERSION;

function emit(string $workload, int $n, ?float $ns, ?float $bytes, string $note = ''): void
{
    global $version, $runtime;
    echo json_encode([
        'language' => 'php', 'library' => 'hqtui', 'library_version' => $version, 'runtime' => $runtime,
        'workload' => $workload, 'width' => WIDTH, 'height' => HEIGHT, 'iterations' => $n,
        'ns_per_frame' => $ns, 'bytes_per_frame' => $bytes, 'note' => $note,
    ], JSON_THROW_ON_ERROR | JSON_PRESERVE_ZERO_FRACTION | JSON_UNESCAPED_SLASHES), "\n";
}

foreach (['unchanged', 'sparse', 'full'] as $w) {
    emit("core.$w", $iterations, null, null, 'binding exposes scenes only (no cell-level buffer or encoder in the ABI)');
}

// scene.full: build the tree, send it, render a full ANSI frame each tick.
{
    $scene = new Scene(WIDTH, HEIGHT);
    $rows = baseRows();
    $bytes = 0;
    $start = 0;
    for ($tick = -100; $tick < $sceneIterations; $tick++) {
        if ($tick === 0) $start = hrtime(true);
        $out = $scene->set(build($rows))->render('ansi');
        if ($tick >= 0) $bytes += strlen($out);
    }
    $elapsed = hrtime(true) - $start;
    emit('scene.full', $sceneIterations, $elapsed / $sceneIterations, $bytes / $sceneIterations, BINDING_NOTE);
    $scene->close();
}

// scene.update: change one CPU value, rebuild, render the diff against the last frame.
{
    $scene = new Scene(WIDTH, HEIGHT);
    $rows = baseRows();
    $bytes = 0;
    $start = 0;
    for ($tick = -100; $tick < $sceneIterations; $tick++) {
        if ($tick === 0) $start = hrtime(true);
        $t = $tick + 100;
        $rows[$t % 60][2] = sprintf('%.1f', (($t * 7) % 1000) / 10);
        $out = $scene->set(build($rows))->render('diff'); // first render is a full frame
        if ($tick >= 0) $bytes += strlen($out);
    }
    $elapsed = hrtime(true) - $start;
    emit('scene.update', $sceneIterations, $elapsed / $sceneIterations, $bytes / $sceneIterations, BINDING_NOTE);
    $scene->close();
}
