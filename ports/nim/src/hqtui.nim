## Nim API over HQTUI's shared native rendering engine (ABI 1).
## Scenes own their handles, cannot be copied, and restore terminals on destruction.
## The engine is compiled from source into the program (src/hqtui/engine, a
## generated copy of ports/c, ports/cpp and ports/bindings), so a Nimble install
## needs only Nim and a C/C++17 compiler: no CMake and no shared library.
import std/[json, os, strutils]
export json

const version* = "0.17.0"

const
  engine = currentSourcePath().parentDir / "hqtui" / "engine"
  engineVersion = staticRead(engine / "VERSION").strip()
  includes = block:
    var flags = ""
    for dir in ["c/include", "cpp/include", "cpp/demo", "cpp/demo/generated", "bindings/include"]:
      flags.add " -I" & quoteShell(engine / dir)
    flags
  # -ffp-contract=off keeps each operation rounded like the TypeScript reference;
  # a fused multiply-add can move a glyph or colour boundary on ARM.
  cFlags = "-std=c11 -ffp-contract=off" & includes
  cppFlags = "-std=c++17 -ffp-contract=off -pthread" & includes &
    " " & quoteShell("-DHQTUI_DEMO_VERSION=\"" & engineVersion & "\"")

{.compile(engine / "c/src/color.c", cFlags).}
{.compile(engine / "c/src/unicode.c", cFlags).}
{.compile(engine / "c/src/buffer.c", cFlags).}
{.compile(engine / "c/src/layout.c", cFlags).}
{.compile(engine / "c/src/diff.c", cFlags).}
{.compile(engine / "c/src/theme.c", cFlags).}
{.compile(engine / "c/src/surface.c", cFlags).}
{.compile(engine / "cpp/src/widgets.cpp", cppFlags).}
{.compile(engine / "cpp/src/scrollbar.cpp", cppFlags).}
{.compile(engine / "cpp/src/chart.cpp", cppFlags).}
{.compile(engine / "cpp/src/calendar.cpp", cppFlags).}
{.compile(engine / "cpp/src/canvas.cpp", cppFlags).}
{.compile(engine / "cpp/src/shadow.cpp", cppFlags).}
{.compile(engine / "cpp/src/world.cpp", cppFlags).}
{.compile(engine / "cpp/src/world_data.cpp", cppFlags).}
{.compile(engine / "cpp/src/richtext.cpp", cppFlags).}
{.compile(engine / "cpp/src/filter.cpp", cppFlags).}
{.compile(engine / "cpp/src/keymap.cpp", cppFlags).}
{.compile(engine / "cpp/src/markdown.cpp", cppFlags).}
{.compile(engine / "cpp/src/pixels.cpp", cppFlags).}
{.compile(engine / "cpp/src/forms.cpp", cppFlags).}
{.compile(engine / "cpp/demo/collect.cpp", cppFlags).}
{.compile(engine / "cpp/demo/dashboard.cpp", cppFlags).}
{.compile(engine / "cpp/demo/telemetry.cpp", cppFlags).}
{.compile(engine / "cpp/demo/showcase.cpp", cppFlags).}
{.compile(engine / "cpp/demo/memory_model.cpp", cppFlags).}
{.compile(engine / "cpp/demo/memory_story.cpp", cppFlags).}
{.compile(engine / "cpp/demo/memory_view.cpp", cppFlags).}
{.compile(engine / "cpp/demo/process_memory.cpp", cppFlags).}
{.compile(engine / "bindings/src/bridge.cpp", cppFlags).}
when defined(macosx):
  {.passL: "-lc++".}
else:
  {.passL: "-lstdc++ -pthread".}
{.passL: "-lm".}

