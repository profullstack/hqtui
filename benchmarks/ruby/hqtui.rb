# frozen_string_literal: true
# hqtui Ruby binding (Fiddle -> shared C++ engine) side of benchmarks/README.md.
#   ruby hqtui.rb [iterations]   JSON lines
#   ruby hqtui.rb --show         print the scene as plain text
ENV['HQTUI_NATIVE_LIB'] ||= File.expand_path('../bindings-build/libhqtui_bindings.so', __dir__)
require 'json'
require_relative '../../ports/ruby/lib/hqtui'

WIDTH = 200
HEIGHT = 50
COLUMNS = %w[PID Name CPU% MEM%].freeze
BINDING_NOTE = 'binding table columns take no width/alignment, so they size to content and are left-aligned (spec: 8/7/7 right-aligned); ' \
               'hqb_set paints once to validate and hqb_render paints again'

def base_rows
  Array.new(60) { |i| [(1000 + i).to_s, "process-#{i}", format('%.1f', (i % 100) / 2.0), format('%.1f', (i % 40) / 3.0)] }
end

def build(rows)
  ui = Hqtui::UI.new
  ui.panel('Processes') { |p| p.table(COLUMNS, rows) }
  ui
end

if ARGV.include?('--show')
  scene = Hqtui::Scene.new(width: WIDTH, height: HEIGHT)
  scene.set(build(base_rows))
  print scene.render('text')
  scene.close
  exit 0
end

iterations = Integer(ARGV[0] || 2000)
raise 'iterations must be an integer >= 100' if iterations < 100

scene_iterations = [100, iterations / 4].max
runtime = "ruby #{RUBY_VERSION}"
now = -> { Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond) }
emit = lambda do |workload, n, ns, bytes, note = ''|
  puts JSON.generate({ language: 'ruby', library: 'hqtui', library_version: Hqtui::VERSION, runtime: runtime,
                       workload: workload, width: WIDTH, height: HEIGHT, iterations: n,
                       ns_per_frame: ns, bytes_per_frame: bytes, note: note })
end

%w[unchanged sparse full].each do |w|
  emit.call("core.#{w}", iterations, nil, nil, 'binding exposes scenes only (no cell-level buffer or encoder in the ABI)')
end

# scene.full: build the tree, send it, render a full ANSI frame each tick.
begin
  scene = Hqtui::Scene.new(width: WIDTH, height: HEIGHT)
  rows = base_rows
  bytes = 0
  start = 0
  (-100...scene_iterations).each do |tick|
    start = now.call if tick.zero?
    out = scene.set(build(rows)).render('ansi')
    bytes += out.bytesize if tick >= 0
  end
  elapsed = now.call - start
  emit.call('scene.full', scene_iterations, elapsed.to_f / scene_iterations, bytes.to_f / scene_iterations, BINDING_NOTE)
  scene.close
end

# scene.update: change one CPU cell, rebuild, render the diff against the last frame.
begin
  scene = Hqtui::Scene.new(width: WIDTH, height: HEIGHT)
  rows = base_rows
  bytes = 0
  start = 0
  (-100...scene_iterations).each do |tick|
    start = now.call if tick.zero?
    t = tick + 100
    rows[t % 60][2] = format('%.1f', ((t * 7) % 1000) / 10.0)
    out = scene.set(build(rows)).render('diff') # first render is a full frame
    bytes += out.bytesize if tick >= 0
  end
  elapsed = now.call - start
  emit.call('scene.update', scene_iterations, elapsed.to_f / scene_iterations, bytes.to_f / scene_iterations, BINDING_NOTE)
  scene.close
end
