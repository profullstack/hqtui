<?php
/**
 * php-tui (ratatui port) side of benchmarks/README.md.
 *   php phptui.php [iterations]   JSON lines
 *   php phptui.php --show         print the scene as plain text
 *
 * Output path: PhpTermBackend -> php-term AnsiPainter -> an in-memory Writer
 * (MemoryWriter below), so the bytes counted are the real escape bytes php-tui
 * would send to a terminal.
 */
declare(strict_types=1);

// php-term 0.3.4 triggers PHP 8.4+ "implicitly nullable parameter" deprecations
// at load time; they are noise on stdout, not errors.
error_reporting(E_ALL & ~E_DEPRECATED);
require __DIR__ . '/vendor/autoload.php';

use Composer\InstalledVersions;
use PhpTui\Term\EventProvider\ArrayEventProvider;
use PhpTui\Term\InformationProvider\ClosureInformationProvider;
use PhpTui\Term\Painter\AnsiPainter;
use PhpTui\Term\RawMode\TestRawMode;
use PhpTui\Term\Terminal;
use PhpTui\Term\Writer;
use PhpTui\Tui\Bridge\PhpTerm\PhpTermBackend;
use PhpTui\Tui\Color\RgbColor;
use PhpTui\Tui\Display\Area;
use PhpTui\Tui\Display\Buffer;
use PhpTui\Tui\DisplayBuilder;
use PhpTui\Tui\Extension\Core\Widget\BlockWidget;
use PhpTui\Tui\Extension\Core\Widget\Table\TableCell;
use PhpTui\Tui\Extension\Core\Widget\Table\TableRow;
use PhpTui\Tui\Extension\Core\Widget\TableWidget;
use PhpTui\Tui\Layout\Constraint;
use PhpTui\Tui\Position\Position;
use PhpTui\Tui\Style\Style;
use PhpTui\Tui\Text\Title;
use PhpTui\Tui\Widget\Borders;
use PhpTui\Tui\Widget\BorderType;

final class MemoryWriter implements Writer
{
    public string $buffer = '';
    public function write(string $bytes): void { $this->buffer .= $bytes; }
    public function take(): int { $n = strlen($this->buffer); $this->buffer = ''; return $n; }
}

const WIDTH = 200;
const HEIGHT = 50;
const CELLS = WIDTH * HEIGHT;
const ALIGN_NOTE = 'right-aligned columns are str_pad-ed: php-tui 0.2.1 HorizontalAlignment::Right pushes text out of its cell';

