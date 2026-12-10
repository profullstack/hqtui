//! Derived from ram, https://github.com/cesarferreira/ram
//! Copyright (c) 2026 Cesar Ferreira, MIT License: see THIRD_PARTY_NOTICES.md
//!
//! Direct native port of apps/demo/src/screens/memory.ts.
//! Keep the layout, widget options and formatting aligned with it.
use crate::{
    dashboard::{bytes, fixed, percent},
    memory::*,
    model::{Pane, State},
    telemetry::{col, panel},
};
use hqtui::{color::Color, prelude::*, surface::TextOptions, theme::series_color};

const SPARK: [char; 8] = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
/// A cell whose left n eighths are one color and the rest another.
const EIGHTHS: [char; 9] = [' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'];
/// Apps with a segment of their own in the stacked bar; the rest are "other".
const SEGMENTS: usize = 10;
const SPARK_WIDTH: usize = 8;
const BAR_WIDTH: usize = 16;
/// The bottom of the chart, as a share of memory: an idle machine is not at 0.
const CHART_FLOOR: f64 = 0.2;

fn load_color(t: &Theme, load: Load) -> Color {
    match load {
        Load::Crit => t.danger,
        Load::High => t.warning,
        Load::Nominal => t.success,
    }
}
/// Twelve distinguishable colors from a theme that defines six.
fn app_color(t: &Theme, row: &AppRow) -> Color {
    if row.group {
        return t.muted;
    }
    let color = series_color(t, row.color as i64);
    if row.color % (t.graph.len() * 2) >= t.graph.len() {
        color.mix(t.background, 0.45)
    } else {
        color
    }
}
/// Growing fast enough to have raised an event.
fn hot(row: &AppRow) -> bool {
    !row.group && row.delta > HOT
}
/// Moving enough to be worth a number in the delta column.
fn moving(row: &AppRow) -> bool {
    !row.group && row.delta.abs() >= 0.1 * GIB
}
fn trend_color(t: &Theme, row: &AppRow) -> Color {
    if !moving(row) {
        t.muted
    } else if row.delta > 0. {
        t.warning
    } else {
        t.success
    }
}

/// The app the cursor is on, which outlives its row number.
#[derive(Default)]
pub struct Cursor {
    pub name: String,
    index: usize,
    order: Vec<String>,
}
/// Keep the cursor on the app it was put on. Rows trade places as apps grow,
/// and a cursor that stayed on a row number would inspect a different app each
/// time.
fn follow_app(cursor: &mut Cursor, p: &mut Pane, names: Vec<String>) {
    // Anything that moved the pane since the last frame was the user choosing.
    if p.selected != cursor.index {
        cursor.name = cursor
            .order
            .get(p.selected)
            .or_else(|| names.get(p.selected))
            .cloned()
            .unwrap_or_default();
    }
    let found = names.iter().position(|name| *name == cursor.name);
    if found.is_none() {
        cursor.name = names.first().cloned().unwrap_or_default();
    }
    cursor.index = found.unwrap_or(0);
    cursor.order = names;
    p.selected = cursor.index;
}

fn sparkline(tracker: &MemoryTracker, name: &str, time: f64) -> String {
    let step = TREND_SPAN / SPARK_WIDTH as f64;
    let values: Vec<f64> = (0..SPARK_WIDTH)
        .rev()
        .map(|i| tracker.bytes(name, time - i as f64 * step))
        .collect();
    let low = values.iter().copied().fold(f64::INFINITY, f64::min);
    let high = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    // A wiggle of a few MiB is noise, and stretching it to full height lies.
    let range = (high - low).max(0.05 * GIB);
    values
        .iter()
        .map(|v| SPARK[(((v - low) / range * 8.).floor() as usize).min(7)])
        .collect()
}

