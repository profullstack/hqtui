//! Which app is using the memory, and is it growing? Ported from
//! apps/demo/src/screens/memory.ts.
use crate::{
    dashboard::{item, kv},
    memory::{
        percent_of, size, span, time_of_day, App, Kind, LogLine, Memory, Stratum, LEVELS,
        LEVEL_WORDS,
    },
    model::State,
};
use hqtui::{
    buffer::{Attrs, Style},
    color::Color,
    layout::Size,
    prelude::*,
    richtext::{Span as Run, SpanLine},
    surface::{Surface, TextOptions},
    theme::Theme,
    unicode::Align,
    widgets::ScrollAreaOptions,
};

/// Eighths of a cell, for bars that grow to the right and for ones that grow up.
const RIGHTWARD: [&str; 8] = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
const UPWARD: [char; 9] = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const SHARE_WIDTH: usize = 10;
const LEAN_REACH: usize = 5;
const SPARK_WIDTH: usize = 16;
/// Readings to one column of a spark.
const SPARK_STRIDE: usize = 4;

pub fn render<'a>(ui: &mut Container<'a>, s: &'a State) {
    let tall = ui.height() >= 24;
    settle_pick(s);
    machine_panel(ui, s, tall);
    if tall && ui.width() >= 100 {
        wide_body(ui, s);
    } else {
        small_body(ui, s, tall);
    }
}

/// Settled before anything is drawn, because every panel shows which app it is.
fn settle_pick(s: &State) {
    let mut memory = s.memory.borrow_mut();
    let mut panes = s.panes.borrow_mut();
    let cursor = panes.entry("memory.apps".into()).or_default();
    cursor.total = memory.matching(&s.filter).len();
    cursor.selected = memory.follow_pick(&s.filter, cursor.selected);
}

/// History and the picked app above, the list and the log below.
fn wide_body<'a>(ui: &mut Container<'a>, s: &'a State) {
    let gap = s.panel_gap();
    let upper = (ui.height().saturating_sub(6) * 2 / 5).max(10);
    let log_width = (ui.width() * 2 / 5).clamp(44, 60);
    ui.row(Row::new().size(upper).gap(gap).bordered(true), move |row| {
        layers_panel(row, s, "1fr");
        picked_panel(row, s, 38);
    });
    ui.row(Row::new().size("1fr").gap(gap).bordered(true), move |row| {
        apps_panel(row, s);
        log_panel(row, s, log_width);
    });
}

/// Two columns: what there is on the left, what has been happening on the right.
fn small_body<'a>(ui: &mut Container<'a>, s: &'a State, tall: bool) {
    let gap = s.panel_gap();
    let right = ui.width() * 2 / 5;
    let upper = (ui.height().saturating_sub(5) / 2).max(5);
    ui.row(Row::new().size("1fr").gap(gap).bordered(true), move |row| {
        row.column(Column::new().size("1fr").bordered(true), move |column| {
            apps_panel(column, s);
            if tall {
                picked_panel(column, s, 9);
            }
        });
        row.column(Column::new().size(right).bordered(true), move |column| {
            layers_panel(column, s, upper);
            log_panel(column, s, "1fr");
        });
    });
}

// ---------------------------------------------------------------------- colors

fn level_color(t: &Theme, level: usize) -> Color {
    [t.success, t.accent, t.warning, t.danger][level]
}

/// Growing is the thing to worry about, so it is the warm color.
fn change_color(t: &Theme, memory: &Memory, app: &App) -> Color {
    match app.heading() {
        1 if app.change >= memory.big_step() => t.danger,
        1 => t.warning,
        -1 => t.success,
        _ => t.muted,
    }
}

/// The color an app has everywhere on the screen, or muted when it is too small
/// to have one.
fn app_color(t: &Theme, memory: &Memory, name: &str) -> Color {
    match memory.slots.iter().position(|owner| owner == name) {
        Some(slot) => t.graph[slot % t.graph.len()],
        None => t.muted,
    }
}

/// Everything that is not one of the colored apps.
fn rest_color(t: &Theme) -> Color {
    t.background.mix(t.muted, 0.45)
}

