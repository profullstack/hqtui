//! ratatui side of benchmarks/README.md, the same workloads as hqtui.rs.
//!   ratatui-bench [iterations]   JSON lines
//!   ratatui-bench --show         print the scene as plain text
//!
//! Output path: ratatui's own CrosstermBackend writing into a Vec<u8>, the
//! same in-memory sink hqtui encodes into. Colors are Color::Rgb (truecolor).
use std::time::Instant;

use ratatui::backend::{Backend, CrosstermBackend};
use ratatui::buffer::Buffer;
use ratatui::layout::{Constraint, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::Line;
use ratatui::widgets::{Block, BorderType, Cell, Padding, Row, Table, Widget};
use ratatui::{Terminal, TerminalOptions, Viewport};

const WIDTH: u16 = 200;
const HEIGHT: u16 = 50;
const CELLS: usize = WIDTH as usize * HEIGHT as usize;

// hqtui's "dark" theme colors, so both libraries paint the same amount of
// color: background + foreground everywhere, border, title, muted bold header.
const BG: Color = Color::Rgb(0x05, 0x07, 0x0a);
const FG: Color = Color::Rgb(0xc6, 0xd0, 0xdb);
const BORDER: Color = Color::Rgb(0x24, 0x30, 0x40);
const TITLE: Color = Color::Rgb(0x7e, 0xe2, 0xff);
const MUTED: Color = Color::Rgb(0x5a, 0x6b, 0x7d);

fn base_rows() -> Vec<[String; 4]> {
    (0..60)
        .map(|i| {
            [
                (1000 + i).to_string(),
                format!("process-{i}"),
                format!("{:.1}", (i % 100) as f64 / 2.0),
                format!("{:.1}", (i % 40) as f64 / 3.0),
            ]
        })
        .collect()
}

fn scene(rows: &[[String; 4]]) -> Table<'_> {
    let right = |s: &str| Cell::from(Line::from(s.to_string()).right_aligned());
    let header = Row::new([right("PID"), Cell::from("Name"), right("CPU%"), right("MEM%")])
        .style(Style::new().fg(MUTED).add_modifier(Modifier::BOLD));
    let body = rows.iter().map(|r| {
        Row::new([
            Cell::from(Line::from(r[0].as_str()).right_aligned()),
            Cell::from(r[1].as_str()),
            Cell::from(Line::from(r[2].as_str()).right_aligned()),
            Cell::from(Line::from(r[3].as_str()).right_aligned()),
        ])
    });
    let block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(BORDER))
        .title("Processes")
        .title_style(Style::new().fg(TITLE).add_modifier(Modifier::BOLD))
        .padding(Padding::horizontal(1))
        .style(Style::new().fg(FG).bg(BG));
    Table::new(body, [Constraint::Length(8), Constraint::Fill(1), Constraint::Length(7), Constraint::Length(7)])
        .header(header)
        .block(block)
}

fn emit(workload: &str, n: usize, ns: f64, bytes: f64, note: &str) {
    println!(
        "{{\"language\":\"rust\",\"library\":\"ratatui\",\"library_version\":\"{}\",\"runtime\":\"{}\",\"workload\":\"{}\",\"width\":{},\"height\":{},\"iterations\":{},\"ns_per_frame\":{:.1},\"bytes_per_frame\":{:.1},\"note\":\"{}\"}}",
        env!("BENCH_RATATUI_VERSION"),
        env!("BENCH_RUSTC"),
        workload,
        WIDTH,
        HEIGHT,
        n,
        ns,
        bytes,
        note.replace('\\', "\\\\").replace('"', "\\\"")
    );
}

/// Every cell of `buffer`, in the (x, y, cell) form Backend::draw takes.
fn all_cells(buffer: &Buffer) -> impl Iterator<Item = (u16, u16, &ratatui::buffer::Cell)> {
    buffer.content.iter().enumerate().map(move |(i, c)| {
        let (x, y) = buffer.pos_of(i);
        (x, y, c)
    })
}