/// The whole machine as one bar: each app, "other", "system", then what is free.
fn draw_stack(surface: &Surface, rows: &[AppRow], total: f64, t: &Theme) {
    let w = surface.width();
    let apps: Vec<_> = rows.iter().filter(|row| !row.group).collect();
    let mut segments: Vec<(f64, Color)> = apps
        .iter()
        .take(SEGMENTS)
        .map(|row| {
            let color = if hot(row) { t.warning } else { app_color(t, row) };
            (row.bytes, color)
        })
        .collect();
    segments.push((apps.iter().skip(SEGMENTS).map(|r| r.bytes).sum(), t.border));
    let system = rows.iter().find(|row| row.group).map_or(0., |r| r.bytes);
    segments.push((system, t.muted));

    // Where each segment ends, in eighths of a column, which is as fine as a
    // terminal can draw an edge.
    let eighths = (w * 8) as f64;
    let mut sum = 0.;
    let ends: Vec<(usize, Color)> = segments
        .into_iter()
        .map(|(value, color)| {
            sum += value;
            let end = (sum / total.max(1.) * w as f64 * 8. + 0.5).floor();
            (end.min(eighths) as usize, color)
        })
        .collect();
    let color_at = |eighth: usize| {
        ends.iter()
            .find(|(end, _)| eighth < *end)
            .map_or(t.background, |(_, color)| *color)
    };
    for x in 0..w {
        let left = color_at(x * 8);
        let edge = (1..8)
            .find(|e| color_at(x * 8 + e) != left)
            .unwrap_or(8);
        let right = if edge == 8 {
            left
        } else {
            color_at(x * 8 + edge)
        };
        // Free memory: a dotted floor, so the bar's empty end still reads as bar.
        let free = edge == 8 && left == t.background;
        for y in 0..surface.height().min(2) {
            let (glyph, style) = if free {
                let dot = y == 1 && x % 2 == 0;
                (
                    if dot { '·' } else { ' ' },
                    Style::new().with_fg(t.muted),
                )
            } else {
                (EIGHTHS[edge], Style::new().with_fg(left).with_bg(right))
            };
            surface.glyph(x as isize, y as isize, glyph, &style);
        }
    }
    if surface.height() < 3 {
        return;
    }
    for (ratio, label, color) in [(HIGH, "high", t.warning), (CRIT, "crit", t.danger)] {
        let x = (ratio * w as f64 + 0.5).floor() as isize - 1;
        put(surface, x - 5, 2, label, t.muted);
        put(surface, x, 2, "▲", color);
    }
}
fn put(surface: &Surface, x: isize, y: isize, text: &str, color: Color) {
    surface.text(x, y, text, &TextOptions::new().fg(color));
}

/// Memory in use over the last `CHART_SPAN` seconds, amber and red past the marks.
fn draw_chart(surface: &Surface, tracker: &MemoryTracker, time: f64, t: &Theme) {
    let gutter = 5isize;
    let w = surface.width() as isize - gutter;
    let h = surface.height() as isize - 1;
    if w < 8 || h < 3 {
        return;
    }
    let units = h * 2;
    let level =
        |ratio: f64| ((ratio - CHART_FLOOR) / (1. - CHART_FLOOR) * units as f64).floor() as isize;
    let step = CHART_SPAN / w as f64;
    // Snapped to whole columns, so the curve scrolls rather than shimmering.
    let newest = (time / step).floor() * step;
    let mark = h - 1 - level(HIGH) / 2;
    for x in 0..w {
        let ratio = tracker.used(newest - (w - 1 - x) as f64 * step) / tracker.total.max(1.);
        let color = load_color(t, load_of(ratio));
        let fill = t.background.mix(color, 0.22);
        // Half-cells filled: the last of them is the line, the rest its shade.
        let top = level(ratio).clamp(1, units);
        for y in 0..h {
            let below = (h - 1 - y) * 2;
            let (glyph, style) = if below + 2 < top {
                ('█', Style::new().with_fg(fill))
            } else if below + 2 == top {
                ('▀', Style::new().with_fg(color).with_bg(fill))
            } else if below + 1 == top {
                ('▄', Style::new().with_fg(color))
            } else if y == mark && x % 2 == 0 {
                ('╌', Style::new().with_fg(t.muted))
            } else {
                continue;
            };
            surface.glyph(gutter + x, y, glyph, &style);
        }
    }
    put(surface, 0, 0, "100%", t.muted);
    put(surface, 0, mark, " 85%", t.muted);
    put(surface, 0, h - 1, " 20%", t.muted);
    put(surface, gutter, h, &format!("-{CHART_SPAN}s"), t.muted);
    put(surface, gutter + w - 3, h, "now", t.muted);
}

