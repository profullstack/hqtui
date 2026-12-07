/* ncurses side of benchmarks/README.md.
 *   ncurses-bench [iterations]   JSON lines
 *   ncurses-bench --show         print the scene as plain text
 *
 * ncurses owns its diff: stdscr is "next", curscr is what it believes the
 * terminal shows, and refresh() diffs the two and writes the escapes. Its
 * output only goes to a file descriptor through write(2) (an open_memstream
 * FILE has no descriptor and ncurses silently drops the bytes), so output goes
 * to a memfd: the bytes stay in RAM, and the write syscalls ncurses makes
 * are counted in its time. ncurses 6.6 flushes after every cursor movement
 * inside refresh (_nc_mvcur flushes while _endwin is ewInitial, which a
 * newterm/initscr screen never leaves), so a frame costs one write(2) per
 * run of changed cells, plus two rt_sigaction calls. That is what it does on a
 * real tty too.
 *
 * TERM is xterm-direct so colors are 24-bit RGB like hqtui's truecolor, set
 * through init_extended_pair. ncurses still addresses color through pairs.
 */
#define _GNU_SOURCE
#include <locale.h>
#include <sys/mman.h>
#include <unistd.h>
#include <wchar.h>
#define NCURSES_WIDECHAR 1
#include <curses.h>
#include "common.h"

#define TERMINAL "xterm-direct"
#define RGB(r, g, b) (((r) << 16) | ((g) << 8) | (b))
/* hqtui's default "dark" theme, so both draw the same colored cells. */
#define THEME_BG RGB(0x05, 0x07, 0x0a)
#define THEME_FG RGB(0xc6, 0xd0, 0xdb)
#define THEME_MUTED RGB(0x5a, 0x6b, 0x7d)
#define THEME_BORDER RGB(0x24, 0x30, 0x40)
#define THEME_TITLE RGB(0x7e, 0xe2, 0xff)
enum { PAIR_CORE = 1, PAIR_TEXT, PAIR_BORDER, PAIR_TITLE, PAIR_MUTED };

static int out_fd = -1;
static FILE *out_fp, *in_fp;
static SCREEN *screen;
static char version[64];

static void open_screen(void) {
    out_fd = memfd_create("ncurses-out", 0);
    if (out_fd < 0) { perror("memfd_create"); exit(1); }
    out_fp = fdopen(out_fd, "w");
    in_fp = fopen("/dev/null", "r");
    screen = newterm(TERMINAL, out_fp, in_fp);
    if (!screen) { fprintf(stderr, "newterm(%s) failed: no terminfo entry?\n", TERMINAL); exit(1); }
    set_term(screen);
    typeahead(-1); /* never poll the input fd during refresh */
    start_color();
    if (COLORS < 0x1000000) { fprintf(stderr, "%s has %d colors, need direct color\n", TERMINAL, COLORS); exit(1); }
    init_extended_pair(PAIR_CORE, RGB(88, 166, 255), RGB(5, 7, 10));
    init_extended_pair(PAIR_TEXT, THEME_FG, THEME_BG);
    init_extended_pair(PAIR_BORDER, THEME_BORDER, THEME_BG);
    init_extended_pair(PAIR_TITLE, THEME_TITLE, THEME_BG);
    init_extended_pair(PAIR_MUTED, THEME_MUTED, THEME_BG);
}

static void close_screen(void) {
    endwin();
    delscreen(screen);
    fclose(out_fp); /* closes out_fd */
    fclose(in_fp);
}

/* Bytes ncurses has written since the last call; rewinds the memfd so it is
 * reused rather than growing. */
static size_t take_output(void) {
    off_t n = lseek(out_fd, 0, SEEK_CUR);
    lseek(out_fd, 0, SEEK_SET);
    return n > 0 ? (size_t)n : 0;
}

static cchar_t border_glyphs[6];
static void make_border(void) {
    static const wchar_t glyphs[6] = {L'╭', L'╮', L'╰', L'╯', L'─', L'│'};
    for (int i = 0; i < 6; ++i) {
        wchar_t s[2] = {glyphs[i], 0};
        setcchar(&border_glyphs[i], s, A_NORMAL, PAIR_BORDER, NULL);
    }
}

/* box + title + a printf-laid-out table: what an ncurses program does, since
 * ncurses has no table or layout widget. The Name column is sized to its
 * widest cell every frame, like hqtui's auto column. */
