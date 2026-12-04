// One load of the game on the phone's game tab, then the frame cost of variants
// set live through the game's check hooks. Usage: node phone-parts.mjs '<query>' variants.json
import fs from 'node:fs';
const DEVTOOLS = 'http://127.0.0.1:9333';
const [query, variantsFile] = process.argv.slice(2);
const variants = JSON.parse(fs.readFileSync(variantsFile, 'utf8'));
const list = await (await fetch(`${DEVTOOLS}/json`)).json();
const tab = list.find((t) => t.type === 'page' && t.url.startsWith('http://localhost:8892/'));
if (!tab) throw Error('no game tab');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
let id = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) pending.get(message.id)(message), pending.delete(message.id);
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const evaluate = async (expression) => {
  const out = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return out.result?.result?.value ?? { exception: out.result?.exceptionDetails?.exception?.description ?? out.error };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Page.navigate', { url: 'http://localhost:8892/zhuda-notices/branding.json' });
await wait(5000);
if (query.startsWith('webgl|')) await evaluate(`sessionStorage.setItem('zhuda-backend-retry', 'measuring WebGL on the phone')`);
await send('Page.navigate', { url: 'http://localhost:8892/index.html?' + query.replace(/^webgl\|/, '') });
await wait(3000);
const ready = await evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r ? {ready: r.ready, error: r.error && r.error.slice(0, 300), renderer: r.renderer, tier: r.tier} : null); else setTimeout(tick, 500); }; tick(); })`);
console.log(JSON.stringify({ query, ready }));
await wait(5000);
for (const [label, setup, measure] of variants) {
  const set = setup ? await evaluate(setup) : null;
  const ms = [];
  for (let i = 0; i < 2; i++) ms.push(await evaluate(measure || 'window.__RIVER_TOWN__.gpuCost(2, 40)'));
  console.log(JSON.stringify({ label, set, ms }));
}
ws.close();
