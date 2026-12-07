/* Shared by hqtui.c and ncurses.c: argument parsing, clock, JSON lines and the
 * scene data from benchmarks/README.md. */
#ifndef BENCH_COMMON_H
#define BENCH_COMMON_H
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define WIDTH 200
#define HEIGHT 50
#define CELLS (WIDTH * HEIGHT)
#define ROWS 60

#if defined(__clang__)
#define RUNTIME "clang " __clang_version__
#elif defined(__GNUC__)
#define RUNTIME "gcc " __VERSION__
#else
#define RUNTIME "unknown"
#endif

static double now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1e9 + (double)t.tv_nsec;
}

/* Returns iterations, 0 for --show, -1 on a bad argument. */
static int parse_args(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "--show")) return 0;
    if (argc > 2) return -1;
    if (argc == 1) return 2000;
    char *end = NULL;
    long n = strtol(argv[1], &end, 10);
    if (!end || *end || n < 100 || n > 10000000) return -1;
    return (int)n;
}

static void emit(const char *library, const char *version, const char *workload, int iterations,
                 double ns, double bytes, const char *note) {
    printf("{\"language\":\"c\",\"library\":\"%s\",\"library_version\":\"%s\",\"runtime\":\"%s\","
           "\"workload\":\"%s\",\"width\":%d,\"height\":%d,\"iterations\":%d,"
           "\"ns_per_frame\":%.1f,\"bytes_per_frame\":%.1f,\"note\":\"%s\"}\n",
           library, version, RUNTIME, workload, WIDTH, HEIGHT, iterations, ns, bytes, note);
    fflush(stdout);
}

/* The scene's table data. Built once, like the TypeScript reference; the
 * update workload rewrites one CPU cell per tick. */
typedef struct { char pid[16], name[24], cpu[16], mem[16]; } scene_row;

static void scene_rows(scene_row rows[ROWS]) {
    for (int i = 0; i < ROWS; ++i) {
        snprintf(rows[i].pid, sizeof rows[i].pid, "%d", 1000 + i);
        snprintf(rows[i].name, sizeof rows[i].name, "process-%d", i);
        snprintf(rows[i].cpu, sizeof rows[i].cpu, "%.1f", (double)(i % 100) / 2.0);
        snprintf(rows[i].mem, sizeof rows[i].mem, "%.1f", (double)(i % 40) / 3.0);
    }
}

/* tick runs from -100; t = tick + 100 as in benchmarks/typescript/hqtui.ts. */
static void scene_update(scene_row rows[ROWS], int tick) {
    int t = tick + 100;
    snprintf(rows[t % ROWS].cpu, sizeof rows[0].cpu, "%.1f", (double)((t * 7) % 1000) / 10.0);
}
#endif
