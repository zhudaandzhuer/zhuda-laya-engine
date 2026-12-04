// Reloads the game tab with a query and reads the HUD line every 3 s for 36 s.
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
await send('Page.navigate', { url: 'http://localhost:8892/zhuda-notices/branding.json' });
await wait(5000);
await send('Page.navigate', { url: 'http://localhost:8892/index.html?' + (process.argv[2] || 'music=0') });
await wait(3000);
console.log(JSON.stringify(await evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r && {ready: r.ready, load: r.loadSeconds, renderer: r.renderer}); else setTimeout(tick, 500); }; tick(); })`)));
const rows = [];
for (let i = 0; i < 12; i++) {
  await wait(3000);
  rows.push(await evaluate(`(document.body.innerText.match(/\\d+ FPS[^\\n]*/) || [])[0] + ' · ' + window.__RIVER_TOWN__.hour().toFixed(2) + 'h'`));
}
console.log(rows.join('\n'));
ws.close();
