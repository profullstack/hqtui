use super::*;
use hqtui::testing::render_collapsed_to_screen;
use serde_json::json;

/// One screen by name, so both render helpers can share the dispatch.
fn draw_reference_screen<'a>(ui: &mut Container<'a>, screen: &str, s: &'a State) {
    match screen {
        "dashboard" => dashboard::render(ui, s),
        "graphics" => showcase::graphics(ui, s),
        "themes" => showcase::themes(ui, s),
        "input" => showcase::input(ui, s),
        "stress" => showcase::stress(ui, s),
        "traffic" => telemetry::traffic(ui, s),
        "sessions" => telemetry::sessions(ui, s),
        "network" => telemetry::network(ui, s),
        "services" => telemetry::services(ui, s),
        "components" => components::render(ui, s),
        "memory" => memory_screen::render(ui, s),
        _ => panic!("unknown reference screen"),
    }
}

/// Every cell of every row, against the row hashes the reference recorded.
fn assert_cells(f: &hqtui::testing::RenderedScreen, case: &serde_json::Value, name: &str) {
    let mut mismatch = Vec::new();
    for y in 0..f.height {
        let mut hash = 2166136261u32;
        for x in 0..f.width {
            let c = f.cell(x, y);
            for b in c
                .char
                .bytes()
                .chain(std::iter::once(0))
                .chain(c.fg.raw().to_le_bytes())
                .chain(c.bg.raw().to_le_bytes())
                .chain((c.attrs.bits() as u32).to_le_bytes())
            {
                hash = (hash ^ b as u32).wrapping_mul(16777619);
            }
        }
        if hash as u64 != case["hashes"][y].as_u64().unwrap() {
            mismatch.push(y);
        }
    }
    if !mismatch.is_empty() {
        let expected = case["text"].as_str().unwrap().lines().collect::<Vec<_>>();
        for &y in &mismatch {
            eprintln!(
                "row {y}\nTS: {}\nRS: {}",
                expected.get(y).unwrap_or(&""),
                f.line(y)
            );
        }
    }
    assert!(
        mismatch.is_empty(),
        "{name}: {} differing rows",
        mismatch.len()
    );
}

#[test]
fn screens_match_typescript_cells() {
    let cases: serde_json::Value = serde_json::from_str(include_str!("../../../conformance/fixtures/demo-parity.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let (w, h) = (
            case["width"].as_u64().unwrap() as usize,
            case["height"].as_u64().unwrap() as usize,
        );
        let theme = case["theme"].as_str().unwrap();
        let mut s = State::new(false, 1337);
        s.sample = model::sample(false);
        s.theme = THEMES.iter().position(|v| *v == theme).unwrap();
        s.collapse = case["collapsed"].as_bool().unwrap_or(false);
        let screen = case["screen"].as_str().unwrap();
        // Two calls rather than one on a stored function: each render helper
        // infers its own closure lifetime, and binding either to a variable
        // makes the signature not general enough.
        let f = if s.collapse {
            render_collapsed_to_screen(w, h, theme, |ui| draw_reference_screen(ui, screen, &s))
        } else {
            render_to_screen(w, h, theme, |ui| draw_reference_screen(ui, screen, &s))
        };
        assert_cells(&f, case, &format!("{screen} {w}x{h}/{theme}"));
    }
}

fn memory_fixture() -> serde_json::Value {
    serde_json::from_str(include_str!(
        "../../../conformance/fixtures/demo-memory.json"
    ))
    .unwrap()
}
fn snapshot(v: &serde_json::Value) -> memory::MemorySnapshot {
    memory::MemorySnapshot {
        total: model::n(&v["total"]),
        used: model::n(&v["used"]),
        apps: model::array(&v["apps"])
            .iter()
            .map(|app| memory::AppMemory {
                name: model::text(&app["name"]),
                bytes: model::n(&app["bytes"]),
                processes: model::n(&app["processes"]) as usize,
                largest: model::n(&app["largest"]),
            })
            .collect(),
    }
}

