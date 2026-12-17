export type Language = {
  name: string;
  id: string;
  description: string;
  href: string;
  /** Runnable full demo; see the docs for each port's parity status. */
  demo: string;
  /** Interactive ten-screen demo. Native demos default to live Linux metrics. */
  interactiveDemo: string;
  snapshotDemo?: string;
  /** Same latest-source demo with a pinned mise-managed toolchain. */
  miseDemo: string;
  native: boolean;
  binding?: boolean;
  /**
   * Adds the library to a project from the language's own package manager.
   * Only for packages a real install has been verified from.
   */
  install?: string;
  /**
   * Drives the library without linking against it: it writes records that an
   * adapter renders. Neither a port nor a binding.
   */
  bridge?: boolean;
};

/** Optional developer checkout; public demo commands do not require it. */
export const CLONE = "git clone https://github.com/profullstack/hqtui";
export const LAUNCHER = "https://hqtui.com/demo.sh";
/** Verified from the v0.7.1 tag; `nimble install hqtui` once nim-lang/packages#3554 merges. */
export const NIMBLE_INSTALL = "nimble install https://github.com/profullstack/hqtui?subdir=ports/nim";
export function latestDemo(language: string, mise = false): string {
  if (!["typescript", "rust", "go", "python", "zig", "cpp", "ruby", "php", "perl", "nim", "tavi", "cobol"].includes(language)) throw new Error("Unsupported demo language");
  return `curl -fsSL ${LAUNCHER} | sh -s -- --${mise ? "mise" : "system"} ${language}`;
}

export const LANGUAGES: readonly Language[] = [
  {
    name: "Tavi",
    id: "tavi",
    description: "Tavi formulas drive live CPU, memory and network widgets in HQTUI’s native dashboard. Build with CMake and GCC or Clang. The compiled Tavi source is included.",
    href: "/docs#tavi",
    demo: latestDemo("tavi"),
    interactiveDemo: latestDemo("tavi"),
    snapshotDemo: `${latestDemo("tavi")} --snapshot`,
    miseDemo: latestDemo("tavi", true),
    native: true,
    binding: true,
  },
  ...([['Ruby', 'ruby'], ['PHP', 'php'], ['Perl', 'perl'], ['Nim', 'nim']] as const).map(([name, id]) => ({
    name, id, href: `/docs#${id}`,
    description: `${name} bindings with a batched widget API. The shared C/C++ demo engine runs inside your language runtime; not an independent port.`,
    demo: latestDemo(id), interactiveDemo: latestDemo(id),
    snapshotDemo: `${latestDemo(id)} --snapshot`, miseDemo: latestDemo(id, true),
    native: true, binding: true,
    ...(id === "nim" ? { install: NIMBLE_INSTALL } : {}),
  })),
  {
    name: "C++",
    id: "cpp",
    description: "Native C++17 demo over the shared C renderer. Experimental library API; requires GCC/Clang and CMake.",
    href: "/docs#cpp",
    demo: latestDemo("cpp"),
    snapshotDemo: `${latestDemo("cpp")} --snapshot`,
    interactiveDemo: latestDemo("cpp"),
    miseDemo: latestDemo("cpp", true),
    native: true,
  },
  {
    name: "TypeScript",
    id: "typescript",
    description: "The reference implementation. Runs on Bun, Node and Deno.",
    href: "/docs#install",
    demo: latestDemo("typescript"),
    interactiveDemo: `${latestDemo("typescript")} --sim`,
    miseDemo: `${latestDemo("typescript", true)} --sim`,
    native: false,
  },
  {
    name: "Rust",
    id: "rust",
    description: "Native Rust with explicit ownership and interaction IDs.",
    href: "/docs#rust",
    demo: latestDemo("rust"),
    snapshotDemo: `${latestDemo("rust")} --snapshot`,
    interactiveDemo: latestDemo("rust"),
    miseDemo: latestDemo("rust", true),
    native: true,
  },
  {
    name: "Go",
    id: "go",
    description: "Native Go with callbacks that close over your application state.",
    href: "/docs#go",
    demo: latestDemo("go"),
    snapshotDemo: `${latestDemo("go")} --snapshot`,
    interactiveDemo: latestDemo("go"),
    miseDemo: latestDemo("go", true),
    native: true,
  },
  {
    name: "Python",
    id: "python",
    description: "Native Python with callbacks and compact array-backed cell storage.",
    href: "/docs#python",
    demo: latestDemo("python"),
    snapshotDemo: `${latestDemo("python")} --snapshot`,
    interactiveDemo: latestDemo("python"),
    miseDemo: latestDemo("python", true),
    native: true,
  },
  {
    name: "Zig",
    id: "zig",
    description: "Native Zig 0.16 with explicit context and arena-managed frames.",
    href: "/docs#zig",
    demo: latestDemo("zig"),
    snapshotDemo: `${latestDemo("zig")} --snapshot`,
    interactiveDemo: latestDemo("zig"),
    miseDemo: latestDemo("zig", true),
    native: true,
  },
  {
    name: "COBOL",
    id: "cobol",
    description:
      "Writes 80-column records that a TypeScript or Rust adapter renders. Needs GnuCOBOL; there is no mise package for it, so this one is --system only.",
    href: "/widgets",
    demo: latestDemo("cobol"),
    snapshotDemo: latestDemo("cobol"),
    interactiveDemo: latestDemo("cobol"),
    // No mise package provides a COBOL compiler, so the pinned form is the
    // same command. Saying otherwise would print advice that cannot work.
    miseDemo: latestDemo("cobol"),
    native: false,
    bridge: true,
  },
];

/**
 * The native ports, derived rather than listed again. The docs and the homepage
 * showed the same commands from two arrays before this, which is one edit away
 * from telling visitors two different things.
 */
export const PORTS: readonly Language[] = LANGUAGES.filter((language) => language.native);
