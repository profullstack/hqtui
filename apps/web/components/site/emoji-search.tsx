"use client";

import { Search } from "lucide-react";
import { useEffect, useState } from "react";

interface Hit {
  char: string;
  name: string;
  shortcode: string;
  keywords: string[];
}

const SUGGESTIONS = ["success", "deploy", "error", "loading", "settings", "happy", "party"];

/**
 * Search all 3,963 OpenEmoji by name, shortcode, keyword or everyday synonym
 * ("success" finds ✅, "deploy" finds 🚀) instead of scrolling a grid. Click a
 * result to copy the emoji() call for it.
 */
export function EmojiSearch() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [copied, setCopied] = useState("");

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setHits([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/emoji?q=${encodeURIComponent(query)}&limit=48`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d: { results: Hit[] }) => setHits(d.results))
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q]);

  async function copy(hit: Hit) {
    const call = `emoji("${hit.shortcode.replace(/^oe_/, "")}")`;
    try {
      await navigator.clipboard.writeText(call);
      setCopied(call);
    } catch {
      setCopied("");
    }
  }

  return (
    <div className="mt-5">
      <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/60 px-3 py-2 focus-within:border-[#5fff87]/60">
        <Search className="h-4 w-4 shrink-0 text-white/40" aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search all 3,963 emoji: success, deploy, happy…"
          aria-label="Search emoji"
          className="w-full bg-transparent font-mono text-sm text-white/90 outline-none placeholder:text-white/35"
        />
      </label>

      {!q.trim() ? (
        <p className="mt-2 flex flex-wrap gap-1.5 text-xs text-white/45">
          Try
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setQ(s)}
              className="rounded border border-white/10 px-1.5 font-mono text-white/70 hover:border-[#5fff87]/60 hover:text-[#5fff87]"
            >
              {s}
            </button>
          ))}
        </p>
      ) : hits.length === 0 ? (
        <p className="mt-2 text-xs text-white/45">No emoji match &ldquo;{q.trim()}&rdquo;.</p>
      ) : (
        <>
          <ul className="mt-3 grid max-h-64 grid-cols-6 gap-1.5 overflow-y-auto sm:grid-cols-8" aria-label="Emoji results">
            {hits.map((h) => (
              <li key={h.shortcode}>
                <button
                  type="button"
                  onClick={() => copy(h)}
                  title={`${h.name}  ${h.shortcode}${h.keywords.length ? `\n${h.keywords.join(", ")}` : ""}`}
                  aria-label={`${h.name}, copy emoji("${h.shortcode.replace(/^oe_/, "")}")`}
                  className="flex aspect-square w-full items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-2xl hover:border-[#5fff87]/60"
                >
                  {h.char}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-white/45" aria-live="polite">
            {copied ? (
              <>
                Copied <code className="text-white/75">{copied}</code>
              </>
            ) : (
              "Click one to copy its emoji() call. Same results as emojiSearch() in your app."
            )}
          </p>
        </>
      )}
    </div>
  );
}
