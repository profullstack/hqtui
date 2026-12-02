import { NextResponse } from "next/server";
import { emojiSearch } from "@profullstack/hqtui";

/**
 * The home page emoji search: the library's own emojiSearch(), so the site
 * finds exactly what `emojiSearch()` returns in a terminal app, search tags
 * ("success", "deploy", "happy") included. The answer depends only on the
 * query and the bundled set, so it caches.
 */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").slice(0, 64);
  const limit = Math.min(Math.max(Number(params.get("limit")) || 48, 1), 96);
  const results = emojiSearch(q, limit).map((e) => ({
    char: e.char,
    name: e.name,
    shortcode: e.shortcode,
    keywords: e.keywords,
  }));
  return NextResponse.json(
    { q, results },
    { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" } },
  );
}
