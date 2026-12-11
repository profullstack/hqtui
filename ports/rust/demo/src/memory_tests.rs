//! The memory screen: against the reference's cells, and its model alone.
use super::*;
use crate::{
    apps::{group_apps, linux_name, linux_processes, parse_status, parse_zone, take_reading},
    memory::{percent_of, size, span, time_of_day, AppReading, Kind, Memory, Reading},
    tests::assert_cells,
};
use hqtui::testing::{render_collapsed_to_screen, RenderedScreen};
use serde_json::Value;

const MIB: i64 = 1024;
const GIB: i64 = 1024 * MIB;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../conformance/fixtures/demo-memory.json")).unwrap()
}
fn int(v: &Value) -> i64 {
    v.as_i64().unwrap()
}
fn recorded(v: &Value) -> Reading {
    Reading {
        at: int(&v["at"]),
        zone: int(&v["zone"]),
        total_kib: int(&v["totalKib"]),
        used_kib: int(&v["usedKib"]),
        apps: array(&v["apps"])
            .iter()
            .map(|app| AppReading {
                name: text(&app["name"]),
                kib: int(&app["kib"]),
                processes: int(&app["processes"]),
                resident: int(&app["resident"]),
            })
            .collect(),
    }
}
fn state(memory: Memory) -> State {
    let mut s = State::new(false, 1337);
    s.screen = MEMORY;
    s.memory = memory.into();
    s
}
fn frame(s: &State, width: usize, height: usize, theme: &str) -> RenderedScreen {
    // Two calls, because each helper infers its own closure lifetime.
    if s.collapse {
        render_collapsed_to_screen(width, height, theme, |ui| memory_screen::render(ui, s))
    } else {
        render_to_screen(width, height, theme, |ui| memory_screen::render(ui, s))
    }
}
/// One reading of a 16 GiB machine: seconds, GiB used, and MiB for each app.
fn feed(memory: &mut Memory, seconds: i64, used_gib: f64, apps: &[(&str, i64)]) {
    memory.observe(&Reading {
        at: seconds * 1000,
        zone: 0,
        total_kib: 16 * GIB,
        used_kib: (used_gib * GIB as f64).round() as i64,
        apps: apps
            .iter()
            .map(|(name, mib)| AppReading {
                name: name.to_string(),
                kib: mib * MIB,
                processes: 1,
                resident: mib * MIB,
            })
            .collect(),
    });
}
fn said(memory: &Memory) -> Vec<&str> {
    memory.log.iter().map(|line| line.text.as_str()).collect()
}

#[test]
fn memory_matches_typescript_cells() {
    let fixture = fixture();
    let trace: Vec<Reading> = array(&fixture["trace"]).iter().map(recorded).collect();
    let cases = array(&fixture["cases"]);
    assert!(!cases.is_empty());
    for case in cases {
        let readings = int(&case["readings"]) as usize;
        let mut memory = Memory::default();
        for reading in &trace[..readings] {
            memory.observe(reading);
        }
        memory.picked = text(&case["picked"]);
        let mut s = state(memory);
        s.real = !text(&case["source"]).starts_with("simulated");
        s.filter = text(&case["filter"]);
        s.collapse = case["collapsed"].as_bool().unwrap();
        let back = Pane { offset: int(&case["logBack"]) as usize, log: true, ..Default::default() };
        s.panes.borrow_mut().insert("memory.log".into(), back);
        let (w, h) = (int(&case["width"]) as usize, int(&case["height"]) as usize);
        let theme = text(&case["theme"]);
        let f = frame(&s, w, h, &theme);
        assert_cells(&f, case, &format!("memory {w}x{h}/{theme} after {readings}"));
    }
}
#[test]
fn the_story_is_the_recorded_trace() {
    for (step, entry) in (0..).zip(array(&fixture()["trace"])) {
        assert_eq!(story::reading(step), recorded(entry), "step {step}");
    }
}

// ----------------------------------------------------------------------- model

