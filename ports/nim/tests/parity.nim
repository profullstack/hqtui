## Replays ports/conformance/fixtures/demo-parity.json, the TypeScript reference
## frames for ten demo screens at several sizes, themes and border modes, and
## demo-memory.json, the eleventh, at moments along one recorded trace.
## ports/bindings/tests/check.py replays the same group across every binding;
## this is the copy `nimble test` runs on its own.
import std/[json, os, strformat, unittest]
import ../src/hqtui

const fixtures = currentSourcePath().parentDir / ".." / ".." / "conformance" / "fixtures"

proc hashes(c: JsonNode, screen: string): JsonNode =
  var scene = newScene(c["width"].getInt, c["height"].getInt, c["theme"].getStr)
  try:
    if c.hasKey("collapsed"): scene.collapse(c["collapsed"].getBool)
    parseJson(scene.demoFrame(screen, "hashes"))
  finally:
    scene.close()

suite "conformance: demo-parity":
  test "every reference frame matches, cell hash for cell hash":
    let cases = parseFile(fixtures / "demo-parity.json")
    check cases.len > 0
    var failures: seq[string]
    for c in cases:
      if c.hashes(c["screen"].getStr) != c["hashes"]:
        failures.add &"""{c["screen"].getStr} {c["width"].getInt}x{c["height"].getInt} {c["theme"].getStr} collapsed={c.getOrDefault("collapsed")}"""
    for failure in failures: checkpoint failure
    check failures.len == 0
    echo &"    {cases.len - failures.len} of {cases.len} reference frames match"

suite "conformance: demo-memory":
  test "every reference frame matches, cell hash for cell hash":
    let memory = parseFile(fixtures / "demo-memory.json")
    check memory["cases"].len == 120
    for c in memory["cases"]:
      # The readings so far, and what the user has done since.
      let moment = %*{"screen": "memory", "trace": memory["trace"].elems[0 ..< c["readings"].getInt]}
      for key in ["readings", "picked", "filter", "logBack", "source"]: moment[key] = c[key]
      checkpoint &"""{c["readings"]} readings {c["width"].getInt}x{c["height"].getInt} {c["theme"].getStr} collapsed={c["collapsed"]}"""
      check c.hashes($moment) == c["hashes"]