fn apps_panel<'a>(ui: &mut Container<'a>, s: &'a State, all: Vec<AppRow>, used: f64, size: &str) {
    let t = ui.theme().clone();
    let filter = s.filter.to_lowercase();
    let subtitle = if filter.is_empty() {
        format!("{} apps", all.iter().filter(|row| !row.group).count())
    } else {
        format!("filter: {}", s.filter)
    };
    let options = panel("Apps by memory", t.primary)
        .subtitle(subtitle)
        .size(size);
    ui.panel(options, move |p| {
        let rows: Vec<_> = all
            .into_iter()
            .filter(|row| row.name.to_lowercase().contains(&filter))
            .collect();
        let time = s.memory_now - LAG;
        let share = |row: &AppRow| row.bytes / used.max(1.);
        let largest = rows.iter().map(|row| row.bytes).fold(1., f64::max);
        let wide = p.width() >= 64;

        let mut panes = s.panes.borrow_mut();
        let list = panes.entry("memory.apps".into()).or_default();
        list.total = rows.len();
        let names = rows.iter().map(|row| row.name.clone()).collect();
        follow_app(&mut s.memory_cursor.borrow_mut(), list, names);
        let inspected = rows.get(list.selected).filter(|_| p.height() >= 12);
        let inspector = inspected.map_or(0, |row| if row.group { 3 } else { 4 });
        // Kept for the mouse, which counts rows from the first one showing. The
        // header is a row too.
        list.offset = resolve_offset(
            Some(list.offset),
            Some(list.selected),
            p.height().saturating_sub(inspector + 1),
            rows.len(),
            true,
        );

        let column = |title: &str, width: usize, right: bool| col("", title, width, 0, None, right).1;
        let mut columns = vec![
            column(" ", 1, false),
            col("", "App", 0, 8, None, false).1.width("1fr"),
        ];
        if wide {
            columns.push(column("", BAR_WIDTH, false));
        }
        columns.push(column("Used", 10, true));
        columns.push(column("Share", 5, true));
        if wide {
            columns.push(column(&format!("Last {TREND_SPAN}s"), SPARK_WIDTH, false));
        }
        columns.push(column("±GiB", 7, true));

        let cells = rows
            .iter()
            .map(|row| {
                let alert = |color| if hot(row) { t.warning } else { color };
                let name = if row.group { t.muted } else { t.foreground };
                let mut cells = vec![
                    ("■".to_string(), app_color(&t, row)),
                    (row.name.clone(), name),
                ];
                if wide {
                    let bar = (row.bytes / largest * BAR_WIDTH as f64 + 0.5).floor() as usize;
                    cells.push(("━".repeat(bar), alert(app_color(&t, row))));
                }
                cells.push((bytes(row.bytes, 2), alert(t.foreground)));
                cells.push((percent(share(row)), t.muted));
                if wide {
                    let spark = if row.group {
                        String::new()
                    } else {
                        sparkline(&s.memory, &row.name, time)
                    };
                    cells.push((spark, alert(t.muted)));
                }
                let delta = if moving(row) {
                    let arrow = if row.delta > 0. { "▲" } else { "▼" };
                    format!("{arrow} {}", signed_gib(row.delta))
                } else {
                    "·".into()
                };
                cells.push((delta, trend_color(&t, row)));
                let (text, colors): (Vec<_>, Vec<_>) = cells.into_iter().unzip();
                let mut out = TableRow::new(text);
                out.cell_colors = colors.into_iter().map(Some).collect();
                out
            })
            .collect();
        p.table(
            TableOptions {
                rows: cells,
                columns,
                selected: Some(list.selected),
                offset: Some(list.offset),
                follow_selection: true,
                scrollbar: true,
                ..Default::default()
            },
            "memory.apps",
        );

        let Some(app) = inspected else { return };
        p.divider(DividerOptions {
            label: Some("inspect".into()),
            ..Default::default()
        });
        let held = format!("{} · {} of used", bytes(app.bytes, 2), percent(share(app)));
        let heading = TextStyle::new().fg(t.foreground).bold();
        if app.group {
            p.styled_text(&format!("{} · {held}", app.name), heading);
            p.label("Not held by any one process: the kernel and its drivers.");
            return;
        }
        let many = app.processes > 1;
        let noun = if app.processes == 1 { "process" } else { "processes" };
        p.styled_text(
            &format!("{} · {} {noun} · {held}", app.name, app.processes),
            heading,
        );
        // One runaway process reads differently from two dozen ordinary ones.
        let runaway = many && app.largest / app.bytes.max(1.) > 0.45;
        let holder = if many {
            "one process holds"
        } else {
            "a single process ·"
        };
        p.styled_text(
            &format!("Largest   {holder} {}", bytes(app.largest, 2)),
            TextStyle::new().fg(if runaway { t.warning } else { t.muted }),
        );
        let trend = if moving(app) {
            let verb = if app.delta > 0. { "growing" } else { "shrinking" };
            let delta = signed_gib(app.delta);
            format!("Trend     {verb} · {delta} GiB in {TREND_SPAN} s")
        } else {
            "Trend     steady".into()
        };
        p.styled_text(&trend, TextStyle::new().fg(trend_color(&t, app)));
    });
}