/// The screen draws a history, so its cases share a recorded trace.
#[test]
fn memory_matches_typescript_cells() {
    let fixture = memory_fixture();
    let cases = model::array(&fixture["cases"]);
    assert_eq!(cases.len(), 28);
    for case in cases {
        let (w, h) = (
            case["width"].as_u64().unwrap() as usize,
            case["height"].as_u64().unwrap() as usize,
        );
        let theme = case["theme"].as_str().unwrap();
        let mut s = State::new(false, 1337);
        s.sample = model::sample(false);
        s.screen = MEMORY;
        s.theme = THEMES.iter().position(|v| *v == theme).unwrap();
        s.collapse = case["collapsed"].as_bool().unwrap();
        s.memory_now = model::n(&case["now"]);
        for entry in model::array(&fixture["trace"]) {
            let time = model::n(&entry["time"]);
            if time <= s.memory_now {
                s.memory
                    .record(time, &snapshot(entry), entry["clock"].as_str().unwrap());
            }
        }
        let f = if s.collapse {
            render_collapsed_to_screen(w, h, theme, |ui| draw_reference_screen(ui, "memory", &s))
        } else {
            render_to_screen(w, h, theme, |ui| draw_reference_screen(ui, "memory", &s))
        };
        let name = format!("memory {w}x{h}/{theme} at {}s", s.memory_now);
        assert_cells(&f, case, &name);
    }
}
#[test]
fn memory_scenario_is_the_recorded_trace() {
    for entry in model::array(&memory_fixture()["trace"]) {
        let ours = memory::scenario(model::n(&entry["time"]));
        let theirs = snapshot(entry);
        assert_eq!(ours.apps, theirs.apps);
        assert_eq!((ours.total, ours.used), (theirs.total, theirs.used));
    }
}
#[test]
fn memory_cursor_stays_on_its_app() {
    let mut s = State::new(false, 42);
    s.key("m", "m");
    assert_eq!(SCREENS[s.screen], "memory");
    let draw = |s: &State| render_to_screen(150, 40, "dark", |ui| memory_screen::render(ui, s));
    s.memory = memory::scenario_tracker(1., 0.5);
    s.memory_now = 1.;
    draw(&s);
    for _ in 0..8 {
        s.key("down", "");
    }
    draw(&s);
    assert_eq!(s.memory_cursor.borrow().name, "node");
    s.memory = memory::scenario_tracker(22., 0.5);
    s.memory_now = 22.;
    assert!(draw(&s).contains("node · 4 processes"));
    assert_ne!(s.panes.borrow()["memory.apps"].selected, 8);
}
#[test]
fn memory_keys() {
    let mut s = State::new(false, 42);
    s.key("r", "r");
    assert!(!s.replay, "nothing to replay on another screen");
    s.key("ctrl+k", "");
    s.key("g", "go to mem");
    s.key("enter", "");
    assert_eq!(s.screen, MEMORY);
    s.key("r", "r");
    assert!(s.replay);
    s.key("tab", "");
    assert_eq!(s.screen, 0);
    let mut real = State::new(true, 42);
    real.screen = MEMORY;
    real.key("r", "r");
    assert!(!real.replay);
}
#[test]
fn memory_groups_real_processes() {
    if !cfg!(target_os = "linux") {
        return;
    }
    let mut collector = collect::Collector::new();
    collector.refresh();
    let memory = collector.memory();
    assert!(!memory.apps.is_empty());
    assert!(memory.total > 0. && memory.used > 0.);
    assert!(memory
        .apps
        .iter()
        .all(|app| app.bytes > 0. && app.largest <= app.bytes));
}
#[test]
fn decimals_round_like_the_reference() {
    for (v, digits, expected) in [
        (0.25, 1, "0.3"),
        (0.15, 1, "0.1"),
        (1.125, 2, "1.13"),
        (1.005, 2, "1.00"),
        (18.5, 0, "19"),
        (0., 1, "0.0"),
    ] {
        assert_eq!(dashboard::fixed(v, digits), expected);
    }
}

