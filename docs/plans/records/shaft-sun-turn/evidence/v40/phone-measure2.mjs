// Measures the game on the phone, one fresh tab a pass (closed afterwards), so
// memory does not pile up across reloads. Touches only tabs it opens itself
// (and closes the old game tab given as --close <id>).
// Usage: node phone-measure2.mjs [--close id] webgpu:music=0 webgl:music=0 ...
const DEVTOOLS = 'http://127.0.0.1:9333';
const args = process.argv.slice(2);
if (args[0] === '--close') {
  await fetch(`${DEVTOOLS}/json/close/${args[1]}`);
  args.splice(0, 2);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(url) {
  const list = await (await fetch(`${DEVTOOLS}/json`)).json();
  const tab = list.find((t) => t.type === 'page' && t.url.startsWith('http://localhost:8892/'));
  if (!tab) throw Error('no game tab: open http://localhost:8892/zhuda-notices/branding.json on the phone first');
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
  return { tab, ws, send, evaluate };
}
for (const pass of args) {
  const [backend, query, view] = pass.split(':');
  const page = await open();
  await page.send('Page.navigate', { url: 'http://localhost:8892/zhuda-notices/branding.json' });
  await wait(6000);
  if (backend === 'webgl') await page.evaluate(`sessionStorage.setItem('zhuda-backend-retry', 'measuring WebGL on the phone')`);
  await page.send('Page.navigate', { url: 'http://localhost:8892/index.html?' + query });
  await wait(3000);
  const ready = await page.evaluate(`new Promise((resolve) => { const t0 = performance.now(); const tick = () => { const r = window.__RIVER_TOWN__; if ((r && (r.ready || r.error)) || performance.now() - t0 > 150000) resolve(r ? {ready: r.ready, error: r.error && r.error.slice(0, 300), load: r.loadSeconds, frameMs: r.frameMs, renderer: r.renderer, size: [innerWidth, innerHeight, devicePixelRatio], canvas: [document.querySelector('canvas')?.width, document.querySelector('canvas')?.height]} : null); else setTimeout(tick, 500); }; tick(); })`);
  await wait(10000);
  const hud1 = await page.evaluate(`(document.body.innerText.match(/(\\d+) FPS[^\\n]*/) || [])[0]`);
  await wait(4000);
  const hud2 = await page.evaluate(`(document.body.innerText.match(/(\\d+) FPS[^\\n]*/) || [])[0]`);
  const gpu = [];
  for (let i = 0; i < 3; i++) gpu.push(await page.evaluate('window.__RIVER_TOWN__.gpuCost(2, 40)'));
  console.log(JSON.stringify({ backend, query, ready, hud: [hud1, hud2], gpuMs: gpu }));
  await page.send('Page.navigate', { url: 'http://localhost:8892/zhuda-notices/branding.json' });
  page.ws.close();
  await wait(4000);
}