// --------------------------------------------------------------------- machine

fn machine_panel<'a>(ui: &mut Container<'a>, s: &'a State, tall: bool) {
    let t = ui.theme().clone();
    let memory = s.memory.borrow();
    let ready = memory.count > 0;
    let color = if ready { level_color(&t, memory.level) } else { t.muted };
    let mut panel = Panel::new().title("Memory").size(if tall { 6 } else { 5 });
    panel.subtitle = ready.then(|| LEVEL_WORDS[memory.level].into());
    panel.subtitle_color = Some(color);
    panel.border_color = Some(color);
    if !s.real {
        panel = panel.footer("an invented night at an observatory · r starts it over");
    }
    ui.panel(panel, move |p| {
        let (text, mood) = s.memory.borrow().headline();
        let mood = match mood {
            1 => t.warning,
            -1 => t.success,
            _ => t.foreground,
        };
        p.styled_text(&text, TextStyle::new().fg(mood).bold());
        p.sized(if tall { 2 } else { 1 }, move |c| {
            c.draw(move |surface| draw_ribbon(surface, &s.memory.borrow()));
        });
        p.sized(1, move |c| {
            c.draw(move |surface| draw_totals(surface, &s.memory.borrow()));
        });
    });
}

#[derive(Clone, Copy, PartialEq)]
enum Part {
    App,
    Rest,
    Free,
}

struct Segment<'a> {
    label: &'a str,
    kib: i64,
    color: Color,
    part: Part,
}

/// The whole machine, cut up: the colored apps, everything else, and what is
/// free.
fn segments<'a>(memory: &'a Memory, t: &Theme) -> Vec<Segment<'a>> {
    let colored = memory.apps.iter().filter(|app| memory.slots.contains(&app.name));
    let mut out: Vec<Segment> = colored
        .map(|app| Segment {
            label: &app.name,
            kib: app.kib,
            color: app_color(t, memory, &app.name),
            part: Part::App,
        })
        .collect();
    let held: i64 = out.iter().map(|segment| segment.kib).sum();
    let rest = (memory.used_kib - held).max(0);
    let free = (memory.total_kib - memory.used_kib).max(0);
    out.push(Segment { label: "the rest", kib: rest, color: rest_color(t), part: Part::Rest });
    out.push(Segment { label: "free", kib: free, color: t.background, part: Part::Free });
    out
}

fn draw_ribbon(s: &Surface, memory: &Memory) {
    if memory.count == 0 {
        return;
    }
    let parts = segments(memory, &s.theme);
    let whole = parts.iter().map(|part| part.kib).sum::<i64>().max(1);
    let edge = |before: i64| (before * s.width() as i64 / whole) as usize;
    let mut before = 0;
    for part in &parts {
        let x = edge(before);
        before += part.kib;
        draw_segment(s, part, x, edge(before) - x);
    }
}

fn draw_segment(s: &Surface, segment: &Segment, x: usize, width: usize) {
    let t = &s.theme;
    let x = x as isize;
    let fill = Style::new().with_bg(segment.color);
    if segment.part == Part::Free {
        s.fill_rect(x, 0, width, s.height(), &fill.with_fg(t.border), '·' as u32);
    } else {
        s.fill_rect(x, 0, width, s.height(), &fill, ' ' as u32);
    }
    // Too narrow for a few letters of the name is better left as plain color.
    if width < 6 {
        return;
    }
    let fg = match segment.part {
        Part::Free => t.muted,
        Part::Rest => t.foreground,
        Part::App => t.background,
    };
    let style = TextOptions::new().fg(fg).bg(segment.color).max_width(width - 2);
    s.text(x + 1, 0, segment.label, &style.clone().attrs(Attrs::BOLD));
    if s.height() > 1 {
        s.text(x + 1, 1, &size(segment.kib), &style.attrs(Attrs::NONE));
    }
}

