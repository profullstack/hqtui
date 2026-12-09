/** Generate expectations from the real TypeScript screen functions, never from native output. */
import { readFileSync, writeFileSync } from "node:fs";
import { renderToScreen, type RenderedScreen } from "../../../packages/hqtui/src/testing.ts";
import { createState } from "../src/state.ts";
import { scenario, scenarioTracker } from "../src/memory.ts";
import { memoryScreen, dashboardScreen, graphicsScreen, themesScreen, inputScreen, stressScreen, trafficScreen, sessionsScreen, networkScreen, servicesScreen, componentsScreen } from "../src/screens/index.ts";
const screens={dashboard:dashboardScreen,graphics:graphicsScreen,themes:themesScreen,input:inputScreen,stress:stressScreen,traffic:trafficScreen,sessions:sessionsScreen,network:networkScreen,services:servicesScreen,components:componentsScreen};
/** FNV-1a over every cell of each row: glyph, colors and attributes. */
function hashRows(frame:RenderedScreen,width:number,height:number):number[] {
  const hashes=[];
  for(let y=0;y<height;y++) {
    let h=2166136261;
    const add=(v:number)=>{h=Math.imul(h^v,16777619)>>>0;};
    for(let x=0;x<width;x++) {
      const c=frame.cell(x,y);
      for(const b of new TextEncoder().encode(c.char)) add(b);
      add(0);
      for(const v of [c.fg,c.bg,c.attrs]) for(let i=0;i<4;i++) add((v>>>(i*8))&255);
    }
    hashes.push(h);
  }
  return hashes;
}
const root = new URL("../../../", import.meta.url);
const sample = JSON.parse(readFileSync(new URL("ports/rust/demo/src/sample.json", root), "utf8"));
const cases = [];
for (const [screen,draw] of Object.entries(screens)) {
for (const theme of ["dark", "dracula", "nord"]) {
  for (const [width,height] of [[80,30],[120,40],[168,46],[200,60]]) {
  // Both border modes. Collapsing changes the layout rather than only the
  // glyphs, and covering just the open one is how every port shipped a `c`
  // key that toggled a flag and moved nothing.
  for (const collapsed of [false, true]) {
    const state=createState(structuredClone(sample),"simulated",[]);
    state.themeIndex=["dark","dracula","nord"].indexOf(theme);
    state.collapsed=collapsed;
    const frame=renderToScreen(({ui,theme})=>draw(ui,state,theme),{width,height,theme,collapseBorders:collapsed});
    const hashes=hashRows(frame,width,height);
    cases.push({screen,width,height,theme,collapsed,text:frame.text(),hashes});
  }
  }
}
}
writeFileSync(new URL("ports/conformance/fixtures/demo-parity.json",root),JSON.stringify(cases,null,2)+"\n");
console.log(`Generated ${cases.length} shared TypeScript screen reference cases.`);

// The memory screen draws a history, so its cases share a recorded trace. A port
// records every reading up to a case's `now` into a tracker of its own, then
// draws at `now`.
const trace = [];
for (let i = 0; i <= 40; i++) {
  const time = i / 2;
  trace.push({ time, clock: `12:00:${String(Math.floor(time)).padStart(2, "0")}`, ...scenario(time) });
}
const memory = [];
for (const now of [2, 9, 20]) {
for (const theme of ["dark", "dracula", "nord"]) {
for (const [width,height] of [[80,30],[120,40],[168,46],[200,60]]) {
for (const collapsed of [false, true]) {
  // Every look at one moment, then the other two moments in one look.
  if (now !== 9 && (theme !== "dark" || collapsed || width < 120 || width > 168)) continue;
  const state=createState(structuredClone(sample),"simulated",[]);
  state.screen="memory";
  state.collapsed=collapsed;
  state.memory=scenarioTracker(now);
  state.memoryNow=now;
  const frame=renderToScreen(({ui,theme})=>memoryScreen(ui,state,theme),{width,height,theme,collapseBorders:collapsed});
  memory.push({now,width,height,theme,collapsed,text:frame.text(),hashes:hashRows(frame,width,height)});
}
}
}
}
writeFileSync(new URL("ports/conformance/fixtures/demo-memory.json",root),JSON.stringify({trace,cases:memory},null,1)+"\n");
console.log(`Generated ${memory.length} memory screen reference cases.`);
