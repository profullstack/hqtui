// Shared by hqtui.cpp and ftxui.cpp: arguments, clock, JSON lines and the
// scene data from benchmarks/README.md.
#pragma once
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

constexpr int kWidth = 200, kHeight = 50, kCells = kWidth * kHeight, kRows = 60;

#if defined(__clang__)
#define RUNTIME "clang " __clang_version__
#elif defined(__GNUC__)
#define RUNTIME "g++ " __VERSION__
#else
#define RUNTIME "unknown"
#endif

inline double now_ns() {
  return std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// iterations, 0 for --show, -1 on a bad argument.
inline int parse_args(int argc, char **argv) {
  if (argc > 1 && !std::strcmp(argv[1], "--show")) return 0;
  if (argc > 2) return -1;
  if (argc == 1) return 2000;
  char *end = nullptr;
  long n = std::strtol(argv[1], &end, 10);
  if (!end || *end || n < 100 || n > 10000000) return -1;
  return int(n);
}

inline void emit(const char *library, const char *version, const char *workload, int iterations, double ns,
                 double bytes, const char *note) {
  std::printf("{\"language\":\"cpp\",\"library\":\"%s\",\"library_version\":\"%s\",\"runtime\":\"%s\","
              "\"workload\":\"%s\",\"width\":%d,\"height\":%d,\"iterations\":%d,"
              "\"ns_per_frame\":%.1f,\"bytes_per_frame\":%.1f,\"note\":\"%s\"}\n",
              library, version, RUNTIME, workload, kWidth, kHeight, iterations, ns, bytes, note);
  std::fflush(stdout);
}

inline std::string fixed1(double v) {
  char s[32];
  std::snprintf(s, sizeof s, "%.1f", v);
  return s;
}

struct SceneRow {
  std::string pid, name, cpu, mem;
};
struct SceneRows {
  SceneRow rows[kRows];
  SceneRows() {
    for (int i = 0; i < kRows; ++i)
      rows[i] = {std::to_string(1000 + i), "process-" + std::to_string(i), fixed1((i % 100) / 2.0),
                 fixed1((i % 40) / 3.0)};
  }
  // tick runs from -100; t = tick + 100 as in benchmarks/typescript/hqtui.ts.
  void update(int tick) {
    int t = tick + 100;
    rows[t % kRows].cpu = fixed1(((t * 7) % 1000) / 10.0);
  }
};
