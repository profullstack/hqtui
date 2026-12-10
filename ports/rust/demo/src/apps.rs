//! Memory by app, from every process on the machine, ported from
//! apps/demo/src/system/apps.ts. Only its Linux half: this port collects
//! nowhere else. The parsing is separate from the reading, so it can be tested.
use crate::{
    collect::read,
    memory::{AppReading, Reading},
};
use std::{
    collections::BTreeMap,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

/// One process.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcessMemory {
    pub name: String,
    /// KiB nobody else has.
    pub own: i64,
    /// KiB mapped from files, which other processes of the program usually map
    /// too.
    pub file: i64,
    /// KiB of shared memory, such as a database's buffers.
    pub shared: i64,
}

/// Add processes up into apps. Resident size counts a shared page once for each
/// process that maps it, so fifty database workers look like fifty databases.
/// Within an app, shared pages count once: as many as the process with the most.
pub fn group_apps(processes: &[ProcessMemory]) -> Vec<AppReading> {
    let mut groups: BTreeMap<&str, Vec<&ProcessMemory>> = BTreeMap::new();
    for process in processes {
        groups.entry(&process.name).or_default().push(process);
    }
    groups
        .into_iter()
        .map(|(name, group)| {
            let own: i64 = group.iter().map(|p| p.own).sum();
            let file = group.iter().map(|p| p.file).fold(0, i64::max);
            let shared = group.iter().map(|p| p.shared).fold(0, i64::max);
            AppReading {
                name: name.into(),
                kib: own + file + shared,
                processes: group.len() as i64,
                resident: group.iter().map(|p| p.own + p.file + p.shared).sum(),
            }
        })
        .collect()
}

/// A reading of now, or nothing when the processes could not be read. The
/// machine's totals come in bytes.
pub fn take_reading(
    processes: &[ProcessMemory],
    total: f64,
    used: f64,
    zone: i64,
) -> Option<Reading> {
    let apps = group_apps(processes);
    if apps.is_empty() || total <= 0. {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    Some(Reading {
        at: now.as_millis() as i64,
        zone,
        total_kib: (total / 1024.).round() as i64,
        used_kib: (used / 1024.).round().max(0.) as i64,
        apps,
    })
}

/// What follows the label on a line of /proc/<pid>/status.
fn line<'a>(status: &'a str, label: &str) -> Option<&'a str> {
    status.lines().find_map(|line| line.strip_prefix(label)?.strip_prefix(':'))
}

fn field(status: &str, label: &str) -> Option<i64> {
    line(status, label)?.split_whitespace().next()?.parse().ok()
}

/// A program's name from /proc: its first argument, checked against the
/// kernel's short name for it.
pub fn linux_name(comm: &str, cmdline: &str) -> String {
    // Programs that rewrite their title leave one long argument, such as
    // "postgres: writer".
    let first = cmdline.split('\0').next().unwrap_or("");
    let path = first.split_whitespace().next().unwrap_or("");
    let base = match path.rsplit('/').next() {
        // A name in brackets is a kernel thread's, and a slash in it is no path.
        Some(name) if !path.starts_with('[') && !name.is_empty() => name,
        _ => path,
    };
    let title = base.strip_suffix(':').unwrap_or(base);
    let title = title.strip_prefix('-').unwrap_or(title);
    // "/proc/self/exe" is how a browser starts itself again, and says nothing.
    if title.is_empty() || title == "exe" {
        return comm.into();
    }
    // The kernel cuts its name short but keeps spaces, so it is only better
    // where it carries on from the other one.
    let name = if comm.len() > title.len() && comm.starts_with(title) { comm } else { title };
    // Some titles carry a version, "next-server (v16", which would split one
    // program by release.
    name.split(" (").next().unwrap_or(name).into()
}

/// One process from /proc/<pid>/status, or nothing for a kernel thread, which
/// holds no memory of its own.
pub fn parse_status(status: &str, cmdline: &str) -> Option<ProcessMemory> {
    let resident = field(status, "VmRSS").filter(|kib| *kib > 0)?;
    let comm = line(status, "Name").and_then(|rest| rest.strip_prefix('\t')).unwrap_or("-");
    let name = linux_name(comm, cmdline);
    let Some(own) = field(status, "RssAnon") else {
        // Kernels before 4.5 do not split it up.
        return Some(ProcessMemory { name, own: resident, ..Default::default() });
    };
    Some(ProcessMemory {
        name,
        own,
        file: field(status, "RssFile").unwrap_or(0),
        shared: field(status, "RssShmem").unwrap_or(0),
    })
}

pub fn linux_processes() -> Vec<ProcessMemory> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return vec![];
    };
    entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().parse::<u32>().is_ok())
        // One that exits between being listed and being read has no status left.
        .filter_map(|entry| read_process(&entry.path()))
        .collect()
}

fn read_process(base: &Path) -> Option<ProcessMemory> {
    parse_status(&read(base.join("status")), &read(base.join("cmdline")))
}

/// Minutes east of UTC, from what `date +%z` prints.
pub fn parse_zone(text: &str) -> Option<i64> {
    let text = text.trim();
    let digits = text.strip_prefix(['+', '-'])?;
    if digits.len() != 4 {
        return None;
    }
    let number: i64 = digits.parse().ok()?;
    let minutes = number / 100 * 60 + number % 100;
    Some(if text.starts_with('-') { -minutes } else { minutes })
}