fn draw_totals(s: &Surface, memory: &Memory) {
    if memory.count == 0 {
        return;
    }
    let t = &s.theme;
    let color = TextOptions::new().fg(level_color(t, memory.level));
    let full = format!("{}% full", memory.used_percent());
    let mut x = s.text(0, 0, &full, &color.clone().attrs(Attrs::BOLD));
    x += s.text(x as isize, 0, &format!(", {}", LEVEL_WORDS[memory.level]), &color);
    let totals = format!(
        "   {} used of {}, {} free",
        size(memory.used_kib),
        size(memory.total_kib),
        size((memory.total_kib - memory.used_kib).max(0))
    );
    x += s.text(x as isize, 0, &totals, &TextOptions::new().fg(t.foreground));
    let soon = memory.outlook();
    if !soon.is_empty() && x + soon.len() + 3 <= s.width() {
        let start = (s.width() - soon.len()) as isize;
        s.text(start, 0, &soon, &TextOptions::new().fg(t.warning));
    }
}

// ---------------------------------------------------------------------- layers

fn layers_panel<'a>(ui: &mut Container<'a>, s: &'a State, extent: impl Into<Size>) {
    let t = ui.theme().clone();
    let memory = s.memory.borrow();
    let mut panel = Panel::new().title("Layers").size(extent);
    if !memory.picked.is_empty() {
        panel = panel.subtitle(memory.picked.clone());
    }
    panel.subtitle_color = Some(app_color(&t, &memory, &memory.picked));
    panel.border_color = Some(t.primary);
    ui.panel(panel, move |p| {
        p.draw(move |surface| {
            draw_tight_line(surface);
            draw_layers(surface, &s.memory.borrow());
        });
    });
}

/// Where "tight" begins. The layers are drawn over it, so it shows until they
/// reach it.
fn draw_tight_line(s: &Surface) {
    let y = (s.height() as i64 * (1000 - LEVELS[1]) / 1000) as isize;
    let muted = Style::new().with_fg(s.theme.muted);
    for x in (0..s.width()).step_by(3) {
        s.glyph(x as isize, y, '·', &muted);
    }
    s.text(0, y, &format!("{} ", LEVEL_WORDS[2]), &muted.into());
}

/// One color for each slot and one for the rest. The picked app stays bright.
fn layer_colors(memory: &Memory, t: &Theme) -> Vec<Color> {
    let lit = memory.slots.iter().position(|owner| *owner == memory.picked);
    let slots = (0..memory.slots.len()).map(|i| {
        let full = t.graph[i % t.graph.len()];
        if lit.is_some() && lit != Some(i) {
            t.background.mix(full, 0.55)
        } else {
            full
        }
    });
    slots.chain([rest_color(t)]).collect()
}

/// Memory over time, like rock strata: one column to a reading, newest on the
/// right, and two pixels to a cell. The apps keep their place in the pile, so
/// one that grows is a layer that gets thicker.
fn draw_layers(s: &Surface, memory: &Memory) {
    let colors = layer_colors(memory, &s.theme);
    let shown = &memory.strata[memory.strata.len().saturating_sub(s.width())..];
    for (i, stratum) in shown.iter().enumerate() {
        let x = s.width() - shown.len() + i;
        let tops = layer_tops(stratum, s.height() as i64 * 2);
        let color = |pixel: usize| {
            let layer = tops.iter().position(|top| (pixel as i64) < *top)?;
            Some(colors[owned_layer(memory, stratum, layer)])
        };
        for y in 0..s.height() {
            let pixel = (s.height() - 1 - y) * 2;
            draw_pixel_pair(s, x as isize, y as isize, color(pixel + 1), color(pixel));
        }
    }
}

/// The pixel at which each layer ends, counting up from the floor.
fn layer_tops(stratum: &Stratum, height: i64) -> Vec<i64> {
    let filled = height.min(stratum.used_kib * height / stratum.total_kib);
    let held: i64 = stratum.bands.iter().sum();
    // Apps can hold file pages the machine counts as free, so they may add up
    // to more than is used.
    let whole = stratum.used_kib.max(held).max(1);
    let mut below = 0;
    let bands = stratum.bands.iter().map(|kib| {
        below += kib;
        below * filled / whole
    });
    bands.chain([filled]).collect()
}

