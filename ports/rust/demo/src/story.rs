//! The invented machine behind `--sim`, ported from
//! apps/demo/src/memory/story.ts: the night shift at a small observatory.
//!
//! `stacker` adds up photographs until there is hardly any memory left, just as
//! `aurora` opens. It saves its work and lets go. Then `moonphase` leaks, slowly
//! enough to miss, until it dies, and `archiver` tidies up at dawn.
use crate::memory::{AppReading, Memory, Reading};

/// Readings in one night; after the last it is dusk again.
pub const NIGHT: i64 = 240;
/// Readings already taken when the curtain goes up, so the picture is not blank.
pub const PRELUDE: i64 = 40;
/// The climax, which is what a single picture of the story should show.
pub const CLIMAX: i64 = 112;
/// How often the demo plays a reading. Each covers two seconds, so the night
/// passes four times too fast.
pub const PLAY_MS: u64 = 500;
const STEP_MS: i64 = 2000;
/// 22:15, when it gets properly dark.
const DUSK_MS: i64 = 80_100_000;
const TOTAL_MIB: i64 = 32_768;
/// The kernel and everything else that is not an app.
const SYSTEM_MIB: i64 = 2_300;

struct Part {
    name: &'static str,
    processes: i64,
    /// MiB each extra process shares with the first, which must not be counted
    /// again.
    shared: i64,
    script: Script,
}

/// (step, MiB) pairs. The size runs straight from one to the next; outside
/// them it is not running.
type Script = &'static [(i64, i64)];

const fn part(name: &'static str, processes: i64, shared: i64, script: Script) -> Part {
    Part { name, processes, shared, script }
}

const STACKER: Script =
    &[(0, 1300), (40, 1300), (104, 11400), (116, 11900), (126, 3000), (160, 1400), (239, 1300)];

const CAST: [Part; 13] = [
    part("stacker", 9, 40, STACKER),
    part("skycam", 1, 0, &[(0, 2900), (239, 2900)]),
    part("starmap", 3, 210, &[(0, 2600), (239, 2600)]),
    part("moonphase", 17, 90, &[(0, 2400), (60, 2600), (140, 3900), (184, 6200)]),
    part("moonphase", 4, 90, &[(192, 700), (214, 2400), (239, 2400)]),
    part("logbook", 48, 900, &[(0, 2200), (239, 2200)]),
    part("aurora", 4, 120, &[(82, 700), (90, 4300), (150, 4200), (205, 3600)]),
    part("archiver", 2, 10, &[(196, 200), (212, 2700), (232, 1500)]),
    part("nightradio", 1, 0, &[(0, 480), (239, 480)]),
    part("domekeeper", 1, 0, &[(0, 340), (239, 340)]),
    part("weathervane", 2, 12, &[(0, 210), (239, 210)]),
    part("shell", 6, 4, &[(0, 120), (239, 120)]),
    part("teatimer", 1, 0, &[(0, 64), (239, 64)]),
];

/// The size of a part at a step, in MiB, or nothing when it is not running.
fn scripted(script: Script, step: i64) -> Option<i64> {
    script.windows(2).find_map(|pair| {
        let ((from, before), (to, after)) = (pair[0], pair[1]);
        let running = (from..=to).contains(&step);
        running.then(|| before + (after - before) * (step - from) / (to - from))
    })
}

/// A wobble of up to one percent, because nothing real sits perfectly still.
fn wobble(mib: i64, step: i64, part: i64) -> i64 {
    mib * ((step * (5 + 2 * part)) % 9) / 800
}

fn play(part: &Part, index: i64, step: i64) -> Option<AppReading> {
    let base = scripted(part.script, step)?;
    // The camera fills a buffer and empties it, over and over.
    let buffer = if part.name == "skycam" { step % 24 * 20 } else { 0 };
    let mib = base + buffer + wobble(base, step, index);
    Some(AppReading {
        name: part.name.into(),
        kib: mib * 1024,
        processes: part.processes,
        resident: (mib + part.shared * (part.processes - 1)) * 1024,
    })
}

/// Reading number `step` of the story, which loops forever.
pub fn reading(step: i64) -> Reading {
    let playing = CAST.iter().zip(0..).filter_map(|(part, i)| play(part, i, step % NIGHT));
    let apps: Vec<AppReading> = playing.collect();
    let held: i64 = apps.iter().map(|app| app.kib).sum();
    Reading {
        at: DUSK_MS + step * STEP_MS,
        zone: 0,
        total_kib: TOTAL_MIB * 1024,
        used_kib: held + SYSTEM_MIB * 1024,
        apps,
    }
}

/// The story from the beginning: `steps` readings already in.
pub fn memory(steps: i64) -> Memory {
    let mut memory = Memory::default();
    for step in 0..steps {
        memory.observe(&reading(step));
    }
    memory
}