#[test]
fn apps_are_listed_biggest_first_and_ties_go_by_code_point() {
    let mut m = Memory::default();
    feed(&mut m, 0, 4., &[("b", 100), ("small", 10), ("\u{1F600}", 100), ("～", 100), ("a", 100)]);
    let names: Vec<&str> = m.apps.iter().map(|app| app.name.as_str()).collect();
    assert_eq!(names, ["a", "b", "～", "\u{1F600}", "small"]);
}
#[test]
fn growth_is_measured_over_the_last_minute() {
    let mut m = Memory::default();
    for t in (0..=200).step_by(10) {
        feed(&mut m, t, 4., &[("app", 1000 + t)]);
    }
    assert_eq!(m.apps[0].change, 60 * MIB);
    assert_eq!(m.apps[0].heading(), 1);
}
#[test]
fn a_long_climb_is_one_line_however_many_readings_it_takes() {
    let mut m = Memory::default();
    for t in (0..=100).step_by(2) {
        feed(&mut m, t, 4., &[("app", 1000 + t * 40)]);
    }
    assert_eq!(said(&m), ["app grew 3.9 GiB in 1m 40s, now 4.9 GiB"]);
}
#[test]
fn a_climb_is_still_told_right_after_the_log_drops_lines() {
    let mut m = Memory::default();
    // Every app below opens and quits, which fills the log past its limit.
    for t in 0..150 {
        let visitor = format!("visitor{t}");
        feed(&mut m, t, 4., &[("app", 1000 + t * 100), (&visitor, 2000)]);
    }
    assert_eq!(m.log.len(), 200);
    assert!(m.log.iter().all(|line| !line.text.starts_with("app ")));
    assert!(said(&m).contains(&"visitor149 opened, now 2.0 GiB"));
    assert!(said(&m).contains(&"visitor148 quit holding 2.0 GiB"));
}
#[test]
fn turning_round_is_noticed() {
    let mut m = Memory::default();
    for t in 0..=10 {
        feed(&mut m, t, 4., &[("app", 1000 + t * 100)]);
    }
    for t in 11..=20 {
        feed(&mut m, t, 4., &[("app", 2000 - (t - 10) * 150)]);
    }
    let kinds: Vec<Kind> = m.log.iter().map(|line| line.kind).collect();
    assert_eq!(kinds, [Kind::Up, Kind::Down]);
}
#[test]
fn getting_tight_and_recovering_is_logged_once_each_without_flicker() {
    let mut m = Memory::default();
    for (i, gib) in [8., 13.7, 13.5, 13.7, 13.5, 15.2, 14.9, 14., 12., 8.].into_iter().enumerate() {
        feed(&mut m, i as i64 * 2, gib, &[("app", 100)]);
    }
    let expected = [
        "Memory is tight, 86% used",
        "Memory is nearly full, 95% used",
        "Memory is easing, 88% used",
        "Memory has recovered, 75% used",
    ];
    assert_eq!(said(&m), expected);
}
#[test]
fn the_same_reading_twice_or_an_empty_one_changes_nothing() {
    let mut m = Memory::default();
    feed(&mut m, 0, 4., &[("app", 100)]);
    let before = m.clone();
    feed(&mut m, 0, 4., &[("app", 100)]);
    feed(&mut m, 2, 4., &[]);
    assert_eq!(m, before);
}
#[test]
fn the_outlook_only_speaks_up_when_memory_is_running_out() {
    let (mut m, mut calm) = (Memory::default(), Memory::default());
    for t in (0..=60).step_by(2) {
        feed(&mut m, t, 8. + t as f64 / 30., &[("app", 100)]);
        feed(&mut calm, t, 8., &[("app", 100)]);
    }
    assert_eq!(m.outlook(), "full in about 3m at this pace");
    assert_eq!(calm.outlook(), "");
}
#[test]
fn a_big_newcomer_takes_the_color_of_the_smallest_app_that_has_one() {
    let mut m = Memory::default();
    let mut apps = vec![("a", 600), ("b", 500), ("c", 400), ("d", 300), ("e", 200), ("f", 100)];
    feed(&mut m, 0, 4., &apps);
    apps.push(("new", 900));
    feed(&mut m, 2, 4., &apps);
    assert_eq!(m.slots, ["a", "b", "c", "d", "e", "new"]);
}
#[test]
fn sizes_times_and_percentages() {
    for (kib, expected) in [
        (0, "0 KiB"),
        (1023, "1023 KiB"),
        (312 * MIB, "312 MiB"),
        (GIB - 1, "1.0 GiB"),
        (1536 * GIB, "1.5 TiB"),
    ] {
        assert_eq!(size(kib), expected);
    }
    for (ms, expected) in [(59_999, "59s"), (60_000, "1m"), (3_723_000, "1h 2m")] {
        assert_eq!(span(ms), expected);
    }
    assert_eq!(time_of_day(3_600_000, -30), "00:30:00");
    assert_eq!(time_of_day(90_061_000, 0), "01:01:01");
    assert_eq!(percent_of(1, 200), 1);
    assert_eq!(percent_of(1, 0), 0);
}
#[test]
fn a_filter_hides_the_pick_without_forgetting_it_and_quitting_gives_it_up() {
    let mut m = Memory::default();
    feed(&mut m, 0, 4., &[("alpha", 300), ("beta", 200)]);
    m.follow_pick("", 0);
    m.follow_pick("BET", 0);
    assert_eq!(m.picked, "alpha");
    assert_eq!(m.follow_pick("", 0), 0);
    feed(&mut m, 2, 4., &[("beta", 200), ("gamma", 100)]);
    m.follow_pick("", 0);
    assert_eq!(m.picked, "beta");
}

// ---------------------------------------------------------------------- screen