/// A layer whose color has since gone to another app joins the rest, rather
/// than look like that app.
fn owned_layer(memory: &Memory, stratum: &Stratum, layer: usize) -> usize {
    match memory.slots.get(layer) {
        Some(owner) if !owner.is_empty() && *owner != stratum.owners[layer] => memory.slots.len(),
        _ => layer,
    }
}

/// A cell with a color in each half, either of which may be missing.
fn draw_pixel_pair(s: &Surface, x: isize, y: isize, upper: Option<Color>, lower: Option<Color>) {
    let Some(lower) = lower else { return };
    let Some(upper) = upper else {
        s.glyph(x, y, '▄', &Style::new().with_fg(lower).with_bg(s.theme.background));
        return;
    };
    let glyph = if upper == lower { '█' } else { '▀' };
    s.glyph(x, y, glyph, &Style::new().with_fg(upper).with_bg(lower));
}

// ------------------------------------------------------------------------ apps

fn apps_panel<'a>(ui: &mut Container<'a>, s: &'a State) {
    let t = ui.theme().clone();
    let subtitle = if s.filter.is_empty() {
        let memory = s.memory.borrow();
        let running: i64 = memory.apps.iter().map(|app| app.processes).sum();
        format!("{} apps, {running} processes", memory.apps.len())
    } else {
        format!("filter: {}", s.filter)
    };
    let mut panel = Panel::new().title("Apps").subtitle(subtitle).size("1fr");
    panel.border_color = Some(t.accent);
    ui.panel(panel, move |p| {
        let memory = s.memory.borrow();
        let apps = memory.matching(&s.filter);
        let mut panes = s.panes.borrow_mut();
        let cursor = panes.entry("memory.apps".into()).or_default();
        let capacity = p.height().saturating_sub(1);
        cursor.offset = window_start(cursor.offset, cursor.selected, capacity, apps.len());
        if apps.is_empty() {
            p.label(if s.filter.is_empty() {
                "Waiting for the first reading."
            } else {
                "No app has that in its name."
            });
            return;
        }
        let (columns, rows) = table(p.width(), &memory, &apps, &t);
        p.table(
            TableOptions {
                rows,
                columns,
                selected: Some(cursor.selected),
                offset: Some(cursor.offset),
                scrollbar: true,
                ..Default::default()
            },
            "memory.apps",
        );
    });
}

/// The first row on screen: as near to where it was as keeps the selection in
/// view.
fn window_start(offset: usize, selected: usize, capacity: usize, total: usize) -> usize {
    let capacity = capacity.max(1);
    let last = total.saturating_sub(capacity);
    let lowest = (selected + 1).saturating_sub(capacity);
    last.min(lowest.max(offset.min(selected)))
}

/// One column of the table, with every app's cell in it.
struct Cells {
    title: String,
    width: usize,
    align: Align,
    cells: Vec<(String, Option<Color>)>,
}

