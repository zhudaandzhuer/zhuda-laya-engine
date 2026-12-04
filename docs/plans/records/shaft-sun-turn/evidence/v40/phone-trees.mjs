// Pictures of the trees on the phone: each view held, for a query; two frames
// 1.5 s apart for the wind. Usage: node phone-trees.mjs <outDir> <name> '<query>'
import fs from 'node:fs';
const [outDir, name, query] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const list = await (await fetch('http://127.0.0.1:9333/json')).json();
const tab = list.find((t) => t.type === 'page' && t.url.startsWith('http://localhost:8892/'));
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) pending.get(m.id)(m), pending.delete(m.id); };
const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (file) => {
  const out = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(out.result.data, 'base64'));
};
await send('Page.navigate', { url: 'http://localhost:8892/zhuda-notices/branding.json' });
await wait(5000);
await send('Page.navigate', { url: 'http://localhost:8892/index.html?' + query });
await wait(3000);
console.log(JSON.stringify(await evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r && {ready: r.ready, renderer: r.renderer}); else setTimeout(tick, 500); }; tick(); })`)));
await wait(8000);
// Same light for every picture; full size so the governor does not change what is compared.
await evaluate('__RIVER_TOWN__.setHour(9.5)');
await evaluate('__RIVER_TOWN__.renderScale(1)');
const views = {
  across: [[-2, 1.7, 18], [-14, 3.5, -6]],
  crown: [[-15, 2.2, 9], [-21, 7, 4]],
  far: [[6, 2.2, 30], [-8, 4, -14]],
};
for (const [view, [eye, target]] of Object.entries(views)) {
  await evaluate(`__RIVER_TOWN__.view(${JSON.stringify(eye)}, ${JSON.stringify(target)})`);
  await wait(2500);
  await shot(`${outDir}/${name}-${view}-a.png`);
  await wait(1500);
  await shot(`${outDir}/${name}-${view}-b.png`);
}
await evaluate('__RIVER_TOWN__.view(null)');
console.log('done', name);
ws.close();