function backend(MemoryWriter $writer): PhpTermBackend
{
    $terminal = Terminal::new(
        AnsiPainter::new($writer),
        ClosureInformationProvider::new(static fn () => null),
        ArrayEventProvider::fromEvents(),
        new TestRawMode(),
    );
    return PhpTermBackend::new($terminal);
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

// php-tui 0.2.1 TableRenderer computes the Right offset as max(width, lineWidth),
// which pushes right-aligned text out of its cell, so pad to the column width.
function right(string $s, int $width): TableCell
{
    return TableCell::fromString(str_pad($s, $width, ' ', STR_PAD_LEFT));
}

function scene(array $rows, Style $style): BlockWidget
{
    $tableRows = [];
    foreach ($rows as [$pid, $name, $cpu, $mem]) {
        $tableRows[] = TableRow::fromCells(right($pid, 8), TableCell::fromString($name), right($cpu, 7), right($mem, 7));
    }
    $table = TableWidget::default()
        ->header(TableRow::fromCells(right('PID', 8), TableCell::fromString('Name'), right('CPU%', 7), right('MEM%', 7)))
        ->widths(Constraint::length(8), Constraint::min(0), Constraint::length(7), Constraint::length(7))
        ->rows(...$tableRows);
    // BlockRenderer draws the inner widget into a fresh buffer, so the block's
    // style does not reach the table: style the table too. php-tui defaults to
    // no gap between columns (ratatui: 1).
    $table->style = $style;
    $table->columnSpacing = 1;
    return BlockWidget::default()
        ->borders(Borders::ALL)
        ->borderType(BorderType::Rounded)
        ->titles(Title::fromString('Processes'))
        ->style($style)
        ->widget($table);
}

$style = Style::default()->fg(RgbColor::fromRgb(88, 166, 255))->bg(RgbColor::fromRgb(5, 7, 10));

if (in_array('--show', $argv, true)) {
    $display = DisplayBuilder::default(backend(new MemoryWriter()))->fixed(0, 0, WIDTH, HEIGHT)->build();
    $display->draw(scene(baseRows(), $style));
    // the drawn frame is now the back buffer (index 1 - current)
    $buffers = (fn () => $this->buffers)->call($display);
    $current = (fn () => $this->current)->call($display);
    echo $buffers[1 - $current]->toString(), "\n";
    exit(0);
}

$iterations = (int) ($argv[1] ?? 2000);
if ($iterations < 100) throw new RuntimeException('iterations must be an integer >= 100');
$sceneIterations = max(100, intdiv($iterations, 4));
$version = InstalledVersions::getPrettyVersion('php-tui/php-tui');
$runtime = 'php ' . PHP_VERSION;

function emit(string $workload, int $n, ?float $ns, ?float $bytes, string $note = ''): void
{
    global $version, $runtime;
    echo json_encode([
        'language' => 'php', 'library' => 'php-tui', 'library_version' => $version, 'runtime' => $runtime,
        'workload' => $workload, 'width' => WIDTH, 'height' => HEIGHT, 'iterations' => $n,
        'ns_per_frame' => $ns, 'bytes_per_frame' => $bytes, 'note' => $note,
    ], JSON_THROW_ON_ERROR | JSON_PRESERVE_ZERO_FRACTION | JSON_UNESCAPED_SLASHES), "\n";
}

// Core: Buffer cell writes + Buffer::diff + PhpTermBackend::draw into memory.
$area = Area::fromDimensions(WIDTH, HEIGHT);
foreach (['unchanged' => 0, 'sparse' => 100, 'full' => CELLS] as $name => $count) {
    $writer = new MemoryWriter();
    $backend = backend($writer);
    $prev = Buffer::empty($area);
    $next = Buffer::empty($area);
    $sparse = $name === 'sparse';
    $bytes = 0;
    $start = 0;
    for ($tick = -100; $tick < $iterations; $tick++) {
        if ($tick === 0) $start = hrtime(true);
        for ($i = 0; $i < $count; $i++) {
            $pos = $sparse ? $i * 97 % CELLS : $i;
            $next->get(Position::at($pos % WIDTH, intdiv($pos, WIDTH)))
                ->setChar(chr(65 + ($tick + 100 + $i) % 26))->setStyle($style);
        }
        $updates = $tick === -100 ? $next->toUpdates() : $prev->diff($next);
        $backend->draw($updates);
        $backend->flush();
        // copy next -> prev. php-tui's Buffer has no copy API (putBuffer shares
        // the Cell objects), so sync prev from the diff's updates: same result.
        foreach ($updates as $update) {
            $c = $update->cell;
            $p = $prev->get($update->position);
            $p->char = $c->char; $p->fg = $c->fg; $p->bg = $c->bg; $p->underline = $c->underline; $p->modifiers = $c->modifiers;
        }
        $n = $writer->take();
        if ($tick >= 0) $bytes += $n;
    }
    $elapsed = hrtime(true) - $start;
    emit("core.$name", $iterations, $elapsed / $iterations, $bytes / $iterations,
        'prev is synced from the diff updates (Buffer has no copy API)');
}

// scene.full: build the widget tree, render into a fresh back buffer, encode every cell.
{
    $writer = new MemoryWriter();
    $display = DisplayBuilder::default(backend($writer))->fixed(0, 0, WIDTH, HEIGHT)->build();
    $rows = baseRows();
    $bytes = 0;
    $start = 0;
    for ($tick = -100; $tick < $sceneIterations; $tick++) {
        if ($tick === 0) $start = hrtime(true);
        $display->clear(); // resets the back buffer so the next draw repaints everything
        $display->draw(scene($rows, $style));
        $n = $writer->take();
        if ($tick >= 0) $bytes += $n;
    }
    $elapsed = hrtime(true) - $start;
    emit('scene.full', $sceneIterations, $elapsed / $sceneIterations, $bytes / $sceneIterations,
        'Display::clear() then draw: diff against an empty back buffer (every cell is styled, so all are emitted); ' . ALIGN_NOTE);
}

// scene.update: change one CPU value, rebuild, Display::draw diffs against the last frame.
{
    $writer = new MemoryWriter();
    $display = DisplayBuilder::default(backend($writer))->fixed(0, 0, WIDTH, HEIGHT)->build();
    $rows = baseRows();
    $bytes = 0;
    $start = 0;
    for ($tick = -100; $tick < $sceneIterations; $tick++) {
        if ($tick === 0) $start = hrtime(true);
        $t = $tick + 100;
        $rows[$t % 60][2] = sprintf('%.1f', (($t * 7) % 1000) / 10);
        $display->draw(scene($rows, $style));
        $n = $writer->take();
        if ($tick >= 0) $bytes += $n;
    }
    $elapsed = hrtime(true) - $start;
    emit('scene.update', $sceneIterations, $elapsed / $sceneIterations, $bytes / $sceneIterations, ALIGN_NOTE);
}
