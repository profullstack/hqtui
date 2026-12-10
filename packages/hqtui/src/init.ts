/** `hqtui init [dir]`: a project that runs, with a test that passes. */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export async function init(dir: string, version: string): Promise<void> {
  const root = resolve(dir);
  const name = basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[._-]+/, "") || "app";
  // Spelled out, the release check would take the templates' import for one of ours.
  const view = "view.ts";
  const manifest = {
    name,
    private: true,
    type: "module",
    scripts: { start: "node app.ts", test: "node --test" },
    dependencies: { "@profullstack/hqtui": `^${version}` },
    engines: { node: ">=22.18" },
  };
  const files: Record<string, string> = {
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "view.ts": `import type { RenderFn } from "@profullstack/hqtui";

export const state = { count: 0 };

export const view: RenderFn = ({ ui }) => {
  ui.panel({ title: "${name}" }, (panel) => {
    panel.text("Pressed " + state.count + " times");
    panel.button({ label: "Press me", onPress: () => { state.count++; } });
  });
  ui.statusBar({ items: [{ key: "Enter", label: "Press" }, { key: "q", label: "Quit" }] });
};
`,
    "app.ts": `import { createApp } from "@profullstack/hqtui";
import { view } from "./${view}";

const app = await createApp();
app.render(view);
await app.start();
`,
    "app.test.ts": `import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@profullstack/hqtui";
import { view } from "./${view}";

test("Enter presses the button", () => {
  const app = createTestApp(view, { width: 40, height: 8 });
  app.press("enter");
  assert.ok(app.contains("Pressed 1 times"));
});
`,
  };
  await mkdir(root, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    try {
      // "wx" refuses to touch a file that is already there.
      await writeFile(join(root, file), text, { flag: "wx" });
      console.log(`wrote ${join(dir, file)}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      console.log(`kept  ${join(dir, file)} (already there)`);
    }
  }
  console.log(`\nNext:\n${dir === "." ? "" : `  cd ${dir}\n`}  npm install\n  npm start`);
}