fn events_panel<'a>(ui: &mut Container<'a>, s: &'a State, size: usize) {
    let t = ui.theme().clone();
    ui.panel(panel("Events", t.secondary).size(size), move |p| {
        let events = &s.memory.events;
        if events.is_empty() {
            p.label("All quiet.");
            return;
        }
        let mut panes = s.panes.borrow_mut();
        let log = panes.entry("memory.events".into()).or_default();
        log.log = true;
        log.total = events.len();
        log.move_by(0);
        let entries = events
            .iter()
            .map(|event| {
                // New lines type themselves in.
                let typed = ((s.memory_now - event.born) * 40.).floor().max(1.) as usize;
                LogEntry {
                    time: Some(event.clock.clone()),
                    message: event.text.chars().take(typed).collect(),
                    color: Some(match event.kind {
                        EventKind::Up => t.warning,
                        EventKind::Down => t.success,
                        EventKind::Load(load) => load_color(&t, load),
                    }),
                    ..Default::default()
                }
            })
            .collect();
        p.log(
            LogOptions {
                entries,
                from_end: Some(log.offset),
                scrollbar: true,
                ..Default::default()
            },
            "memory.events",
        );
    });
}

/// Which app is eating the memory, and which one is growing right now.
pub fn render<'a>(ui: &mut Container<'a>, s: &'a State) {
    let t = ui.theme().clone();
    let gap = s.panel_gap();
    let tracker = &s.memory;
    let time = s.memory_now - LAG;
    let used = tracker.used(time);
    let total = tracker.total;
    let ratio = used / total.max(1.);
    let load = load_of(ratio);
    let color = load_color(&t, load);
    let rows = tracker.rows(time);
    let top = match rows.first().filter(|row| !row.group) {
        Some(row) => format!("{} {}", row.name, percent(row.bytes / used.max(1.))),
        None => "-".into(),
    };
    // Blinks while there is something to look at.
    let lit = load == Load::Nominal || (s.memory_now * 2.).floor() % 2. == 0.;

    ui.row(Row::new().size(3usize).gap(gap), move |row| {
        row.panel(Panel::new().title("Used"), move |p| {
            p.styled_text(
                &format!("{} of {} GiB", fixed(used / GIB, 1), fixed(total / GIB, 0)),
                TextStyle::new().fg(t.foreground).bold(),
            );
        });
        row.panel(Panel::new().title("Free"), move |p| {
            p.styled_text(
                &format!("{} GiB", fixed((total - used).max(0.) / GIB, 1)),
                TextStyle::new().fg(t.accent),
            );
        });
        row.panel(panel("Load", color), move |p| {
            let dot = if lit { "●" } else { "○" };
            p.styled_text(
                &format!("{dot} {} {}", load.name().to_uppercase(), percent(ratio)),
                TextStyle::new().fg(color).bold(),
            );
        });
        row.panel(Panel::new().title("Top app"), move |p| {
            p.styled_text(&top, TextStyle::new().fg(t.primary));
        });
    });

    let stack = rows.clone();
    ui.panel(
        Panel::new()
            .title("In use, by app")
            .subtitle(bytes(total, 0))
            .size(5usize),
        move |p| {
            p.draw(move |surface| draw_stack(surface, &stack, total, &surface.theme));
        },
    );

    let height = ui.height();
    if ui.width() >= 110 {
        ui.row(Row::new().size("1fr").gap(gap), move |row| {
            apps_panel(row, s, rows, used, "1.7fr");
            row.column(
                Column::new().size("1fr").gap(gap).bordered(true),
                move |column| {
                    column.panel(
                        panel(format!("Last {CHART_SPAN} seconds"), color).size("1fr"),
                        move |p| {
                            p.draw(move |surface| {
                                draw_chart(surface, &s.memory, time, &surface.theme)
                            });
                        },
                    );
                    events_panel(column, s, if height >= 34 { 9 } else { 6 });
                },
            );
        });
        return;
    }
    apps_panel(ui, s, rows, used, "1fr");
    if height >= 24 {
        events_panel(ui, s, 6);
    }
}
