// Reloads the phone's game tab with each query in turn and measures it.
// Usage: node phone-measure.mjs 'music=0' 'music=0&off=foliage' ...
const list = await (await fetch('http://127.0.0.1:9333/json')).json();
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
const results = [];
for (const query of process.argv.slice(2)) {
  await send('Page.navigate', { url: 'http://localhost:8892/index.html?' + query });
  await wait(3000);
  const ready = await evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r ? {ready: r.ready, error: r.error && r.error.slice(0, 300), load: r.loadSeconds, frameMs: r.frameMs, renderer: r.renderer} : null); else setTimeout(tick, 500); }; tick(); })`);
  // Let it run as a player would see it, then read the HUD's own frame rate twice.
  await wait(10000);
  const hud1 = await evaluate(`(document.body.innerText.match(/(\\d+) FPS/) || [])[1]`);
  await wait(4000);
  const hud2 = await evaluate(`(document.body.innerText.match(/(\\d+) FPS/) || [])[1]`);
  const gpu = [];
  for (let i = 0; i < 3; i++) gpu.push(await evaluate('window.__RIVER_TOWN__.gpuCost(2, 60)'));
  const row = { query, ready, hudFps: [hud1, hud2], gpuMs: gpu, lod: await evaluate('window.__RIVER_TOWN__.lod()') };
  console.log(JSON.stringify(row));
  results.push(row);
}
ws.close();
