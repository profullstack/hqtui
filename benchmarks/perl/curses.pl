#!/usr/bin/env perl
# Curses (CPAN, ncurses) side of benchmarks/README.md.
#   perl curses.pl [iterations]   JSON lines
#   perl curses.pl --show         print the scene as plain text
#
# Output path: newterm() on the write end of a pipe (1 MiB pipe buffer, so a
# frame never blocks); after every refresh the read end is drained into a Perl
# string and its length counted. That drain is ncurses' "in-memory output".
# Truecolor: TERM=xterm-direct, and the one colour pair is made with ncurses'
# own init_extended_pair through FFI::Platypus, because Curses 1.46 wraps only
# init_pair (short colour numbers, too small for 24-bit direct colours).
use strict;
use utf8;
use warnings;
use FindBin;
use lib "$FindBin::Bin/local/lib/perl5";
use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC);
use Fcntl qw(F_GETFL F_SETFL O_NONBLOCK);
use JSON::PP ();
use FFI::Platypus 2.00;
use Curses;

use constant { WIDTH => 200, HEIGHT => 50, CELLS => 200 * 50, F_SETPIPE_SZ => 1031 };
use constant NAME_WIDTH => WIDTH - 2 - 8 - 7 - 7 - 3;

$ENV{TERM} = 'xterm-direct';
$ENV{LINES} = HEIGHT;
$ENV{COLUMNS} = WIDTH;

pipe(my $reader, my $writer) or die "pipe: $!";
fcntl($writer, F_SETPIPE_SZ, 1 << 20) or die "F_SETPIPE_SZ: $!";
my $flags = fcntl($reader, F_GETFL, 0);
fcntl($reader, F_SETFL, $flags | O_NONBLOCK) or die "O_NONBLOCK: $!";
open my $input, '<', '/dev/null' or die;
my $screen = newterm('xterm-direct', $writer, $input) or die "newterm failed";
set_term($screen);
noecho();
curs_set(0);
start_color();
my $ffi = FFI::Platypus->new(api => 2, lib => 'libncursesw.so.6');
my $init_extended_pair = $ffi->function(init_extended_pair => ['int', 'int', 'int'] => 'int');
$init_extended_pair->call(1, 0x58A6FF, 0x05070A) == 0 or die "init_extended_pair failed (COLORS=" . COLORS() . ")";
my $pair = COLOR_PAIR(1);

my $sink = '';
sub drain { # move whatever ncurses wrote into memory; return the byte count
  my $n = 0;
  while (1) {
    my $got = sysread($reader, $sink, 1 << 20);
    last unless $got;
    $n += $got;
  }
  return $n;
}
drain();

sub base_rows {
  [map { ["" . (1000 + $_), "process-$_", sprintf('%.1f', ($_ % 100) / 2), sprintf('%.1f', ($_ % 40) / 3)] } 0 .. 59];
}

my $body = derwin(stdscr, HEIGHT - 2, WIDTH - 2, 1, 1);
bkgdset($pair | ord(' '));
bkgdset($body, $pair | ord(' '));
sub draw_scene {
  my ($rows) = @_;
  erase();
  attrset($pair);
  box(0, 0);
  addstring(0, 1, 'Processes');
  attrset($body, $pair);
  addstring($body, 0, 0, sprintf('%8s %-*s %7s %7s', 'PID', NAME_WIDTH, 'Name', 'CPU%', 'MEM%'));
  my $y = 1;
  # rows past the bottom of the body window are refused by ncurses (clipped)
  addstring($body, $y++, 0, sprintf('%8s %-*s %7s %7s', $_->[0], NAME_WIDTH, $_->[1], $_->[2], $_->[3])) for @$rows;
  noutrefresh(stdscr);
  noutrefresh($body);
}