{.push cdecl, importc.}
proc hqb_abi_version(): cint
proc hqb_error(): cstring
proc hqb_create(width, height: cint, theme: cstring): pointer
proc hqb_destroy(scene: pointer)
proc hqb_set(scene: pointer, data: cstring, length: csize_t): cint
proc hqb_resize(scene: pointer, width, height: cint): cint
proc hqb_collapse(scene: pointer, enabled: cint): cint
proc hqb_render(scene: pointer, format: cstring): cstring
proc hqb_demo_frame(scene: pointer, screen, format: cstring): cstring
proc hqb_open(scene: pointer): cint
proc hqb_present(scene: pointer): cint
proc hqb_poll(scene: pointer, timeout: cint): cstring
proc hqb_interrupted(): cint
proc hqb_close(scene: pointer)
proc hqb_demo(arguments: cstring, length: csize_t): cint
proc hqb_kit(name, arguments: cstring, length: csize_t): cstring
{.pop.}

type
  HqtuiError* = object of CatchableError
  Scene* = object
    handle: pointer
  UI* = ref object
    node: JsonNode

proc `=destroy`*(scene: Scene) =
  if scene.handle != nil: hqb_destroy(scene.handle)
proc `=copy`*(dest: var Scene, source: Scene) {.error: "Scenes cannot be copied; pass by reference or move them".}

proc fail() {.noreturn.} = raise newException(HqtuiError, $hqb_error())
proc check(status: cint) =
  if status == 0: fail()
proc copied(value: cstring): string =
  if value == nil: fail()
  result = $value
proc live(scene: Scene): pointer =
  if scene.handle == nil: raise newException(HqtuiError, "Scene is closed")
  scene.handle
proc validateCString(value: string) =
  if '\0' in value: raise newException(HqtuiError, "Embedded NUL in native string")
proc checkAbi() =
  if hqb_abi_version() != 1: raise newException(HqtuiError, "Unsupported native ABI")
proc dimensions(width, height: int) =
  if width notin 1..500 or height notin 1..200:
    raise newException(HqtuiError, "Scene dimensions must be 1–500 by 1–200")

proc newScene*(width = 80, height = 24, theme = "dark"): Scene =
  checkAbi()
  dimensions(width, height)
  validateCString(theme)
  result.handle = hqb_create(cint(width), cint(height), theme.cstring)
  if result.handle == nil: fail()
proc close*(scene: var Scene) =
  if scene.handle != nil:
    hqb_destroy(scene.handle)
    scene.handle = nil
proc set*(scene: Scene, tree: JsonNode) =
  let encoded = $tree
  check hqb_set(scene.live, encoded.cstring, csize_t(encoded.len))
proc collapse*(scene: Scene, enabled = true) = check hqb_collapse(scene.live, cint(enabled))
proc resize*(scene: Scene, width, height: int) =
  dimensions(width, height)
  check hqb_resize(scene.live, cint(width), cint(height))
proc render*(scene: Scene, format = "text"): string =
  validateCString(format)
  copied(hqb_render(scene.live, format.cstring))
proc demoFrame*(scene: Scene, screen: string, format = "text"): string =
  validateCString(screen)
  validateCString(format)
  copied(hqb_demo_frame(scene.live, screen.cstring, format.cstring))
proc openTerminal*(scene: Scene) = check hqb_open(scene.live)
proc closeTerminal*(scene: Scene) =
  if scene.handle != nil: hqb_close(scene.handle)
proc present*(scene: Scene) = check hqb_present(scene.live)
proc poll*(scene: Scene, timeoutMs = 33): string =
  if timeoutMs < 0 or timeoutMs > int(high(cint)):
    raise newException(HqtuiError, "Invalid poll timeout")
  copied(hqb_poll(scene.live, cint(timeoutMs)))
proc interrupted*(): bool = hqb_interrupted() != 0

template withTerminal*(scene: Scene, body: untyped) =
  scene.openTerminal()
  try: body
  finally: scene.closeTerminal()

proc demo*(arguments: seq[string] = commandLineParams()): int =
  checkAbi()
  let encoded = $(%arguments)
  result = int(hqb_demo(encoded.cstring, csize_t(encoded.len)))
  if result < 0: fail()

proc kit*(name: string, arguments: JsonNode): JsonNode =
  ## A pure function of the kit: what a key does to a control's state (JSON null
  ## when the key is not its own), or text worked out for a widget. See
  ## ports/bindings/PROTOCOL.md.
  checkAbi()
  validateCString(name)
  let encoded = $arguments
  parseJson(copied(hqb_kit(name.cstring, encoded.cstring, csize_t(encoded.len))))

