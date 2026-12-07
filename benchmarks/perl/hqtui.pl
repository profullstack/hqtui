#!/usr/bin/env perl
# hqtui Perl binding (FFI::Platypus -> shared C++ engine) side of benchmarks/README.md.
#   perl hqtui.pl [iterations]   JSON lines
#   perl hqtui.pl --show         print the scene as plain text
use strict;
use warnings;
use FindBin;
use lib "$FindBin::Bin/local/lib/perl5", "$FindBin::Bin/../../ports/perl/lib";
use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC);
use JSON::PP ();
BEGIN { $ENV{HQTUI_NATIVE_LIB} //= "$FindBin::Bin/../bindings-build/libhqtui_bindings.so"; }
use Hqtui;

use constant { WIDTH => 200, HEIGHT => 50 };
my @columns = ('PID', 'Name', 'CPU%', 'MEM%');
my $binding_note = 'binding table columns take no width/alignment, so they size to content and are left-aligned '
  . '(spec: 8/7/7 right-aligned); hqb_set paints once to validate and hqb_render paints again; '
  . 'the binding serializes with pure-Perl JSON::PP';

sub base_rows {
  [map { ["" . (1000 + $_), "process-$_", sprintf('%.1f', ($_ % 100) / 2), sprintf('%.1f', ($_ % 40) / 3)] } 0 .. 59];
}
sub build {
  my ($rows) = @_;
  my $ui = Hqtui::UI->new;
  $ui->panel('Processes', sub { $_[0]->table(\@columns, $rows) });
  $ui;
}

if (grep { $_ eq '--show' } @ARGV) {
  my $scene = Hqtui::Scene->new(width => WIDTH, height => HEIGHT);
  binmode STDOUT;
  print $scene->set(build(base_rows()))->render('text');
  $scene->close;
  exit 0;
}

my $iterations = $ARGV[0] // 2000;
die "iterations must be an integer >= 100\n" unless $iterations =~ /^\d+$/ && $iterations >= 100;
my $scene_iterations = $iterations / 4 > 100 ? int($iterations / 4) : 100;
my $runtime = sprintf 'perl %vd', $^V;
my $json = JSON::PP->new->canonical;
sub now { clock_gettime(CLOCK_MONOTONIC) * 1e9 }
sub emit {
  my ($workload, $n, $ns, $bytes, $note) = @_;
  print $json->encode({ language => 'perl', library => 'hqtui', library_version => "$Hqtui::VERSION", runtime => $runtime,
    workload => $workload, width => WIDTH, height => HEIGHT, iterations => $n + 0,
    ns_per_frame => defined $ns ? $ns + 0 : undef, bytes_per_frame => defined $bytes ? $bytes + 0 : undef,
    note => $note // '' }), "\n";
}

emit("core.$_", $iterations, undef, undef, 'binding exposes scenes only (no cell-level buffer or encoder in the ABI)')
  for qw(unchanged sparse full);

{ # scene.full: build the tree, send it, render a full ANSI frame each tick.
  my $scene = Hqtui::Scene->new(width => WIDTH, height => HEIGHT);
  my $rows = base_rows();
  my ($bytes, $start) = (0, 0);
  for my $tick (-100 .. $scene_iterations - 1) {
    $start = now() if $tick == 0;
    my $out = $scene->set(build($rows))->render('ansi');
    $bytes += length $out if $tick >= 0;
  }
  my $elapsed = now() - $start;
  emit('scene.full', $scene_iterations, $elapsed / $scene_iterations, $bytes / $scene_iterations, $binding_note);
  $scene->close;
}
{ # scene.update: change one CPU value, rebuild, render the diff against the last frame.
  my $scene = Hqtui::Scene->new(width => WIDTH, height => HEIGHT);
  my $rows = base_rows();
  my ($bytes, $start) = (0, 0);
  for my $tick (-100 .. $scene_iterations - 1) {
    $start = now() if $tick == 0;
    my $t = $tick + 100;
    $rows->[$t % 60][2] = sprintf('%.1f', (($t * 7) % 1000) / 10);
    my $out = $scene->set(build($rows))->render('diff'); # first render is a full frame
    $bytes += length $out if $tick >= 0;
  }
  my $elapsed = now() - $start;
  emit('scene.update', $scene_iterations, $elapsed / $scene_iterations, $bytes / $scene_iterations, $binding_note);
  $scene->close;
}