fn main() {
    let area = Rect::new(0, 0, WIDTH, HEIGHT);
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--show") {
        let mut buf = Buffer::empty(area);
        scene(&base_rows()).render(area, &mut buf);
        for y in 0..HEIGHT {
            let line: String = (0..WIDTH).map(|x| buf[(x, y)].symbol()).collect();
            println!("{}", line.trim_end());
        }
        return;
    }
    let iterations: i64 = args.first().map(|s| s.parse().expect("iterations must be an integer")).unwrap_or(2000);
    assert!(iterations >= 100, "iterations must be an integer >= 100");
    let scene_iterations = (iterations / 4).max(100);

    for (name, count, sparse) in [("unchanged", 0usize, false), ("sparse", 100, true), ("full", CELLS, false)] {
        let mut prev = Buffer::empty(area);
        let mut next = Buffer::empty(area);
        let mut backend = CrosstermBackend::new(Vec::<u8>::with_capacity(1 << 20));
        let fg = Color::Rgb(88, 166, 255);
        let bg = Color::Rgb(5, 7, 10);
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..iterations {
            if tick == 0 {
                start = Instant::now();
            }
            for i in 0..count {
                let pos = if sparse { i * 97 % CELLS } else { i };
                let ch = (b'A' + (((tick + 100) as usize + i) % 26) as u8) as char;
                next[((pos % WIDTH as usize) as u16, (pos / WIDTH as usize) as u16)]
                    .set_char(ch)
                    .set_fg(fg)
                    .set_bg(bg);
            }
            backend.writer_mut().clear();
            if tick == -100 {
                backend.draw(all_cells(&next)).unwrap();
            } else {
                backend.draw(prev.diff(&next).into_iter()).unwrap();
            }
            Backend::flush(&mut backend).unwrap();
            if tick >= 0 {
                bytes += backend.writer().len();
            }
            prev.content.clone_from_slice(&next.content);
        }
        let ns = start.elapsed().as_nanos() as f64 / iterations as f64;
        let note = if count == 0 {
            "Buffer::diff + CrosstermBackend::draw; draw always ends with fg/bg/underline/attribute resets, even with nothing to draw"
        } else {
            "Buffer::diff + CrosstermBackend::draw"
        };
        emit(&format!("core.{name}"), iterations as usize, ns, bytes as f64 / iterations as f64, note);
    }

    {
        let rows = base_rows();
        let mut backend = CrosstermBackend::new(Vec::<u8>::with_capacity(1 << 20));
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..scene_iterations {
            if tick == 0 {
                start = Instant::now();
            }
            let mut buf = Buffer::empty(area);
            scene(&rows).render(area, &mut buf);
            backend.writer_mut().clear();
            backend.draw(all_cells(&buf)).unwrap();
            Backend::flush(&mut backend).unwrap();
            if tick >= 0 {
                bytes += backend.writer().len();
            }
        }
        let ns = start.elapsed().as_nanos() as f64 / scene_iterations as f64;
        emit(
            "scene.full",
            scene_iterations as usize,
            ns,
            bytes as f64 / scene_iterations as f64,
            "Table in a bordered Block rendered into a fresh Buffer, every cell drawn through CrosstermBackend",
        );
    }
    {
        let mut rows = base_rows();
        let backend = CrosstermBackend::new(Vec::<u8>::with_capacity(1 << 20));
        // A fixed viewport: Fullscreen would ask the (absent) terminal for its size.
        let mut terminal = Terminal::with_options(backend, TerminalOptions { viewport: Viewport::Fixed(area) }).unwrap();
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..scene_iterations {
            if tick == 0 {
                start = Instant::now();
            }
            let t = (tick + 100) as usize;
            rows[t % 60][2] = format!("{:.1}", ((t * 7) % 1000) as f64 / 10.0);
            terminal.backend_mut().writer_mut().clear();
            terminal.draw(|frame| frame.render_widget(scene(&rows), frame.area())).unwrap();
            if tick >= 0 {
                bytes += terminal.backend().writer().len();
            }
        }
        let ns = start.elapsed().as_nanos() as f64 / scene_iterations as f64;
        emit(
            "scene.update",
            scene_iterations as usize,
            ns,
            bytes as f64 / scene_iterations as f64,
            "Terminal::draw (double-buffered diff) on a Vec<u8> CrosstermBackend; includes the cursor-hide Terminal emits every frame",
        );
    }
}