proc widget(kind: string, options: JsonNode): JsonNode =
  result = newJObject()
  if options != nil:
    if options.kind != JObject: raise newException(HqtuiError, "Widget options must be an object")
    for key, value in options: result[key] = value.copy()
  result["type"] = %kind
proc newUI*(kind = "col", options: JsonNode = nil): UI =
  UI(node: widget(kind, options))
proc toJson*(ui: UI): JsonNode = ui.node.copy()
proc set*(scene: Scene, ui: UI) = scene.set(ui.node)
proc add*(ui: UI, kind: string, options: JsonNode = nil) =
  if not ui.node.hasKey("children"): ui.node["children"] = newJArray()
  ui.node["children"].add(widget(kind, options))
proc group*(ui: UI, kind: string, build: proc(child: UI), options: JsonNode = nil) =
  let child = newUI(kind, options)
  build(child)
  if not ui.node.hasKey("children"): ui.node["children"] = newJArray()
  ui.node["children"].add(child.node)
proc row*(ui: UI, build: proc(child: UI), options: JsonNode = nil) = ui.group("row", build, options)
proc col*(ui: UI, build: proc(child: UI), options: JsonNode = nil) = ui.group("col", build, options)
proc fields(options: JsonNode, pairs: varargs[(string, JsonNode)]): JsonNode =
  result = widget("", options)
  result.delete("type")
  for (key, value) in pairs: result[key] = value
proc panel*(ui: UI, title: string, build: proc(child: UI), options: JsonNode = nil) =
  ui.group("panel", build, fields(options, ("title", %title)))

proc text*(ui: UI, text:string, options: JsonNode = nil) =
  ui.add("text", fields(options, ("text", %text)))

proc meter*(ui: UI, value:float, options: JsonNode = nil) =
  ui.add("meter", fields(options, ("value", %value)))

proc graph*(ui: UI, values:JsonNode, options: JsonNode = nil) =
  ui.add("graph", fields(options, ("values", %values)))

proc gauge*(ui: UI, value:float, options: JsonNode = nil) =
  ui.add("gauge", fields(options, ("value", %value)))

proc table*(ui: UI, columns:JsonNode, rows:JsonNode, options: JsonNode = nil) =
  ui.add("table", fields(options, ("columns", %columns), ("rows", %rows)))

proc keys*(ui: UI, rows:JsonNode, options: JsonNode = nil) =
  ui.add("keys", fields(options, ("rows", %rows)))

proc log*(ui: UI, entries:JsonNode, options: JsonNode = nil) =
  ui.add("log", fields(options, ("entries", %entries)))

proc spacer*(ui: UI, options: JsonNode = nil) =
  ui.add("spacer", options)

proc divider*(ui: UI, text = "", options: JsonNode = nil) =
  ui.add("divider", fields(options, ("text", %text)))

proc badge*(ui: UI, text:string, options: JsonNode = nil) =
  ui.add("badge", fields(options, ("text", %text)))

proc progress*(ui: UI, value:float, options: JsonNode = nil) =
  ui.add("progress", fields(options, ("value", %value)))

proc sparkline*(ui: UI, values:JsonNode, options: JsonNode = nil) =
  ui.add("sparkline", fields(options, ("values", %values)))

proc heatbar*(ui: UI, value:float, options: JsonNode = nil) =
  ui.add("heatbar", fields(options, ("value", %value)))

proc columns*(ui: UI, values:JsonNode, options: JsonNode = nil) =
  ui.add("columns", fields(options, ("values", %values)))

proc donut*(ui: UI, segments:JsonNode, options: JsonNode = nil) =
  ui.add("donut", fields(options, ("segments", %segments)))

proc list*(ui: UI, items:JsonNode, options: JsonNode = nil) =
  ui.add("list", fields(options, ("items", %items)))

proc scrollbar*(ui: UI, total:int, options: JsonNode = nil) =
  ui.add("scrollbar", fields(options, ("total", %total)))

