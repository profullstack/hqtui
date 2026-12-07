/* hqtui C port side of benchmarks/README.md.
 *   hqtui-bench [iterations]   JSON lines
 *   hqtui-bench --show         print the scene as plain text
 *
 * The core loop is ports/c/tests/benchmark.c. The C API has surfaces, boxes
 * and the layout solver but no table widget (that lives in the C++ layer), so
 * the scene draws the table with hq_solve + hq_surface_text, the same calls the
 * C++ draw_table makes.
 */
#define _POSIX_C_SOURCE 200809L
#include <hqtui.h>
#include "common.h"

#ifndef HQTUI_VERSION
#define HQTUI_VERSION "unknown"
#endif

static const char *const titles[4] = {"PID", "Name", "CPU%", "MEM%"};
static const int aligns[4] = {HQ_RIGHT, HQ_LEFT, HQ_RIGHT, HQ_RIGHT};

static void draw_scene(hq_buffer *buffer, const hq_theme *theme, const scene_row rows[ROWS]) {
    hq_buffer_clear(buffer, theme->background, theme->foreground);
    hq_surface root = hq_surface_root(buffer, theme);
    hq_box_options box;
    memset(&box, 0, sizeof box);
    box.title = "Processes";
    hq_surface inner = hq_surface_box(root, box);
    int w = inner.rect.width - 2;
    inner = hq_surface_sub(inner, (hq_rect){1, 0, w < 0 ? 0 : w, inner.rect.height});

    int name_width = (int)hq_text_width(titles[1]);
    for (int i = 0; i < ROWS; ++i) {
        int n = (int)hq_text_width(rows[i].name);
        if (n > name_width) name_width = n;
    }
    hq_constraint constraints[4] = {
        {HQ_CELLS, 8, 0, -1, 0}, {HQ_AUTO, 0, 0, -1, name_width},
        {HQ_CELLS, 7, 0, -1, 0}, {HQ_CELLS, 7, 0, -1, 0},
    };
    int widths[4];
    if (!hq_solve(inner.rect.width, constraints, 4, 1, widths)) return;

    hq_text_options text;
    memset(&text, 0, sizeof text);
    text.has_max_columns = 1;
    text.style = (hq_style){theme->muted, 0, HQ_BOLD, HQ_STYLE_FG | HQ_STYLE_ATTRS};
    for (int c = 0, x = 0; c < 4; x += widths[c++] + 1) {
        text.align = aligns[c];
        text.max_columns = widths[c];
        if (widths[c] > 0) hq_surface_text(inner, x, 0, titles[c], text);
    }
    text.style = (hq_style){theme->foreground, 0, 0, HQ_STYLE_FG};
    for (int i = 0; i < ROWS && i + 1 < inner.rect.height; ++i) {
        const char *cells[4] = {rows[i].pid, rows[i].name, rows[i].cpu, rows[i].mem};
        for (int c = 0, x = 0; c < 4; x += widths[c++] + 1) {
            text.align = aligns[c];
            text.max_columns = widths[c];
            if (widths[c] > 0) hq_surface_text(inner, x, i + 1, cells[c], text);
        }
    }
}

