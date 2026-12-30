---
title: "TUI Weekly: Who's Watching the Agents? Terminal Agent Tools, the hjkl Stack, and an iTerm2 Patch to Install"
date: "2026-12-30"
description: "This week's best terminal projects came from individual builders trying to keep track of several coding agents at once. The hjkl project shipped four Ratatui adapter crates, and an iTerm2 CVE means every iTerm2 user should update to 3.7.11."
canonical: "https://tuiweekly.bl0ggers.com/blog/2026-12-30-terminal-roundup"
author: Anthony Ettinger
---

# TUI Weekly: December 30, 2026

The most interesting work this week came from individual builders, not big vendors. They're putting AI coding agents into terminals, and then building tools to keep track of those agents. There's also a security item near the end that every iTerm2 user needs to act on, so don't stop reading early.

## From the community: tools for watching your agents

Several GitHub projects surfaced this week, and most of them assume the same thing: you're running more than one coding agent and losing track of them.

[chilli-terminal](https://github.com/abishekmahi/chilli-terminal) from AbishekMahi describes itself as a free terminal that keeps your coding agent sessions alive and *shows which one needs you*. The project says it has no account and no tracking, and it targets Windows and macOS. That second part of the pitch is the clever bit. Once four agents are running, the real limit is your attention, not their speed.

[mamemop](https://github.com/hashi-yu/mamemop) from hashi-yu comes at it from the audit side. It's a zero-dependency CLI and interactive TUI for inspecting AI coding agent configs, skills, hooks, MCP servers, plugins and worktrees. On paper, this is the one I'd reach for first. Agent config is now spread across many files, and hooks and MCP servers are exactly what you want to see in one place. Having no dependencies is the right choice for a tool you point at security-relevant config.

[orbitdeck](https://github.com/will21133/orbitdeck) from will21133 is the fun one: a sci-fi terminal that shows your computer as a star system. Apps are planets, the CPU is the star, and AI coding agents are ships. Is it practical? Hard to say from a description. But a dashboard people actually like looking at might beat a useful one they ignore.

[zycode](https://github.com/zy1233/zycode) from zy1233 is the most ambitious. It calls itself an open-source coding agent you can audit, and it speaks ACP over stdio. It runs in the zypi TUI (with the Rust engine pi-rust by default), in VS Code, in Zed, or headless with `-p`. It has a Python agent runtime ported from pi-agent-core, plus a Rust agent. The desktop app and the chat gateway (Feishu, Slack, WeCom) are marked alpha, so treat them that way.

## Agent TUIs are now their own category on crates.io

The Rust releases tell the same story from the library side:

- [koda-tui 0.10.7](https://crates.io/crates/koda-tui): the fullscreen TUI that the `koda` command opens for the Koda AI coding agent.
- [telekinesis 0.6.33](https://crates.io/crates/telekinesis): an AI coding agent TUI built on an rx4 harness and crepuscularity-tui, with what it calls a pi-first UX.
- [phi-tui 0.10.1](https://crates.io/crates/phi-tui): chat-style components for LLM terminals, covering streaming transcript, markdown, completion and selection.
- [flashmind-tui 0.7.0](https://crates.io/crates/flashmind-tui): TUI building blocks for interactive agent CLIs made with Flashmind.
- [rtg-tui 0.5.0](https://crates.io/crates/rtg-tui): a Telegram TUI client in Rust that describes itself as fast and cross-platform, and also ships a CLI for AI agents.

My read: phi-tui and flashmind-tui are the healthiest sign here. When people start pulling out reusable parts like streaming transcripts and completion widgets, the chat-in-a-terminal pattern has settled enough to share.

## The hjkl stack ships four crates at 0.50.0

On December 30 the hjkl project released a matched set of 0.50.0 crates, all of them Ratatui adapters:

- [hjkl-editor-tui](https://crates.io/crates/hjkl-editor-tui): the editor subsystem, with Style conversions, KeyEvent bridging, and form and prompt renderers.
- [hjkl-vim-tui](https://crates.io/crates/hjkl-vim-tui): the terminal driver that passes ttyr KeyEvents through the FSM.
- [hjkl-syntax-tui](https://crates.io/crates/hjkl-syntax-tui): converts renderer-agnostic RenderOutput spans into ratatui Span/Line, and routes DiagSigns to `hjkl_buffer::Sign`.
- [hjkl-hover-tui](https://crates.io/crates/hjkl-hover-tui): draws the hover popup into a ratatui Frame, using hjkl-markdown-tui for the body.

The design is the story. The core produces output that doesn't depend on any renderer, and thin `-tui` crates translate it into Ratatui. The cost is more crates to release in lockstep. The benefit is that the editor logic isn't tied to one rendering backend.

## Patch this: iTerm2 CVE-2026-160199

[CVE-2026-160199](https://nvd.nist.gov/vuln/detail/CVE-2026-160199) affects iTerm2 from 3.5.0beta6 up to, but not including, 3.7.11. According to NVD, iTerm2 accepts SSH Integration connection arguments from terminal output without checking where they came from, then reuses them in a local command without proper quoting. Anyone who can get text printed in your terminal, or who controls an SSH server, can run a command on your Mac once you choose Split Pane, Duplicate Session or Clone Session.

The lesson is old but keeps coming back: terminal output is untrusted input. The fix is in 3.7.11 and 3.7.11beta2. Update.

## Quick hits

- [tr300-tui](https://crates.io/crates/tr300-tui), a real-time interactive system diagnostic TUI, shipped 4.3.0 and then 4.3.1 about three hours later on December 30.
- [koan-tui 0.89.0](https://crates.io/crates/koan-tui): a Ratatui TUI for the koan music player, with visualizers, media keys and transport.
- [keybr-tui 0.4.1](https://crates.io/crates/keybr-tui): an adaptive typing trainer that brings keybr.com's algorithm to the terminal for offline practice and imports your keybr.com data export.
- [grit-rs-tui 4.5.0](https://crates.io/crates/grit-rs-tui): the interactive TUI for grit-rs, built as a UI plugin of grit-rs-core.
- [mineral-tui 0.6.3](https://crates.io/crates/mineral-tui): the Ratatui TUI frontend for Mineral.

## Sponsors

*Sponsors had no part in any news item above.*

- **HQTerm** keeps SSH sessions alive across disconnects and preserves terminal escape sequences and images.
- **HQTUI** is a TypeScript library for building terminal interfaces.

## Sponsors

This episode is supported by [HQTerm](https://hqterm.sh), which keeps SSH sessions alive across disconnects and preserves terminal escape sequences and images, and HQTUI, a TypeScript library for building terminal interfaces ([HQTUI](https://hqtui.com/?utm_source=gitblog&utm_medium=blog&utm_campaign=launch-announcement)). Sponsor messages are separate from the editorial coverage.

This is from [TUI Weekly](https://tuiweekly.bl0ggers.com/blog/2026-12-30-terminal-roundup), the weekly terminal roundup with a podcast episode.