if (grep { $_ eq '--show' } @ARGV) {
  draw_scene(base_rows());
  my %acs = (q => '─', x => '│', l => '┌', k => '┐', m => '└', j => '┘');
  my $text = '';
  for my $y (0 .. HEIGHT - 1) {
    for my $x (0 .. WIDTH - 1) {
      my $ch = inch($y, $x);
      my $c = chr($ch & A_CHARTEXT);
      $text .= ($ch & A_ALTCHARSET) ? ($acs{$c} // $c) : $c;
    }
    $text .= "\n";
  }
  endwin();
  binmode STDOUT, ':encoding(UTF-8)';
  print $text;
  exit 0;
}

my $iterations = $ARGV[0] // 2000;
die "iterations must be an integer >= 100\n" unless $iterations =~ /^\d+$/ && $iterations >= 100;
my $scene_iterations = $iterations / 4 > 100 ? int($iterations / 4) : 100;
my $runtime = sprintf 'perl %vd', $^V;
my $version = "Curses $Curses::VERSION, " . $ffi->function(curses_version => [] => "string")->call;
my $json = JSON::PP->new->canonical;
sub now { clock_gettime(CLOCK_MONOTONIC) * 1e9 }
my @out;
sub emit {
  my ($workload, $n, $ns, $bytes, $note) = @_;
  push @out, $json->encode({ language => 'perl', library => 'curses', library_version => $version, runtime => $runtime,
    workload => $workload, width => WIDTH, height => HEIGHT, iterations => $n + 0,
    ns_per_frame => defined $ns ? $ns + 0 : undef, bytes_per_frame => defined $bytes ? $bytes + 0 : undef,
    note => $note // '' });
}
my $color_note = 'truecolor via TERM=xterm-direct and ncurses init_extended_pair (FFI; Curses 1.46 lacks it)';

# Core: stdscr is "next", curscr is "prev"; refresh() diffs, encodes and copies.
for my $case (['unchanged', 0], ['sparse', 100], ['full', CELLS]) {
  my ($name, $count) = @$case;
  my $sparse = $name eq 'sparse';
  erase();
  attrset($pair);
  my ($bytes, $start) = (0, 0);
  for my $tick (-100 .. $iterations - 1) {
    $start = now() if $tick == 0;
    for my $i (0 .. $count - 1) {
      my $pos = $sparse ? $i * 97 % CELLS : $i;
      addch(int($pos / WIDTH), $pos % WIDTH, chr(65 + ($tick + 100 + $i) % 26));
    }
    clearok(curscr, 1) if $tick == -100; # forced full repaint
    refresh();
    my $n = drain();
    $bytes += $n if $tick >= 0;
  }
  my $elapsed = now() - $start;
  emit("core.$name", $iterations, $elapsed / $iterations, $bytes / $iterations, $color_note);
}

{ # scene.full: rebuild and repaint the whole screen (clearok) every tick.
  my $rows = base_rows();
  my ($bytes, $start) = (0, 0);
  for my $tick (-100 .. $scene_iterations - 1) {
    $start = now() if $tick == 0;
    draw_scene($rows);
    clearok(curscr, 1);
    doupdate();
    my $n = drain();
    $bytes += $n if $tick >= 0;
  }
  my $elapsed = now() - $start;
  emit('scene.full', $scene_iterations, $elapsed / $scene_iterations, $bytes / $scene_iterations,
    "box + derwin + formatted rows (no table widget in curses); clearok repaint: ncurses clears with the background "
    . "colour (bce) and then skips blank cells; $color_note");
}
{ # scene.update: change one CPU value, rebuild, let ncurses diff against the last frame.
  my $rows = base_rows();
  my ($bytes, $start) = (0, 0);
  for my $tick (-100 .. $scene_iterations - 1) {
    $start = now() if $tick == 0;
    my $t = $tick + 100;
    $rows->[$t % 60][2] = sprintf('%.1f', (($t * 7) % 1000) / 10);
    draw_scene($rows);
    doupdate();
    my $n = drain();
    $bytes += $n if $tick >= 0;
  }
  my $elapsed = now() - $start;
  emit('scene.update', $scene_iterations, $elapsed / $scene_iterations, $bytes / $scene_iterations,
    "box + derwin + formatted rows (no table widget in curses); $color_note");
}
endwin();
drain();
print "$_\n" for @out;