#[test]
fn all_screens_themes_and_sizes() {
    let mut state = State::new(false, 1337);
    for (screen, name) in SCREENS.iter().enumerate() {
        for (theme, theme_name) in THEMES.iter().enumerate() {
            state.screen = screen;
            state.theme = theme;
            let frame = render_to_screen(120, 40, theme_name, |ui| view::render(ui, &state));
            assert!(frame.contains("hqtui"), "{name}/{theme_name}");
            let title = [
                "CPU Overview",
                "Protocols",
                "Active Sessions",
                "Connections",
                "Filesystems",
                "Buttons & Inputs",
                "Braille (2×4",
                "Theme ",
                "Last Events",
                "Full-screen churn",
                "Apps by memory",
            ][screen];
            assert!(
                frame.contains(title),
                "{name}/{theme_name}: missing {title}"
            );
        }
        for (width, height) in [(1, 1), (20, 5), (40, 12), (80, 24), (160, 55)] {
            state.screen = screen;
            let frame = render_to_screen(width, height, "dark", |ui| view::render(ui, &state));
            assert_eq!((frame.width, frame.height), (width, height));
        }
    }
}
#[test]
fn deterministic_and_bounded() {
    let mut a = State::new(false, 42);
    let b = State::new(false, 42);
    let c = State::new(false, 43);
    assert_eq!(a.sample, b.sample);
    assert_ne!(a.sample, c.sample);
    for _ in 0..500 {
        a.simulate()
    }
    assert!(array(&a.sample["cpu"]["history"]).len() <= 240);
}
#[test]
fn overlay_priority() {
    let mut s = State::new(false, 42);
    s.key("f3", "");
    assert!(!s.key("q", "q"));
    assert_eq!(s.filter, "q");
    s.key("escape", "");
    s.key("ctrl+k", "");
    s.key("t", "themes");
    s.key("enter", "");
    assert_eq!(s.screen, 7);
    s.key("f1", "");
    assert!(!s.key("q", "q"));
    assert!(s.key("q", "q"));
}
#[test]
fn input_and_pause() {
    let mut s = State::new(false, 42);
    s.screen = 8;
    s.key("e", "e");
    s.key("q", "q");
    s.key("1", "1");
    assert_eq!(s.input, "q1");
    assert_eq!(s.screen, 8);
    s.key("escape", "");
    s.key("space", " ");
    assert!(s.paused);
}
#[test]
fn independent_panes() {
    let s = State::new(false, 42);
    let frame = render_to_screen(160, 55, "dark", |ui| view::render(ui, &s));
    let mut panes = s.panes.borrow_mut();
    panes.get_mut("dashboard.processes").unwrap().move_by(20);
    assert_eq!(panes["dashboard.logs"].selected, 0);
    assert!(frame.regions.iter().any(|r| r.id == "dashboard.logs"));
}
#[test]
fn invalid_options() {
    for args in [
        vec!["--fps", "0"],
        vec!["--interval", "NaN"],
        vec!["--width", "99999"],
        vec!["--seed", "-1"],
        vec!["--ticks", "-1"],
        vec!["--theme", "wrong"],
        vec!["--sim", "--real"],
    ] {
        assert!(
            options(args.iter().map(|s| s.to_string()).collect()).is_err(),
            "{args:?}"
        );
    }
}
#[test]
fn real_is_never_seeded() {
    let s = State::new(true, 42);
    assert_eq!(s.sample["processes"], json!([]));
    assert_eq!(s.sample["telemetry"]["sessions"], json!([]));
}
#[test]
fn real_collector_wires_available_sensors_into_dashboard() {
    if !cfg!(target_os = "linux") {
        return;
    }
    let mut collector = collect::Collector::new();
    collector.refresh();
    assert_eq!(
        collector.sample["telemetry"]["states"]["total"]
            .as_u64()
            .unwrap() as usize,
        model::array(&collector.sample["processes"]).len()
    );
    let mut state = State::new(true, 42);
    state.sample = collector.sample;
    let frame = render_to_screen(200, 60, "dark", |ui| dashboard::render(ui, &state));
    for sensor in model::array(&state.sample["sensors"]).iter().take(4) {
        assert!(frame.contains(sensor["label"].as_str().unwrap()));
        assert!(frame.contains(sensor["value"].as_str().unwrap()));
    }
    if collect::read("/proc/cpuinfo")
        .lines()
        .any(|l| l.starts_with("cpu MHz"))
    {
        assert!(
            !model::array(&state.sample["sensors"]).is_empty(),
            "CPU clocks are available but Sensors is empty"
        );
    }
}
#[test]
fn counter_resets() {
    assert_eq!(collect::rate(100., Some(50.), 2.), 25.);
    assert_eq!(collect::rate(10., Some(50.), 1.), 0.);
    assert_eq!(collect::rate(100., None, 1.), 0.);
    assert_eq!(collect::rate(100., Some(0.), 0.), 0.);
}
#[test]
fn command_deadline_and_output_cap() {
    if cfg!(unix) {
        assert!(collect::command(&["sleep", "2"]).is_none());
        assert_eq!(collect::command(&["printf", "ok"]).as_deref(), Some("ok"));
    }
}
