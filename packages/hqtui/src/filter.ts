/**
 * Finding things while somebody types: plain matching, fuzzy matching, and a
 * filter that spreads a million lines over several frames.
 */
import type { Span, SpanLine } from "./richtext.ts";

export interface Match {
  /** String index of the first matched code unit, and one past the last. */
  start: number;
  end: number;
}

/**
 * Lowercase without changing length. `"İ".toLowerCase()` is two code units, and
 * an index into the lowered string would then point at the wrong letter.
 */
function fold(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const unit of text.split("")) {
    const l = unit.toLowerCase();
    out += l.length === 1 ? l : unit;
  }
  return out;
}

/** Capitals in the query mean the case matters; without any, it does not. */
function caseMatters(query: string): boolean {
  return query !== fold(query);
}

/** Where `query` first appears in `text`, or null. */
export function findMatch(text: string, query: string): Match | null {
  if (query === "") return null;
  const start = caseMatters(query) ? text.indexOf(query) : fold(text).indexOf(query);
  return start < 0 ? null : { start, end: start + query.length };
}

/** `text` as spans, every appearance of `query` styled as `match`. */
export function highlightMatches(text: string, query: string, match: Omit<Span, "text">, base: Omit<Span, "text"> = {}): SpanLine {
  if (query === "") return text === "" ? [] : [{ ...base, text }];
  const haystack = caseMatters(query) ? text : fold(text);
  const out: SpanLine = [];
  let at = 0;
  for (;;) {
    const found = haystack.indexOf(query, at);
    if (found < 0) break;
    if (found > at) out.push({ ...base, text: text.slice(at, found) });
    out.push({ ...base, ...match, text: text.slice(found, found + query.length) });
    at = found + query.length;
  }
  if (at < text.length) out.push({ ...base, text: text.slice(at) });
  return out;
}

export interface FuzzyMatch {
  score: number;
  /** String index of each matched code unit. */
  indices: number[];
}

const BOUNDARY = /[\s/\\._:-]/;

/**
 * Does `text` contain the letters of `query` in order? Higher scores are better:
 * runs of letters, and letters that start a word, are what people type.
 */
export function fuzzyMatch(text: string, query: string): FuzzyMatch | null {
  const q = fold(query).replace(/\s+/g, "");
  if (q === "") return { score: 0, indices: [] };
  const t = fold(text);
  // Every place the first letter appears is a possible start, and the best
  // match often is not the first: "main" in "src/mail/main.ts".
  let best: FuzzyMatch | null = null;
  for (let start = t.indexOf(q[0]); start >= 0; start = t.indexOf(q[0], start + 1)) {
    const indices = [start];
    let at = start;
    for (let i = 1; i < q.length; i++) {
      at = t.indexOf(q[i], at + 1);
      if (at < 0) break;
      indices.push(at);
    }
    // A later start has fewer letters left to find, so it cannot succeed either.
    if (indices.length < q.length) break;
    let score = 0;
    indices.forEach((index, i) => {
      const before = text[index - 1];
      if (i > 0 && indices[i - 1] === index - 1) score += 8;
      if (index === 0 || BOUNDARY.test(before) || (text[index] !== t[index] && before === t[index - 1])) score += 6;
      score += 1;
    });
    score -= Math.floor((indices[indices.length - 1] - indices[0]) / 4) + Math.floor(t.length / 32);
    if (!best || score > best.score) best = { score, indices };
  }
  return best;
}

/** `items` that match, best first. Equal scores keep the order they came in. */
export function fuzzyFilter<T>(items: readonly T[], query: string, text: (item: T) => string = String): T[] {
  if (query.trim() === "") return [...items];
  return items
    .map((item, i) => ({ item, i, match: fuzzyMatch(text(item), query) }))
    .filter((entry) => entry.match !== null)
    .sort((a, b) => b.match!.score - a.match!.score || a.i - b.i)
    .map((entry) => entry.item);
}

/**
 * The lines that contain a query, found a slice at a time so a million of them
 * never drops a frame. Call `update` every frame: it goes back over nothing it
 * has already read unless the query changes, and lines may be added at the end.
 */
export class LineFilter {
  private found: number[] = [];
  private query = "";
  private scannedTo = 0;
  private total = 0;

  /** Read up to `budget` more lines. Returns true once it has read them all. */
  update(lines: readonly string[], query: string, budget = 50_000): boolean {
    if (query !== this.query || lines.length < this.scannedTo) {
      const narrowing = query.startsWith(this.query) && this.query !== "" && lines.length >= this.scannedTo
        && caseMatters(query) === caseMatters(this.query);
      this.query = query;
      if (narrowing) {
        // One more letter can only remove lines, so only the ones that matched
        // need reading again: this is what makes typing feel instant.
        this.found = this.found.filter((i) => findMatch(lines[i], query) !== null);
      } else {
        this.found = [];
        this.scannedTo = 0;
      }
    }
    this.total = lines.length;
    if (query === "") return true;
    const end = Math.min(lines.length, this.scannedTo + Math.max(1, budget));
    for (; this.scannedTo < end; this.scannedTo++) {
      if (findMatch(lines[this.scannedTo], query) !== null) this.found.push(this.scannedTo);
    }
    return this.done;
  }

  get done(): boolean {
    return this.query === "" || this.scannedTo >= this.total;
  }

  /** How many lines match so far. All of them, for an empty query. */
  get count(): number {
    return this.query === "" ? this.total : this.found.length;
  }

  /** The line number of match `i`. */
  at(i: number): number {
    return this.query === "" ? i : this.found[i];
  }
}