/// As many columns as there is room for. The name takes whatever the rest leave.
fn table(
    width: usize,
    memory: &Memory,
    apps: &[&App],
    t: &Theme,
) -> (Vec<TableColumn>, Vec<TableRow>) {
    let biggest = apps[0].kib;
    let furthest = apps.iter().map(|app| app.change.abs()).fold(1, i64::max);
    let column = |title: &str, width, align, cell: &dyn Fn(&App) -> (String, Option<Color>)| Cells {
        title: title.into(),
        width,
        align,
        cells: apps.iter().map(|app| cell(app)).collect(),
    };
    let color = |app: &App| Some(app_color(t, memory, &app.name));
    let moved = |app: &App| Some(change_color(t, memory, app));
    let mut columns = vec![
        column("", 1, Align::Left, &|app| ("█".into(), color(app))),
        column("App", 8, Align::Left, &|app| (app.name.clone(), None)),
        column("Procs", 5, Align::Right, &|app| (app.processes.to_string(), Some(t.muted))),
        column("Memory", 8, Align::Right, &|app| (size(app.kib), None)),
    ];
    if width >= 88 {
        columns.push(column("", SHARE_WIDTH, Align::Left, &|app| {
            (share_bar(app.kib, biggest), color(app))
        }));
    }
    let when = format!("in {}", span(memory.watched_ms()));
    columns.push(column(&when, 10, Align::Right, &|app| (change_text(app), moved(app))));
    if width >= 58 {
        columns.push(column(" less│more ", 11, Align::Left, &|app| {
            (lean_bar(app, furthest), moved(app))
        }));
    }
    if width >= 88 {
        columns.push(column("Lately", SPARK_WIDTH, Align::Left, &|app| {
            (spark(app, memory.count), color(app))
        }));
    }
    // Every column has a gap after it, and the scrollbar has the last cell.
    let taken = columns.iter().map(|column| column.width + 1).sum::<usize>() + 1;
    let others = taken - columns[1].width;
    columns[1].width = width.saturating_sub(others).max(4);

    let rows = (0..apps.len())
        .map(|i| {
            let mut row = TableRow::new(columns.iter().map(|column| column.cells[i].0.clone()));
            row.cell_colors = columns.iter().map(|column| column.cells[i].1).collect();
            row
        })
        .collect();
    let columns = columns
        .into_iter()
        .map(|column| TableColumn::new(column.title).width(column.width).align(column.align))
        .collect();
    (columns, rows)
}

fn share_bar(kib: i64, biggest: i64) -> String {
    let eighths = (kib * SHARE_WIDTH as i64 * 8 / biggest.max(1)) as usize;
    format!("{}{}", "█".repeat(eighths / 8), RIGHTWARD[eighths % 8])
}

fn change_text(app: &App) -> String {
    match app.heading() {
        0 => "steady".into(),
        way => format!("{} {}", if way > 0 { "▲" } else { "▼" }, size(app.change.abs())),
    }
}

/// A bar that leans right for growing and left for shrinking, the furthest
/// mover filling its side.
fn lean_bar(app: &App, furthest: i64) -> String {
    let way = app.heading();
    let reach = match way {
        0 => 0,
        _ => (app.change.abs() * LEAN_REACH as i64 / furthest).max(1) as usize,
    };
    let bar = "━".repeat(reach);
    if way < 0 {
        format!("{bar:>LEAN_REACH$}│")
    } else {
        format!("{:LEAN_REACH$}│{bar}", "")
    }
}

/// The lowest and highest values worth drawing. The lowest is never above three
/// quarters of the highest, or an app that is hardly moving would look as busy
/// as one that is.
fn limits(values: &[i64]) -> (i64, i64) {
    let highest = values.iter().copied().fold(1, i64::max);
    (values.iter().copied().fold(highest * 3 / 4, i64::min), highest)
}

fn spark(app: &App, count: usize) -> String {
    let sampled = sample_trail(&app.trail, count);
    let (lowest, highest) = limits(&sampled);
    let glyphs: String = sampled
        .iter()
        .map(|kib| UPWARD[1 + ((kib - lowest) * 7 / (highest - lowest)) as usize])
        .collect();
    format!("{glyphs:>SPARK_WIDTH$}")
}

/// The last value of each run of four readings. Runs are counted from the very
/// first reading, so a column does not change once it is drawn.
fn sample_trail(trail: &[i64], count: usize) -> Vec<i64> {
    let last = count.saturating_sub(1) / SPARK_STRIDE;
    let first = count - trail.len();
    let drawn = trail.iter().enumerate().filter(|(i, _)| {
        let nth = first + i;
        let on_screen = nth / SPARK_STRIDE + SPARK_WIDTH > last;
        on_screen && (i + 1 == trail.len() || nth % SPARK_STRIDE == SPARK_STRIDE - 1)
    });
    drawn.map(|(_, kib)| *kib).collect()
}

// ---------------------------------------------------------------------- picked

fn picked_app(memory: &Memory) -> Option<&App> {
    memory.apps.iter().find(|app| app.name == memory.picked)
}