#[test]
fn m_opens_the_last_screen_and_arrows_move_the_pick() {
    let mut s = State::new(false, 42);
    s.key("m", "m");
    assert_eq!(s.screen, SCREENS.len() - 1);
    s.memory = story::memory(60).into();
    frame(&s, 120, 40, "dark");
    assert_eq!(s.memory.borrow().picked, "stacker");
    s.key("down", "");
    frame(&s, 120, 40, "dark");
    assert_eq!(s.memory.borrow().picked, "skycam");
    // The list reorders, and the cursor goes with its app.
    s.memory.get_mut().observe(&story::reading(130));
    let before = s.panes.borrow()["memory.apps"].selected;
    frame(&s, 120, 40, "dark");
    assert_eq!(s.memory.borrow().picked, "skycam");
    assert_ne!(s.panes.borrow()["memory.apps"].selected, before);
}
#[test]
fn r_starts_the_story_over_on_its_own_screen_only() {
    let mut s = State::new(false, 42);
    for _ in 0..5 {
        s.play_story();
    }
    s.key("r", "r");
    assert_eq!(s.memory.borrow().count, 45);
    s.key("m", "m");
    s.key("r", "r");
    assert_eq!(s.memory.borrow().count, 40);
    let mut real = State::new(true, 42);
    real.key("m", "m");
    real.key("r", "r");
    real.play_story();
    assert_eq!(real.memory.borrow().count, 0, "nothing invented on a real machine");
    assert!(frame(&real, 120, 40, "dark").contains("Waiting for the first reading"));
}
#[test]
fn the_palette_goes_to_memory() {
    let mut s = State::new(false, 42);
    s.key("ctrl+k", "");
    s.key("m", "memory");
    s.key("enter", "");
    assert_eq!(s.screen, MEMORY);
}
#[test]
fn it_draws_at_every_size_in_both_border_modes() {
    let memories = [Memory::default(), story::memory(1), story::memory(112)];
    for memory in memories {
        let mut s = state(memory);
        for (w, h) in [(1, 1), (2, 2), (10, 4), (40, 12), (80, 16), (100, 24), (300, 60)] {
            for collapse in [false, true] {
                s.collapse = collapse;
                frame(&s, w, h, "dark");
            }
        }
    }
}

// ------------------------------------------------------------------- processes

#[test]
fn five_hundred_database_workers_are_not_five_hundred_databases() {
    let status = "Name:\tpostgres\nVmRSS:\t 8024000 kB\nRssAnon:\t 4000 kB\n\
        RssFile:\t 20000 kB\nRssShmem:\t 8000000 kB\n";
    let worker = parse_status(status, "postgres: worker\0").unwrap();
    let apps = group_apps(&vec![worker; 500]);
    let expected = AppReading {
        name: "postgres".into(),
        kib: 500 * 4000 + 20_000 + 8_000_000,
        processes: 500,
        resident: 500 * 8_024_000,
    };
    assert_eq!(apps, [expected]);
}
#[test]
fn processes_without_memory_and_old_kernels() {
    assert_eq!(parse_status("Name:\tkworker/0:1\nState:\tI (idle)\n", ""), None);
    let old = parse_status("Name:\tvim\nVmRSS:\t 900 kB\n", "vim\0").unwrap();
    assert_eq!((old.name.as_str(), old.own, old.file, old.shared), ("vim", 900, 0, 0));
    assert_eq!(take_reading(&[], 1024., 10., 0), None);
    assert_eq!(take_reading(&[old], 0., 0., 0), None);
}
#[test]
fn programs_are_named_by_what_was_run() {
    for (comm, cmdline, expected) in [
        ("chrome", "/opt/google/chrome/chrome --type=renderer --foo", "chrome"),
        ("postgres", "postgres: checkpointer ", "postgres"),
        ("nginx", "nginx: worker process\0", "nginx"),
        ("zsh", "-zsh\0", "zsh"),
        ("slack", "/proc/self/exe\0--type=utility\0", "slack"),
        ("Web Content", "Web\0", "Web Content"),
        ("bash", "", "bash"),
        ("next-server (v1", "next-server (v16.2.0)\0", "next-server"),
    ] {
        assert_eq!(linux_name(comm, cmdline), expected);
    }
}
#[test]
fn time_zones_are_minutes_east() {
    assert_eq!(parse_zone("+0530\n"), Some(330));
    assert_eq!(parse_zone("-0800\n"), Some(-480));
    assert_eq!(parse_zone("UTC"), None);
}
#[test]
fn real_readings_come_from_every_process() {
    if !cfg!(target_os = "linux") {
        return;
    }
    assert!(linux_processes().len() > 1);
    let mut collector = collect::Collector::new();
    collector.refresh();
    let reading = collector.reading.expect("a reading");
    assert!(reading.total_kib > reading.used_kib && reading.used_kib > 0);
    assert!(reading.apps.iter().all(|app| app.kib > 0 && app.kib <= app.resident));
}