int main(int argc, char **argv) {
    int iterations = parse_args(argc, argv);
    if (iterations < 0) { fprintf(stderr, "usage: hqtui-bench [iterations>=100] | --show\n"); return 2; }
    const hq_theme *theme = hq_theme_at(0);
    scene_row rows[ROWS];

    if (iterations == 0) {
        hq_buffer *screen = hq_buffer_create(WIDTH, HEIGHT);
        scene_rows(rows);
        draw_scene(screen, theme, rows);
        char line[4096];
        for (int y = 0; y < HEIGHT; ++y) {
            hq_buffer_row(screen, y, line, sizeof line);
            puts(line);
        }
        hq_buffer_destroy(screen);
        return 0;
    }

    static const char *const core[3] = {"core.unchanged", "core.sparse", "core.full"};
    for (int mode = 0; mode < 3; ++mode) {
        hq_buffer *a = hq_buffer_create(WIDTH, HEIGHT), *b = hq_buffer_create(WIDTH, HEIGHT);
        hq_encoder *encoder = hq_encoder_create(16777216, 0);
        if (!a || !b || !encoder) return 1;
        hq_style style = {hq_rgb(88, 166, 255), hq_rgb(5, 7, 10), 0, HQ_STYLE_ALL};
        int count = mode == 0 ? 0 : mode == 1 ? 100 : CELLS;
        size_t bytes = 0;
        double start = 0;
        for (int tick = -100; tick < iterations; ++tick) {
            if (tick == 0) start = now_ns();
            for (int i = 0; i < count; ++i) {
                int pos = mode == 1 ? i * 97 % CELLS : i;
                hq_buffer_set(b, pos % WIDTH, pos / WIDTH, (uint32_t)('A' + (tick + 100 + i) % 26), style);
            }
            hq_encoded out;
            if (!hq_encode(encoder, a, b, tick == -100, &out)) return 1;
            if (tick >= 0) bytes += out.length;
            if (!hq_buffer_copy(a, b)) return 1;
        }
        double ns = (now_ns() - start) / iterations;
        emit("hqtui", HQTUI_VERSION, core[mode], iterations, ns, (double)bytes / iterations, "");
        hq_buffer_destroy(a); hq_buffer_destroy(b); hq_encoder_destroy(encoder);
    }

    const char *scene_note = "C API has no table widget; table drawn with hq_solve + hq_surface_text (as the C++ draw_table does)";
    int scene_iterations = iterations / 4 > 100 ? iterations / 4 : 100;
    {
        hq_buffer *blank = hq_buffer_create(WIDTH, HEIGHT), *screen = hq_buffer_create(WIDTH, HEIGHT);
        hq_encoder *encoder = hq_encoder_create(16777216, 0);
        if (!blank || !screen || !encoder) return 1;
        scene_rows(rows);
        size_t bytes = 0;
        double start = 0;
        for (int tick = -100; tick < scene_iterations; ++tick) {
            if (tick == 0) start = now_ns();
            draw_scene(screen, theme, rows);
            hq_encoder_invalidate(encoder); /* a fresh encoder per frame, as the reference does */
            hq_encoded out;
            if (!hq_encode(encoder, blank, screen, 1, &out)) return 1;
            if (tick >= 0) bytes += out.length;
        }
        double ns = (now_ns() - start) / scene_iterations;
        emit("hqtui", HQTUI_VERSION, "scene.full", scene_iterations, ns, (double)bytes / scene_iterations, scene_note);
        hq_buffer_destroy(blank); hq_buffer_destroy(screen); hq_encoder_destroy(encoder);
    }
    {
        hq_buffer *prev = hq_buffer_create(WIDTH, HEIGHT), *next = hq_buffer_create(WIDTH, HEIGHT);
        hq_encoder *encoder = hq_encoder_create(16777216, 0);
        if (!prev || !next || !encoder) return 1;
        scene_rows(rows);
        size_t bytes = 0;
        double start = 0;
        for (int tick = -100; tick < scene_iterations; ++tick) {
            if (tick == 0) start = now_ns();
            scene_update(rows, tick);
            draw_scene(next, theme, rows);
            hq_encoded out;
            if (!hq_encode(encoder, prev, next, tick == -100, &out)) return 1;
            if (tick >= 0) bytes += out.length;
            hq_buffer *swap = prev; prev = next; next = swap;
        }
        double ns = (now_ns() - start) / scene_iterations;
        emit("hqtui", HQTUI_VERSION, "scene.update", scene_iterations, ns, (double)bytes / scene_iterations, scene_note);
        hq_buffer_destroy(prev); hq_buffer_destroy(next); hq_encoder_destroy(encoder);
    }
    return 0;
}
