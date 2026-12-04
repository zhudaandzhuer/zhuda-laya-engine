// Evaluates an expression in the phone's game tab (only the tab served from localhost:8892).
// Usage: node phone.mjs '<expression>'   |   node phone.mjs --shot out.png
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
const timer = setTimeout(() => (console.log('TIMEOUT'), process.exit(3)), Number(process.env.PHONE_TIMEOUT || 120000));
if (process.argv[2] === '--shot') {
  const out = await send('Page.captureScreenshot', { format: 'png' });
  if (!out.result) throw Error(JSON.stringify(out.error));
  (await import('node:fs')).writeFileSync(process.argv[3], Buffer.from(out.result.data, 'base64'));
  console.log(process.argv[3]);
} else {
  const out = await send('Runtime.evaluate', { expression: process.argv[2], awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(out.result?.result?.value ?? out.result?.exceptionDetails ?? out.error));
}
clearTimeout(timer);
ws.close();