static void draw_scene(const scene_row rows[ROWS]) {
    wbkgdset(stdscr, ' ' | COLOR_PAIR(PAIR_TEXT));
    werase(stdscr);
    cchar_t *g = border_glyphs;
    wborder_set(stdscr, &g[5], &g[5], &g[4], &g[4], &g[0], &g[1], &g[2], &g[3]);
    attr_set(A_BOLD, PAIR_TITLE, NULL);
    mvaddstr(0, 2, " Processes ");
    int name_width = 4;
    for (int i = 0; i < ROWS; ++i) {
        int n = (int)strlen(rows[i].name);
        if (n > name_width) name_width = n;
    }
    attr_set(A_BOLD, PAIR_MUTED, NULL);
    mvprintw(1, 2, "%8s %-*s %7s %7s", "PID", name_width, "Name", "CPU%", "MEM%");
    attr_set(A_NORMAL, PAIR_TEXT, NULL);
    for (int i = 0; i < ROWS && i + 2 < HEIGHT - 1; ++i)
        mvprintw(i + 2, 2, "%8s %-*s %7s %7s", rows[i].pid, name_width, rows[i].name, rows[i].cpu, rows[i].mem);
}

int main(int argc, char **argv) {
    int iterations = parse_args(argc, argv);
    if (iterations < 0) { fprintf(stderr, "usage: ncurses-bench [iterations>=100] | --show\n"); return 2; }
    if (!setlocale(LC_ALL, "C.UTF-8")) { fprintf(stderr, "C.UTF-8 locale unavailable\n"); return 1; }
    setenv("LINES", "50", 1);
    setenv("COLUMNS", "200", 1);
    const char *v = curses_version();
    snprintf(version, sizeof version, "%s", strncmp(v, "ncurses ", 8) ? v : v + 8);
    scene_row rows[ROWS];

    if (iterations == 0) {
        open_screen();
        make_border();
        scene_rows(rows);
        draw_scene(rows);
        static char lines[HEIGHT][WIDTH * 4 + 1];
        for (int y = 0; y < HEIGHT; ++y) {
            wchar_t wide[WIDTH + 1];
            for (int x = 0; x < WIDTH; ++x) {
                cchar_t c; wchar_t s[CCHARW_MAX + 1]; attr_t a; short p;
                mvin_wch(y, x, &c);
                getcchar(&c, s, &a, &p, NULL);
                wide[x] = s[0] ? s[0] : L' ';
            }
            wide[WIDTH] = 0;
            wcstombs(lines[y], wide, sizeof lines[y]);
        }
        close_screen();
        for (int y = 0; y < HEIGHT; ++y) puts(lines[y]);
        return 0;
    }

    const char *core_note = "TERM=xterm-direct (24-bit color via init_extended_pair); refresh() diffs stdscr against curscr; "
                            "output goes through write(2) to a memfd, syscalls included (ncurses 6.6 flushes on every cursor move: one write per run)";
    static const char *const core[3] = {"core.unchanged", "core.sparse", "core.full"};
    for (int mode = 0; mode < 3; ++mode) {
        open_screen();
        int count = mode == 0 ? 0 : mode == 1 ? 100 : CELLS;
        const chtype attr = COLOR_PAIR(PAIR_CORE);
        size_t bytes = 0;
        double start = 0;
        take_output();
        for (int tick = -100; tick < iterations; ++tick) {
            if (tick == 0) start = now_ns();
            for (int i = 0; i < count; ++i) {
                int pos = mode == 1 ? i * 97 % CELLS : i;
                mvaddch(pos / WIDTH, pos % WIDTH, (chtype)('A' + (tick + 100 + i) % 26) | attr);
            }
            if (tick == -100) clearok(curscr, TRUE);
            refresh();
            size_t n = take_output();
            if (tick >= 0) bytes += n;
        }
        double ns = (now_ns() - start) / iterations;
        emit("ncurses", version, core[mode], iterations, ns, (double)bytes / iterations, core_note);
        close_screen();
    }

    int scene_iterations = iterations / 4 > 100 ? iterations / 4 : 100;
    const char *scene_notes[2] = {
        "no table/layout widget: box (wborder_set) + mvprintw rows; TERM=xterm-direct; write(2) to a memfd included; "
        "clearok repaint uses clear-screen + bce, so blank cells cost no bytes",
        "no table/layout widget: box (wborder_set) + mvprintw rows; TERM=xterm-direct; write(2) to a memfd included; "
        "refresh() diff"};
    for (int update = 0; update < 2; ++update) {
        open_screen();
        make_border();
        scene_rows(rows);
        size_t bytes = 0;
        double start = 0;
        take_output();
        for (int tick = -100; tick < scene_iterations; ++tick) {
            if (tick == 0) start = now_ns();
            if (update) scene_update(rows, tick);
            draw_scene(rows);
            if (!update || tick == -100) clearok(curscr, TRUE); /* full: repaint as if to a blank terminal */
            refresh();
            size_t n = take_output();
            if (tick >= 0) bytes += n;
        }
        double ns = (now_ns() - start) / scene_iterations;
        emit("ncurses", version, update ? "scene.update" : "scene.full", scene_iterations, ns,
             (double)bytes / scene_iterations, scene_notes[update]);
        close_screen();
    }
    return 0;
}
