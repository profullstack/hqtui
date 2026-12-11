"""Memory by app, from every process on the machine.

The parsing is separate from the reading, so each platform's output can be
tested on any of them.
"""
from __future__ import annotations

import math
import re
import time
from pathlib import Path
from typing import Iterable, NamedTuple


class ProcessMemory(NamedTuple):
    """One process. Where a platform cannot tell shared pages apart, it all counts as its own."""

    name: str
    own: int
    """KiB nobody else has."""
    file: int = 0
    """KiB mapped from files, which other processes of the program usually map too."""
    shared: int = 0
    """KiB of shared memory, such as a database's buffers."""


def group_apps(processes: Iterable[ProcessMemory]) -> list[dict]:
    """Add processes up into apps.

    Resident size counts a shared page once for each process that maps it, so
    fifty database workers look like fifty databases. Within an app, shared
    pages count once: as many as the process with the most.
    """
    groups: dict[str, dict] = {}
    for p in processes:
        g = groups.setdefault(p.name, dict(own=0, file=0, shared=0, processes=0, resident=0))
        g["own"] += p.own
        g["file"] = max(g["file"], p.file)
        g["shared"] = max(g["shared"], p.shared)
        g["processes"] += 1
        g["resident"] += p.own + p.file + p.shared
    return [dict(name=name, kib=g["own"] + g["file"] + g["shared"], processes=g["processes"],
                 resident=g["resident"]) for name, g in groups.items()]


def take_reading(processes: Iterable[ProcessMemory], total: int, used: int) -> dict | None:
    """A reading of now from sizes in bytes, or None when the processes could not be read."""
    apps = group_apps(processes)
    if not apps or not total > 0:
        return None
    now = time.time()
    return dict(at=int(now * 1000), zone=(time.localtime(now).tm_gmtoff or 0) // 60,
                totalKib=kib_of(total), usedKib=max(0, kib_of(used)), apps=apps)


def kib_of(size: float) -> int:
    return math.floor(size / 1024 + .5)


def process_name(args: str) -> str:
    argv0 = (args.split(None, 1) or [""])[0]
    # Kernel threads are already bracketed names, not paths.
    if argv0.startswith("["):
        return argv0
    return argv0.rsplit("/", 1)[-1] or argv0 or "-"


def best_name(accounting: str, from_args: str) -> str:
    """Reconcile the two names a process has, neither of which is reliable alone.

    The kernel's keeps spaces but is cut short; the one from the arguments is
    whole but ends at the first space. So the kernel's wins only where it
    extends the other.
    """
    if not from_args or from_args == "-":
        return accounting or from_args
    return accounting if len(accounting) > len(from_args) and accounting.startswith(from_args) else from_args


# --------------------------------------------------------------------- Linux

def field(status: str, name: str) -> int | None:
    match = re.search(rf"^{name}:\s+(\d+)", status, re.M)
    return int(match[1]) if match else None


def linux_name(comm: str, cmdline: str) -> str:
    """A program's name: its first argument, checked against the kernel's short name for it."""
    # Programs that rewrite their title leave one long argument: "postgres: writer".
    title = process_name(cmdline.split("\0", 1)[0]).removesuffix(":").removeprefix("-")
    # "/proc/self/exe" is how a browser starts itself again, and says nothing.
    if title in ("", "exe"):
        return comm
    # Some titles carry a version, "next-server (v16", which would split one program by release.
    return best_name(comm, title).split(" (", 1)[0]


def parse_status(status: str, cmdline: str) -> ProcessMemory | None:
    """One process from /proc/<pid>/status, or None for a kernel thread, which holds no memory."""
    resident = field(status, "VmRSS")
    if not resident:
        return None
    comm = re.search(r"^Name:\t(.*)$", status, re.M)
    name = linux_name(comm[1] if comm else "-", cmdline)
    own = field(status, "RssAnon")
    # Kernels before 4.5 do not split it up.
    if own is None:
        return ProcessMemory(name, resident)
    return ProcessMemory(name, own, field(status, "RssFile") or 0, field(status, "RssShmem") or 0)


def linux_processes(root: Path = Path("/proc")) -> list[ProcessMemory]:
    found = []
    try:
        entries = [entry for entry in root.iterdir() if entry.name.isdecimal()]
    except OSError:
        return found
    for entry in entries:
        try:
            status = (entry / "status").read_bytes().decode("utf-8", "replace")
            cmdline = (entry / "cmdline").read_bytes().decode("utf-8", "replace")
        except OSError:
            # It exited between being listed and being read.
            continue
        if process := parse_status(status, cmdline):
            found.append(process)
    return found


# --------------------------------------------------------------------- macOS

def bundle_name(command: str) -> str | None:
    """The application a command belongs to, if it runs from inside a bundle.

    The first ".app" in the path is the outermost, so every helper counts as
    the application that ships it. A space before a slash or a dash means the
    path has ended and the arguments have begun.
    """
    match = re.match(r"(/.*?)\.app/Contents/", command)
    if not match or re.search(r" [/-]", match[1]):
        return None
    return match[1].rsplit("/", 1)[-1]


def parse_mac_names(text: str) -> dict[int, str]:
    """Rows of ``ps -Ao pid,ucomm``, read alone so spaces in a name cannot shift anything."""
    names = {}
    for line in text.splitlines():
        match = re.match(r"\s*(\d+)\s+(.*\S)", line)
        if match:
            names[int(match[1])] = match[2]
    return names


def parse_mac_processes(text: str, names: dict[int, str]) -> list[ProcessMemory]:
    """Rows of ``ps -Ao pid,rss,args``."""
    out = []
    for line in text.splitlines():
        match = re.match(r"\s*(\d+)\s+(\d+)\s+(.+)$", line)
        if not match or match[2] == "0":
            continue
        name = bundle_name(match[3]) or best_name(
            names.get(int(match[1]), ""), process_name(match[3]).removeprefix("-"))
        out.append(ProcessMemory(name, int(match[2])))
    return out


def mac_used(total: int, vm_stat: str) -> int | None:
    """Bytes in use, from ``vm_stat`` page counts, or None when it said nothing."""
    page = re.search(r"page size of (\d+) bytes", vm_stat)
    size = int(page[1]) if page else 4096

    def pages(name: str) -> int:
        match = re.search(rf"{name}:\s+(\d+)", vm_stat)
        return int(match[1]) * size if match else 0

    free = pages("Pages free")
    if not free and not pages("Pages wired down"):
        return None
    return max(0, total - free - pages("Pages inactive"))
