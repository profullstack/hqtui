//! hqtui (ports/rust) side of benchmarks/README.md. Mirrors benchmarks/typescript/hqtui.ts.
//!   hqtui-bench [iterations]   JSON lines
//!   hqtui-bench --show         print the scene as plain text
use std::time::Instant;

use hqtui::testing::render_to_screen;
use hqtui::widgets::{TableColumn, TableOptions, TableRow};
use hqtui::{Align, Color, ColorDepth, Encoder, EncoderOptions, FrameBuffer, Panel, Style};

const WIDTH: usize = 200;
const HEIGHT: usize = 50;
const CELLS: usize = WIDTH * HEIGHT;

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

fn render(rows: &[[String; 4]]) -> hqtui::testing::RenderedScreen {
    // The table takes owned, already-formatted cells, so building the widget
    // tree each frame includes copying the row strings into it.
    let table_rows: Vec<TableRow> = rows.iter().map(|r| TableRow::new(r.iter().cloned())).collect();
    render_to_screen(WIDTH, HEIGHT, "dark", move |ui| {
        ui.panel(Panel::new().title("Processes"), move |p| {
            p.table(
                TableOptions {
                    rows: table_rows,
                    columns: vec![
                        TableColumn::new("PID").width(8).align(Align::Right),
                        TableColumn::new("Name"),
                        TableColumn::new("CPU%").width(7).align(Align::Right),
                        TableColumn::new("MEM%").width(7).align(Align::Right),
                    ],
                    ..Default::default()
                },
                "",
            );
        });
    })
}

fn truecolor() -> Encoder {
    Encoder::new(EncoderOptions { colors: Some(ColorDepth::TrueColor), monochrome: false })
}

fn emit(workload: &str, n: usize, ns: f64, bytes: f64, note: &str) {
    println!(
        "{{\"language\":\"rust\",\"library\":\"hqtui\",\"library_version\":\"{}\",\"runtime\":\"{}\",\"workload\":\"{}\",\"width\":{},\"height\":{},\"iterations\":{},\"ns_per_frame\":{:.1},\"bytes_per_frame\":{:.1},\"note\":\"{}\"}}",
        env!("BENCH_HQTUI_VERSION"),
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

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--show") {
        println!("{}", render(&base_rows()).text());
        return;
    }
    let iterations: i64 = args.first().map(|s| s.parse().expect("iterations must be an integer")).unwrap_or(2000);
    assert!(iterations >= 100, "iterations must be an integer >= 100");
    let scene_iterations = (iterations / 4).max(100);

    for (name, count, sparse) in [("unchanged", 0usize, false), ("sparse", 100, true), ("full", CELLS, false)] {
        let mut a = FrameBuffer::new(WIDTH, HEIGHT);
        let mut b = FrameBuffer::new(WIDTH, HEIGHT);
        let mut encoder = truecolor();
        let style = Style::new().with_fg(Color::rgb(88, 166, 255)).with_bg(Color::rgb(5, 7, 10)).with_attrs(hqtui::Attrs::NONE);
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..iterations {
            if tick == 0 {
                start = Instant::now();
            }
            for i in 0..count {
                let pos = if sparse { i * 97 % CELLS } else { i };
                let cp = 65 + ((tick + 100) as usize + i) as u32 % 26;
                b.set_cell((pos % WIDTH) as isize, (pos / WIDTH) as isize, cp, &style);
            }
            let out = encoder.encode(&a, &b, tick == -100);
            if tick >= 0 {
                bytes += out.output.len();
            }
            a.copy_from(&b);
        }
        let ns = start.elapsed().as_nanos() as f64 / iterations as f64;
        emit(&format!("core.{name}"), iterations as usize, ns, bytes as f64 / iterations as f64, "");
    }

    {
        let blank = FrameBuffer::new(WIDTH, HEIGHT);
        let rows = base_rows();
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..scene_iterations {
            if tick == 0 {
                start = Instant::now();
            }
            let screen = render(&rows);
            let out = truecolor().encode(&blank, &screen.buffer, true);
            if tick >= 0 {
                bytes += out.output.len();
            }
        }
        let ns = start.elapsed().as_nanos() as f64 / scene_iterations as f64;
        emit("scene.full", scene_iterations as usize, ns, bytes as f64 / scene_iterations as f64, "");
    }
    {
        let mut rows = base_rows();
        let mut encoder = truecolor();
        let mut prev = FrameBuffer::new(WIDTH, HEIGHT);
        let mut bytes = 0usize;
        let mut start = Instant::now();
        for tick in -100i64..scene_iterations {
            if tick == 0 {
                start = Instant::now();
            }
            let t = (tick + 100) as usize;
            rows[t % 60][2] = format!("{:.1}", ((t * 7) % 1000) as f64 / 10.0);
            let next = render(&rows).buffer;
            let out = encoder.encode(&prev, &next, tick == -100);
            if tick >= 0 {
                bytes += out.output.len();
            }
            prev = next;
        }
        let ns = start.elapsed().as_nanos() as f64 / scene_iterations as f64;
        emit("scene.update", scene_iterations as usize, ns, bytes as f64 / scene_iterations as f64, "");
    }
}
