// Loads the game on the phone's game tab and takes CPU profiles: clock running, then stopped.
import fs from 'node:fs';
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
await send('Page.navigate', { url: 'http://localhost:8892/index.html?music=0' });
await wait(3000);
console.log(JSON.stringify(await evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r && {ready: r.ready}); else setTimeout(tick, 500); }; tick(); })`)));
await wait(15000);
await send('Profiler.enable');
await send('Profiler.setSamplingInterval', { interval: 500 });
const take = async (name) => {
  const fpsBefore = await evaluate(`new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(f); else r(+(n * 1000 / (performance.now() - t0)).toFixed(1)); }; requestAnimationFrame(f); })`);
  await send('Profiler.start');
  await wait(6000);
  const { result } = await send('Profiler.stop');
  fs.writeFileSync(`profile-${name}.cpuprofile`, JSON.stringify(result.profile));
  const p = result.profile;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const dt = new Map();
  p.samples.forEach((s, i) => dt.set(s, (dt.get(s) || 0) + (p.timeDeltas[i] || 0)));
  const self = new Map();
  let total = 0;
  for (const [nodeId, us] of dt) {
    const n = byId.get(nodeId);
    const f = n.callFrame;
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}:${f.columnNumber}`;
    self.set(key, (self.get(key) || 0) + us);
    total += us;
  }
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 22);
  console.log(`== ${name}: rAF ${fpsBefore} fps; ${(total / 1000).toFixed(0)} ms sampled`);
  for (const [k, us] of top) console.log(`${(us / 1000).toFixed(0).padStart(6)} ms  ${(100 * us / total).toFixed(1).padStart(5)}%  ${k}`);
};
await take('clock-running');
await evaluate('__RIVER_TOWN__.setHour(__RIVER_TOWN__.hour())');
await wait(5000);
await take('clock-stopped');
ws.close();
