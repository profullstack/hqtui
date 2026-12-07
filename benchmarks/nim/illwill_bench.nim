## illwill side of benchmarks/README.md.
##   ./build/illwill_bench [iterations]   JSON lines
##   ./build/illwill_bench --show         print the scene as plain text
##
## illwill's only encoder is `display()`, which writes to the C `stdout` FILE.
## To keep output in memory (as every other suite does) the C `stdout` is
## swapped for an open_memstream() stream while timing, and the bytes written
## per frame are read back with ftell. JSON goes to the real stdout.
import std/[json, monotimes, os, strutils, times, unicode]
import illwill

const
  width = 200
  height = 50
  cells = width * height
  illwillVersion {.strdefine.} = "unknown"

proc open_memstream(buf: ptr cstring, size: ptr csize_t): File {.importc, header: "<stdio.h>".}

var
  memBuf: cstring
  memSize: csize_t
let realStdout = stdout
let memStdout = open_memstream(addr memBuf, addr memSize)

proc takeBytes(): int =
  ## Bytes written to the memory stream since the last call.
  flushFile(stdout)
  result = int(getFilePos(stdout))
  setFilePos(stdout, 0)

type SceneRow = array[4, string]

proc baseRows(): seq[SceneRow] =
  for i in 0 ..< 60:
    result.add [$(1000 + i), "process-" & $i, formatFloat(float(i mod 100) / 2, ffDecimal, 1),
                formatFloat(float(i mod 40) / 3, ffDecimal, 1)]

const nameWidth = width - 2 - 2 - 8 - 7 - 7 - 3  # borders, one cell of padding each side, gaps

proc line(r: SceneRow): string =
  align(r[0], 8) & " " & alignLeft(r[1], nameWidth) & " " & align(r[2], 7) & " " & align(r[3], 7)

proc build(rows: seq[SceneRow]): TerminalBuffer =
  ## Build the scene from scratch: bordered box with a title, a header and the
  ## rows that fit (the rest are clipped).
  var tb = newTerminalBuffer(width, height)
  tb.setForegroundColor(fgWhite)
  tb.setBackgroundColor(bgBlack)
  tb.fill(0, 0, width - 1, height - 1)
  tb.setForegroundColor(fgBlue)
  tb.drawRect(0, 0, width - 1, height - 1)
  tb.setForegroundColor(fgCyan, bright = true)
  tb.write(2, 0, " Processes ")
  tb.setForegroundColor(fgWhite, bright = true)
  tb.write(2, 1, line(["PID", "Name", "CPU%", "MEM%"]))
  tb.setForegroundColor(fgWhite)
  for i in 0 ..< min(rows.len, height - 3):
    tb.write(2, 2 + i, line(rows[i]))
  tb

proc emit(workload: string, n: int, ns, bytes: float, note: string) =
  realStdout.writeLine $(%*{"language": "nim", "library": "illwill", "library_version": illwillVersion,
                            "runtime": "nim " & NimVersion, "workload": workload, "width": width,
                            "height": height, "iterations": n, "ns_per_frame": ns, "bytes_per_frame": bytes,
                            "note": note})
  realStdout.flushFile()

proc main() =
  let args = commandLineParams()
  if "--show" in args:
    let tb = build(baseRows())
    for y in 0 ..< height:
      var s = ""
      for x in 0 ..< width: s.add $tb[x, y].ch
      echo s
    return
  let iterations = if args.len > 0: parseInt(args[0]) else: 2000
  if iterations < 100: quit("iterations must be an integer >= 100")
  let sceneIterations = max(100, iterations div 4)

  stdout = memStdout
  illwillInit(fullScreen = false)
  discard takeBytes()
  const colorNote = "illwill has 8 ANSI colours (no truecolor): fg rgb(88,166,255) -> fgBlue, bg rgb(5,7,10) -> bgBlack"

  for workload in ["unchanged", "sparse", "full"]:
    let count = if workload == "unchanged": 0 elif workload == "sparse": 100 else: cells
    let sparse = workload == "sparse"
    setDoubleBuffering(true)  # also drops illwill's previous frame, so tick -100 is a full repaint
    var tb = newTerminalBuffer(width, height)
    var bytes = 0
    var start: MonoTime
    for tick in -100 ..< iterations:
      if tick == 0: start = getMonoTime()
      for i in 0 ..< count:
        let pos = if sparse: i * 97 mod cells else: i
        tb[pos mod width, pos div width] = TerminalChar(ch: Rune(65 + (tick + 100 + i) mod 26),
                                                        fg: fgBlue, bg: bgBlack, style: {})
      tb.display()  # diff against illwill's own copy of the previous frame, then copies it
      let n = takeBytes()
      if tick >= 0: bytes += n
    let ns = float(inNanoseconds(getMonoTime() - start))
    emit("core." & workload, iterations, ns / float(iterations), float(bytes) / float(iterations),
         colorNote & "; display() writes to the C stdout FILE, redirected to an in-memory open_memstream")

  for workload in ["full", "update"]:
    # full: no double buffering, so display() repaints the whole frame every tick.
    setDoubleBuffering(workload == "update")
    var rows = baseRows()
    var bytes = 0
    var start: MonoTime
    for tick in -100 ..< sceneIterations:
      if tick == 0: start = getMonoTime()
      if workload == "update":
        let t = tick + 100
        rows[t mod 60][2] = formatFloat(float((t * 7) mod 1000) / 10, ffDecimal, 1)
      build(rows).display()
      let n = takeBytes()
      if tick >= 0: bytes += n
    let ns = float(inNanoseconds(getMonoTime() - start))
    emit("scene." & workload, sceneIterations, ns / float(sceneIterations), float(bytes) / float(sceneIterations),
         "no table/panel widgets: drawRect box + title + rows written with strutils padding; " &
         "8 ANSI colours only (white/blue/cyan on black, no truecolor); " &
         (if workload == "full": "double buffering off so display() repaints the whole frame; "
          else: "box-drawing cells carry illwill's forceWrite flag, so display() re-emits the border every frame; ") &
         "display() output captured in an in-memory open_memstream")

  illwillDeinit()
  discard takeBytes()
  stdout = realStdout

main()
