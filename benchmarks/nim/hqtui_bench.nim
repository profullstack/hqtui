## hqtui Nim binding (ports/nim, the shared C/C++ engine compiled into the
## program) side of benchmarks/README.md.
##   ./build/hqtui_bench [iterations]   JSON lines
##   ./build/hqtui_bench --show         print the scene as plain text
import std/[json, monotimes, os, strutils, times]
import hqtui

const
  width = 200
  height = 50

type SceneRow = array[4, string]

proc baseRows(): seq[SceneRow] =
  for i in 0 ..< 60:
    result.add [$(1000 + i), "process-" & $i, formatFloat(float(i mod 100) / 2, ffDecimal, 1),
                formatFloat(float(i mod 40) / 3, ffDecimal, 1)]

proc build(rows: seq[SceneRow]): UI =
  var data = newJArray()
  for r in rows: data.add %*[r[0], r[1], r[2], r[3]]
  result = newUI()
  result.panel("Processes", proc(p: UI) = p.table(%*["PID", "Name", "CPU%", "MEM%"], data))

proc emit(workload: string, n: int, ns, bytes: float, note = "", na = false) =
  var row = %*{"language": "nim", "library": "hqtui", "library_version": hqtui.version,
               "runtime": "nim " & NimVersion, "workload": workload, "width": width, "height": height,
               "iterations": n}
  row["ns_per_frame"] = if na: newJNull() else: %ns
  row["bytes_per_frame"] = if na: newJNull() else: %bytes
  row["note"] = %note
  echo $row

proc main() =
  let args = commandLineParams()
  if "--show" in args:
    var scene = newScene(width, height)
    scene.set(build(baseRows()))
    stdout.write scene.render("text")
    return
  let iterations = if args.len > 0: parseInt(args[0]) else: 2000
  if iterations < 100: quit("iterations must be an integer >= 100")
  let sceneIterations = max(100, iterations div 4)

  for workload in ["unchanged", "sparse", "full"]:
    emit("core." & workload, iterations, 0, 0,
         "n/a: the Nim binding exposes scenes (widget trees) only, no cell buffer; " &
         "the same C engine's cell/diff path is measured in the C suite", na = true)

  const tableNote = "binding table protocol takes column titles only (no width/align), " &
                    "so columns are sized to content and left-aligned"
  for workload in ["full", "update"]:
    var scene = newScene(width, height)
    var rows = baseRows()
    var bytes = 0
    var start: MonoTime
    for tick in -100 ..< sceneIterations:
      if tick == 0: start = getMonoTime()
      if workload == "update":
        let t = tick + 100
        rows[t mod 60][2] = formatFloat(float((t * 7) mod 1000) / 10, ffDecimal, 1)
      scene.set(build(rows))
      let output = scene.render(if workload == "full": "ansi" else: "diff")
      if tick >= 0: bytes += output.len
    let ns = float(inNanoseconds(getMonoTime() - start))
    emit("scene." & workload, sceneIterations, ns / float(sceneIterations), float(bytes) / float(sceneIterations),
         "tree built in Nim, sent as JSON (Scene.set) and rendered by the C/C++ engine every tick; " & tableNote)
    scene.close()

main()