proc chart*(ui: UI, series:JsonNode, options: JsonNode = nil) =
  ui.add("chart", fields(options, ("series", %series)))

proc calendar*(ui: UI, year:int, month:int, options: JsonNode = nil) =
  ui.add("calendar", fields(options, ("year", %year), ("month", %month)))

proc tree*(ui: UI, nodes:JsonNode, options: JsonNode = nil) =
  ui.add("tree", fields(options, ("nodes", %nodes)))

proc button*(ui: UI, label:string, options: JsonNode = nil) =
  ui.add("button", fields(options, ("label", %label)))

proc checkbox*(ui: UI, label:string, options: JsonNode = nil) =
  ui.add("checkbox", fields(options, ("label", %label)))

proc select*(ui: UI, value:string, options: JsonNode = nil) =
  ui.add("select", fields(options, ("value", %value)))

proc input*(ui: UI, value:string, options: JsonNode = nil) =
  ui.add("input", fields(options, ("value", %value)))

proc tabs*(ui: UI, tabs:JsonNode, options: JsonNode = nil) =
  ui.add("tabs", fields(options, ("tabs", %tabs)))

proc statusbar*(ui: UI, items:JsonNode, options: JsonNode = nil) =
  ui.add("statusbar", fields(options, ("items", %items)))

proc label*(ui: UI, text:string, options: JsonNode = nil) =
  ui.add("label", fields(options, ("text", %text)))

proc heading*(ui: UI, text:string, options: JsonNode = nil) =
  ui.add("heading", fields(options, ("text", %text)))

proc meters*(ui: UI, items:JsonNode, options: JsonNode = nil) =
  ui.add("meters", fields(options, ("items", %items)))

proc slider*(ui: UI, value:float, options: JsonNode = nil) =
  ui.add("slider", fields(options, ("value", %value)))

proc choices*(ui: UI, items:JsonNode, options: JsonNode = nil) =
  ui.add("choices", fields(options, ("items", %items)))

proc textArea*(ui: UI, value:string, options: JsonNode = nil) =
  ui.add("textarea", fields(options, ("value", %value)))

proc markdown*(ui: UI, text:string, options: JsonNode = nil) =
  ui.add("markdown", fields(options, ("text", %text)))

proc scrollArea*(ui: UI, lines:JsonNode, options: JsonNode = nil) =
  ui.add("scrollarea", fields(options, ("lines", %lines)))

proc pixels*(ui: UI, width:int, colors:JsonNode, options: JsonNode = nil) =
  ui.add("pixels", fields(options, ("width", %width), ("colors", %colors)))

proc fuzzyFilter*(items: openArray[string], query: string): seq[string] =
  ## The items that match, best first.
  for item in kit("fuzzy_filter", %*{"items": %items, "query": query}): result.add(item.getStr)

proc markdownLines*(text: string, width = 80, theme = "dark"): JsonNode =
  ## Lines for a `scrollArea`.
  kit("markdown_lines", %*{"text": text, "width": width, "theme": theme})

proc sliderKey*(value: float, key: string, options: JsonNode = nil): JsonNode =
  kit("slider_key", fields(options, ("value", %value), ("key", %key)))

proc choiceKey*(items: JsonNode, key: string, options: JsonNode = nil): JsonNode =
  kit("choice_key", fields(options, ("items", items), ("key", %key)))

proc textAreaKey*(value: string, cursor: int, key: string, width: int): JsonNode =
  kit("text_area_key", %*{"value": value, "cursor": cursor, "key": key, "width": width})

proc textAreaInsert*(value: string, cursor: int, text: string): JsonNode =
  kit("text_area_insert", %*{"value": value, "cursor": cursor, "text": text})

proc modal*(ui: UI, options: JsonNode = nil) =
  ui.add("modal", options)

proc commandPalette*(ui: UI, options: JsonNode = nil) =
  ui.add("commandpalette", options)

proc tooltip*(ui: UI, text:string, x:int, y:int, options: JsonNode = nil) =
  ui.add("tooltip", fields(options, ("text", %text), ("x", %x), ("y", %y)))