fn picked_panel<'a>(ui: &mut Container<'a>, s: &'a State, extent: usize) {
    let t = ui.theme().clone();
    let memory = s.memory.borrow();
    let color = app_color(&t, &memory, &memory.picked);
    let mut panel = Panel::new().size(extent);
    panel.border_color = Some(t.secondary);
    if let Some(app) = picked_app(&memory) {
        let mood = ["shrinking", "steady", "growing"][(app.heading() + 1) as usize];
        panel = panel.title(app.name.clone()).subtitle(mood);
        panel.title_color = Some(color);
        panel.subtitle_color = Some(change_color(&t, &memory, app));
    } else {
        panel = panel.title("No app picked");
        panel.title_color = Some(t.muted);
    }
    ui.panel(panel, move |p| {
        let memory = s.memory.borrow();
        let Some(app) = picked_app(&memory) else {
            return;
        };
        kv(p, facts(&memory, app, &t), true);
        let trail = app.trail.clone();
        p.draw(move |surface| draw_hills(surface, &trail, color));
    });
}

fn facts(memory: &Memory, app: &App, t: &Theme) -> Vec<KeyValueRow> {
    let share = percent_of(app.kib, memory.total_kib);
    let when = format!("In {}", span(memory.watched_ms()));
    let range = format!("{} to {}", size(app.least), size(app.most));
    let mut rows = vec![
        item("Memory", format!("{}, {share}% of it all", size(app.kib)), t.foreground),
        item(&when, change_text(app), change_color(t, memory, app)),
        item("Range", range, t.foreground),
        item("Processes", app.processes.to_string(), t.foreground),
    ];
    let twice = app.resident - app.kib;
    if twice >= 1024 {
        rows.push(item("Shared", format!("{}, counted once", size(twice)), t.muted));
    }
    rows
}

/// An app's own history, one column to a reading, newest on the right.
fn draw_hills(s: &Surface, trail: &[i64], color: Color) {
    if s.is_empty() {
        return;
    }
    let values = &trail[trail.len().saturating_sub(s.width())..];
    let (lowest, highest) = limits(values);
    let style = Style::new().with_fg(color);
    let room = s.height() as i64 * 8 - 1;
    for (i, kib) in values.iter().enumerate() {
        let x = (s.width() - values.len() + i) as isize;
        let eighths = (1 + (kib - lowest) * room / (highest - lowest)) as usize;
        for up in 0..eighths.div_ceil(8) {
            let y = s.height() as isize - 1 - up as isize;
            s.glyph(x, y, UPWARD[(eighths - up * 8).min(8)], &style);
        }
    }
}

// ------------------------------------------------------------------------- log

fn log_panel<'a>(ui: &mut Container<'a>, s: &'a State, extent: impl Into<Size>) {
    let t = ui.theme().clone();
    let total = s.memory.borrow().log.len();
    let mut panel = Panel::new().title("Noticed").size(extent);
    panel.border_color = Some(t.warning);
    if total > 0 {
        panel = panel.subtitle(total.to_string());
    }
    ui.panel(panel, move |p| {
        let mut panes = s.panes.borrow_mut();
        let cursor = panes.entry("memory.log".into()).or_default();
        cursor.total = total;
        cursor.log = true;
        if total == 0 {
            p.label("Nothing worth a mention yet.");
            return;
        }
        // Newest at the bottom, the way a log reads.
        let mut options = ScrollAreaOptions::default().offset(cursor.offset).stick_to_end();
        options.lines = s.memory.borrow().log.iter().map(|line| log_line(line, &t)).collect();
        options.scrollbar = false;
        p.scroll_area(options, "memory.log");
    });
}

fn log_line(line: &LogLine, t: &Theme) -> SpanLine {
    let (glyph, color) = match line.kind {
        Kind::Up => ("▲", t.warning),
        Kind::Down => ("▼", t.success),
        Kind::Gone => ("×", t.accent),
        Kind::Tight => ("!", t.warning),
        Kind::Full => ("!", t.danger),
        Kind::Calm => ("✓", t.success),
    };
    let time = format!("{} ", time_of_day(line.at, line.zone));
    vec![
        Run::styled(time, Style::new().with_fg(t.muted)),
        Run::styled(format!("{glyph} {}", line.text), Style::new().with_fg(color)),
    ]
}
