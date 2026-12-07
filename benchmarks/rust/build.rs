//! Bakes the real compiler version and the resolved library versions (from
//! Cargo.lock) into the binaries, so the JSON never reports a guessed version.
use std::process::Command;

fn locked_version(lock: &str, name: &str) -> String {
    let needle = format!("name = \"{name}\"\n");
    lock.find(&needle)
        .and_then(|at| {
            let rest = &lock[at + needle.len()..];
            let line = rest.lines().next()?;
            line.strip_prefix("version = \"")?.strip_suffix('"').map(str::to_string)
        })
        .unwrap_or_else(|| "unknown".into())
}

fn main() {
    let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
    let out = Command::new(rustc).arg("--version").output().expect("rustc --version");
    let version = String::from_utf8_lossy(&out.stdout);
    // "rustc 1.97.1 (8bab26f4f 2026-07-14)" -> "rustc 1.97.1"
    let short: Vec<&str> = version.split_whitespace().take(2).collect();
    println!("cargo:rustc-env=BENCH_RUSTC={}", short.join(" "));

    let lock = std::fs::read_to_string("Cargo.lock").unwrap_or_default();
    println!("cargo:rustc-env=BENCH_RATATUI_VERSION={}", locked_version(&lock, "ratatui"));
    println!("cargo:rustc-env=BENCH_HQTUI_VERSION={}", locked_version(&lock, "hqtui"));
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=build.rs");
}
