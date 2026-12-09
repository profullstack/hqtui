/**
 * Named key bindings with scopes, and the help text that comes free with them.
 *
 *   const keys = new Keymap([
 *     { keys: "ctrl+s", action: "save", help: "Save" },
 *     { keys: ["x", "delete"], action: "remove", help: "Remove", scope: "list" },
 *   ]);
 *   app.on("key", (e) => {
 *     switch (keys.match(e, ["list", "global"])) { case "save": ...  }
 *   });
 */
import { matchKey, type KeyEvent } from "./input.ts";

export interface Binding {
  keys: string | string[];
  action: string;
  /** What it does, for the help. Bindings without it are not listed. */
  help?: string;
  /** Where it applies. Default "global". */
  scope?: string;
  /** Skipped, and left out of the help, while this returns false. */
  when?: () => boolean;
}

export interface HelpEntry {
  keys: string;
  help: string;
}

export const GLOBAL_SCOPE = "global";

export class Keymap {
  private bindings: Binding[];
  private disabled = new Set<string>();

  constructor(bindings: Binding[]) {
    this.bindings = bindings;
  }

  /** The bindings live in `scopes`, innermost scope first. */
  private active(scopes: string[]): Binding[] {
    const order = scopes.includes(GLOBAL_SCOPE) ? scopes : [...scopes, GLOBAL_SCOPE];
    return order
      .filter((scope) => !this.disabled.has(scope))
      .flatMap((scope) => this.bindings.filter((b) => (b.scope ?? GLOBAL_SCOPE) === scope && (b.when?.() ?? true)));
  }

  /**
   * The action for a key. Scopes are tried innermost first, so a list can take
   * a key its screen also uses. "global" is always tried last.
   */
  match(event: KeyEvent, scopes: string[] = []): string | undefined {
    return this.active(scopes).find((b) => keysOf(b).some((key) => matchKey(event, key)))?.action;
  }

  /** What the keys do here. A key an inner scope took over is listed once, as that. */
  help(scopes: string[] = []): HelpEntry[] {
    const taken = new Set<string>();
    const out: HelpEntry[] = [];
    for (const binding of this.active(scopes)) {
      const keys = keysOf(binding).filter((key) => !taken.has(key));
      for (const key of keys) taken.add(key);
      if (binding.help && keys.length > 0) out.push({ keys: keys.join("/"), help: binding.help });
    }
    return out;
  }

  /** Switch a whole scope off, e.g. every shortcut while a text field has the keys. */
  setScope(scope: string, enabled: boolean): void {
    if (enabled) this.disabled.delete(scope);
    else this.disabled.add(scope);
  }
}

function keysOf(binding: Binding): string[] {
  return typeof binding.keys === "string" ? [binding.keys] : binding.keys;
}
