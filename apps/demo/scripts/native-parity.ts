/** Generate expectations from the real TypeScript screen functions, never from native output. */
import { readFileSync, writeFileSync } from "node:fs";
import { renderToScreen } from "../../../packages/hqtui/src/testing.ts";
import { fixtureText, hashRows, memoryFixture } from "./memory-fixture.ts";
import { createState } from "../src/state.ts";
import { dashboardScreen, graphicsScreen, themesScreen, inputScreen, stressScreen, trafficScreen, sessionsScreen, networkScreen, servicesScreen, componentsScreen } from "../src/screens/index.ts";
const screens={dashboard:dashboardScreen,graphics:graphicsScreen,themes:themesScreen,input:inputScreen,stress:stressScreen,traffic:trafficScreen,sessions:sessionsScreen,network:networkScreen,services:servicesScreen,components:componentsScreen};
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
const memory = memoryFixture();
writeFileSync(new URL("ports/conformance/fixtures/demo-memory.json",root),fixtureText(memory));
console.log(`Generated ${memory.cases.length} memory screen reference cases.`);
