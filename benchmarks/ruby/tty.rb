# frozen_string_literal: true
# TTY toolkit (tty-table inside a tty-box frame, colors via pastel) side of
# benchmarks/README.md.
#   ruby tty.rb [iterations]   JSON lines
#   ruby tty.rb --show         print the scene as plain text
ENV['BUNDLE_GEMFILE'] ||= File.expand_path('Gemfile', __dir__)
require 'bundler/setup'
require 'json'
require 'tty-table'
require 'tty-box'
require 'pastel'

WIDTH = 200
HEIGHT = 50
INNER = WIDTH - 2
# basic renderer: one space between columns, so Name gets the rest.
COLUMN_WIDTHS = [8, INNER - 8 - 7 - 7 - 3, 7, 7].freeze
NOTE_COLOR = 'Pastel 0.8 has only the 16 named ANSI colors (no truecolor): bright_blue on black stands in for rgb(88,166,255) on rgb(5,7,10)'
NOTE_FULL = "TTY renders a whole string each frame, no cell buffer; #{NOTE_COLOR}"
NOTE_UPDATE = "no differ: emits the whole frame every tick; #{NOTE_COLOR}"

def base_rows
  Array.new(60) { |i| [(1000 + i).to_s, "process-#{i}", format('%.1f', (i % 100) / 2.0), format('%.1f', (i % 40) / 3.0)] }
end

def render(rows)
  table = TTY::Table.new(header: %w[PID Name CPU% MEM%], rows: rows)
  body = table.render(:basic, width: INNER, column_widths: COLUMN_WIDTHS,
                              alignments: %i[right left right right], resize: false)
  # tty-box draws height - 2 content lines and drops the rest (clipping).
  TTY::Box.frame(width: WIDTH, height: HEIGHT, title: { top_left: ' Processes ' }, border: :light,
                 style: { fg: :bright_blue, bg: :black, border: { fg: :bright_blue, bg: :black } },
                 enable_color: true) { body }
end

if ARGV.include?('--show')
  print Pastel.new.strip(render(base_rows))
  exit 0
end

iterations = Integer(ARGV[0] || 2000)
raise 'iterations must be an integer >= 100' if iterations < 100

scene_iterations = [100, iterations / 4].max
runtime = "ruby #{RUBY_VERSION}"
version = "tty-table #{TTY::Table::VERSION}, tty-box #{TTY::Box::VERSION}, pastel #{Pastel::VERSION}"
now = -> { Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond) }
emit = lambda do |workload, n, ns, bytes, note = ''|
  puts JSON.generate({ language: 'ruby', library: 'tty', library_version: version, runtime: runtime,
                       workload: workload, width: WIDTH, height: HEIGHT, iterations: n,
                       ns_per_frame: ns, bytes_per_frame: bytes, note: note })
end

%w[unchanged sparse full].each do |w|
  emit.call("core.#{w}", iterations, nil, nil, 'n/a: the TTY toolkit has no cell-addressable buffer')
end

begin
  rows = base_rows
  bytes = 0
  start = 0
  (-100...scene_iterations).each do |tick|
    start = now.call if tick.zero?
    out = render(rows)
    bytes += out.bytesize if tick >= 0
  end
  elapsed = now.call - start
  emit.call('scene.full', scene_iterations, elapsed.to_f / scene_iterations, bytes.to_f / scene_iterations, NOTE_FULL)
end

begin
  rows = base_rows
  bytes = 0
  start = 0
  (-100...scene_iterations).each do |tick|
    start = now.call if tick.zero?
    t = tick + 100
    rows[t % 60][2] = format('%.1f', ((t * 7) % 1000) / 10.0)
    out = render(rows)
    bytes += out.bytesize if tick >= 0
  end
  elapsed = now.call - start
  emit.call('scene.update', scene_iterations, elapsed.to_f / scene_iterations, bytes.to_f / scene_iterations, NOTE_UPDATE)
end
