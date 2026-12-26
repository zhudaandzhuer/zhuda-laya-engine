// The Prefab workbench in a real browser: it starts with nothing open, takes any directory or any
// .lh / .ls by typed path, by drop and by the system window, shows nested Prefabs and pictures kept in
// different places, saves into the real file without leaving a copy anywhere, adds / nests / copies /
// reorders / removes nodes, and stays one screen.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPrefabEditorServer } from '../packages/compiler/prefab-editor-server.mjs';
import { chromeFixture } from './lib/chrome-fixture.mjs';
import { png } from './lib/neutral-png.mjs';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const base = fsSync.realpathSync.native(
  await fs.mkdtemp(path.join(os.tmpdir(), 'zhuda-workbench-')),
);
const output = path.resolve(
  process.env.EDITOR_WORKBENCH_EVIDENCE_DIR || path.join(base, 'evidence'),
);
await fs.mkdir(output, { recursive: true });

// Two projects of different shapes, the way they lie on an artist's disk.
const alpha = path.join(base, 'games', 'alpha');
const cards = path.join(alpha, 'assets', 'ui', 'cards');
const beta = path.join(base, 'beta');
for (const directory of [
  path.join(cards, 'prefabs'),
  path.join(cards, 'images'),
  path.join(alpha, 'assets', 'art'),
  path.join(beta, 'screens'),
])
  await fs.mkdir(directory, { recursive: true });
const card = {
  _$ver: 1,
  _$id: 'root',
  _$type: 'Sprite',
  name: 'Card',
  width: 200,
  height: 120,
  _$child: [
    // a picture beside prefabs/, one under assets/, one that does not exist
    {
      _$id: 'face',
      _$type: 'Image',
      name: 'Face',
      width: 200,
      height: 120,
      skin: 'images/face.png',
    },
    {
      _$id: 'badge',
      _$type: 'Image',
      name: 'Badge',
      x: 150,
      y: 10,
      width: 40,
      height: 40,
      skin: 'art/badge.png',
    },
    {
      _$id: 'gone',
      _$type: 'Image',
      name: 'Gone',
      width: 10,
      height: 10,
      skin: 'images/missing.png',
    },
  ],
};
const board = {
  _$ver: 1,
  _$id: 'board',
  _$type: 'Sprite',
  name: 'Board',
  width: 640,
  height: 360,
  _$child: [
    { _$id: 'slot0', _$prefab: 'uuid-card', name: 'Slot0', x: 20, y: 30 },
    { _$id: 'slot1', _$prefab: 'uuid-card', name: 'Slot1', x: 320, y: 30 },
    { _$id: 'slot2', _$prefab: 'uuid-nowhere', name: 'Slot2', x: 20, y: 200 },
  ],
};
const screen = {
  _$ver: 1,
  _$id: 'screen',
  _$type: 'Scene',
  name: 'Screen',
  width: 480,
  height: 800,
  _$child: [
    {
      _$id: 'title',
      _$type: 'Text',
      name: 'Title',
      x: 40,
      y: 40,
      width: 400,
      height: 60,
      text: 'Beta',
      color: '#ffffff',
      fontSize: 40,
    },
  ],
};
const cardFile = path.join(cards, 'prefabs', 'Card.lh');
const boardFile = path.join(cards, 'prefabs', 'Board.lh');
const screenFile = path.join(beta, 'screens', 'Screen.ls');
await fs.writeFile(cardFile, json(card));
await fs.writeFile(`${cardFile}.meta`, json({ uuid: 'uuid-card' }));
await fs.writeFile(boardFile, json(board));
await fs.writeFile(path.join(cards, 'images', 'face.png'), png([231, 54, 91, 255]));
await fs.writeFile(path.join(alpha, 'assets', 'art', 'badge.png'), png([39, 205, 123, 255]));
await fs.writeFile(screenFile, json(screen));

async function snapshot() {
  const files = {};
  const walk = async (current) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (file === output) continue;
      if (entry.isDirectory()) await walk(file);
      else
        files[path.relative(base, file).split(path.sep).join('/')] = sha256(
          await fs.readFile(file),
        );
    }
  };
  await walk(base);
  return files;
}

const picked = [];
let nextPick = null;
const editor = await createPrefabEditorServer({
  port: 0,
  locateRoots: [base],
  pickPath: async (kind) => {
    picked.push(kind);
    return nextPick;
  },
});
const { port } = await editor.listening;
const origin = `http://127.0.0.1:${port}/`;
const report = { passed: false, checks: [], limits: [] };
report.limits.push(
  'Desktop Chromium. A drop is delivered as the same DOM event a real drag ends with; the operating',
  "system's own drag and its folder window are not driven by this check (the window is a stub).",
);
let browser;
let shot = 0;
const check = (name, detail = {}) => report.checks.push({ name, ...detail });
const until = async (expression, label, timeoutMs = 20000) => {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      // a navigation in progress has no page to ask yet
      if (await browser.evaluate(expression)) return;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw Error(`Timed out waiting for ${label}${last ? ` (${last.message})` : ''}`);
};
const settle = () =>
  browser.evaluate(
    'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,120))))',
  );
const text = (id) => browser.evaluate(`document.getElementById(${JSON.stringify(id)}).textContent`);
const click = (selector) =>
  browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const picture = async (name) => {
  shot += 1;
  await browser.screenshot(path.join(output, `${String(shot).padStart(2, '0')}-${name}.png`));
};
/** Run something in the page that makes it load another address, and wait for the new page. */
const leaving = async (action, ready, label) => {
  await browser.evaluate('window.__leaving = true');
  await action();
  await until(`!window.__leaving && (${ready})`, label);
  await settle();
};
const loaded = `document.getElementById('status').textContent==='Saved' && !document.body.classList.contains('no-asset')`;
/**
 * Run something that shows another file of the same workspace, and wait for it in the same page:
 * the page is not loaded again, so the panels keep what the artist was looking at.
 */
const staying = async (action, ready, label) => {
  await browser.evaluate('window.__staying = true');
  await action();
  await until(
    `!document.getElementById('stage-panel').hasAttribute('aria-busy') && (${ready})`,
    label,
  );
  assert.equal(
    await browser.evaluate('window.__staying === true'),
    true,
    `${label}: the page must not be loaded again`,
  );
  await settle();
};
const where = () =>
  browser.evaluate(
    `(()=>{const p=new URLSearchParams(location.search);return{root:p.get('root'),prefab:p.get('prefab'),file:document.querySelector('#file-info code')?.textContent||''}})()`,
  );
/** One screen, always: neither html nor body can scroll, whatever is open and however the page is sized. */
async function oneScreen(label) {
  const m = await browser.evaluate(
    `(()=>{const h=document.documentElement,b=document.body;window.scrollTo(9999,9999);b.scrollTop=9999;b.scrollLeft=9999;h.scrollTop=9999;const r=b.getBoundingClientRect();return{vw:innerWidth,vh:innerHeight,html:[h.scrollWidth,h.scrollHeight,h.clientWidth,h.clientHeight],body:[b.scrollWidth,b.scrollHeight,b.clientWidth,b.clientHeight],rect:[r.x,r.y,r.width,r.height],scrolled:[scrollX,scrollY,b.scrollTop,b.scrollLeft,h.scrollTop],overflow:[getComputedStyle(h).overflowX,getComputedStyle(h).overflowY,getComputedStyle(b).overflowX,getComputedStyle(b).overflowY],floats:[...document.querySelectorAll('.float')].filter(e=>getComputedStyle(e).display!=='none').map(e=>{const f=e.getBoundingClientRect();return{id:e.id||e.className,x:f.x,y:f.y,right:f.right,bottom:f.bottom}})}})()`,
  );
  assert.deepEqual(m.overflow, ['hidden', 'hidden', 'hidden', 'hidden'], `${label}: overflow`);
  assert.deepEqual(m.rect, [0, 0, m.vw, m.vh], `${label}: body is exactly the viewport`);
  assert.ok(m.html[0] <= m.vw && m.html[1] <= m.vh, `${label}: html has nothing to scroll`);
  assert.ok(
    m.body[0] <= m.body[2] && m.body[1] <= m.body[3],
    `${label}: body has nothing to scroll`,
  );
  assert.deepEqual(m.scrolled, [0, 0, 0, 0, 0], `${label}: the page does not scroll when told to`);
  for (const float of m.floats)
    assert.ok(
      float.x >= -1 && float.y >= -1 && float.right <= m.vw + 1 && float.bottom <= m.vh + 1,
      `${label}: ${float.id} inside the screen ${JSON.stringify(float)}`,
    );
  check(`one screen: ${label}`, { viewport: [m.vw, m.vh] });
}
/** The DOM event a real drag of files ends with. `entry` stands for a dragged directory. */
const drop = (transferSource) =>
  browser.evaluate(
    `(()=>{const transfer=${transferSource};for(const type of ['dragenter','dragover','drop']){const event=new Event(type,{bubbles:true,cancelable:true});Object.defineProperty(event,'dataTransfer',{value:transfer});window.dispatchEvent(event);if(type==='dragover'){window.__dropEffect=transfer.dropEffect;window.__overlay=getComputedStyle(document.getElementById('drop-overlay')).display}}})()`,
  );
const fileTransfer = (name, bytes) =>
  `(()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),c=>c.charCodeAt(0));const file=new File([bytes],${JSON.stringify(name)});return{types:['Files'],dropEffect:'none',getData:()=>'',files:[file],items:[{kind:'file',getAsFile:()=>file,webkitGetAsEntry:()=>({isFile:true,isDirectory:false,name:file.name})}]}})()`;
const directoryTransfer = (name, children) =>
  `(()=>{const children=${JSON.stringify(children)}.map(c=>({name:c.name,isDirectory:c.kind==='directory',isFile:c.kind!=='directory',file:(ok)=>ok({size:c.size})}));let read=false;const entry={isDirectory:true,isFile:false,name:${JSON.stringify(name)},createReader:()=>({readEntries:(ok)=>{const batch=read?[]:children;read=true;ok(batch)}})};return{types:['Files'],dropEffect:'none',getData:()=>'',files:[],items:[{kind:'file',getAsFile:()=>null,webkitGetAsEntry:()=>entry}]}})()`;

try {
  browser = await chromeFixture();
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const first = browser.waitEvent('Page.loadEventFired');
  await browser.send('Page.navigate', { url: origin });
  await first;
  await until(
    `document.getElementById('status').textContent==='尚未開啟工作區'`,
    'the empty workbench',
  );

  // 1. Nothing is open: the page asks for a directory or a file and shows no panel that has nothing in it.
  assert.equal(
    await browser.evaluate(
      `document.body.classList.contains('no-workspace') && getComputedStyle(document.getElementById('empty-state')).display!=='none' && getComputedStyle(document.getElementById('left-panel')).display==='none' && getComputedStyle(document.getElementById('right-panel')).display==='none'`,
    ),
    true,
    'empty workbench shows only the open card',
  );
  await oneScreen('empty workbench');
  await picture('empty');
  check('starts with nothing open');

  // 2. A typed path of a .lh: its project is found and becomes the workspace.
  const before = await snapshot();
  await browser.evaluate(
    `document.getElementById('empty-path').value=${JSON.stringify(`"${boardFile}"`)}`,
  );
  await leaving(() => click('#empty-open'), loaded, 'the typed Prefab to open');
  let at = await where();
  assert.deepEqual(at, {
    root: alpha,
    prefab: 'assets/ui/cards/prefabs/Board.lh',
    file: boardFile,
  });
  assert.equal(await browser.evaluate(`document.getElementById('workspace-path').value`), alpha);
  check('typed .lh path opens with its own project as the workspace', at);

  // 3. Nested Prefabs are drawn in place, pictures come from where each project keeps them, and what
  //    cannot be found is named instead of stopping the preview.
  const drawn = await browser.evaluate(
    `(()=>{const names=[];const walk=n=>{names.push(n.name);for(let i=0;i<n.numChildren;i++)walk(n.getChildAt(i))};walk(Laya.stage);const links=[...document.querySelectorAll('#tree .link')].map(b=>b.textContent+(b.disabled?' (disabled)':''));return{faces:names.filter(n=>n==='Face').length,badges:names.filter(n=>n==='Badge').length,slots:names.filter(n=>/^Slot/.test(n)).length,links,nodes:document.getElementById('hierarchy-count').textContent,warnings:document.getElementById('warnings').textContent,error:document.getElementById('error').textContent}})()`,
  );
  assert.equal(drawn.error, '');
  assert.deepEqual(
    [drawn.faces, drawn.badges, drawn.slots],
    [2, 2, 3],
    'both resolved references are drawn with their own content',
  );
  assert.deepEqual(drawn.links, ['↗ Card.lh', '↗ Card.lh', '↗ 找不到 (disabled)']);
  assert.match(drawn.warnings, /找不到圖片：images\/missing\.png/);
  assert.match(drawn.warnings, /找不到巢狀 Prefab：Slot2（uuid-nowhere）/);
  const pixels = await browser.evaluate(
    `(async()=>{const c=document.querySelector('#stage canvas'),r=c.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}})()`,
  );
  const page = await browser.screenshot();
  const colourAt = await browser.evaluate(
    `(async()=>{const img=await createImageBitmap(await(await fetch('data:image/png;base64,${page.toString('base64')}')).blob());const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const x=c.getContext('2d');x.drawImage(img,0,0);const at=(px,py)=>[...x.getImageData(Math.round(px),Math.round(py),1,1).data].slice(0,3);const r=${JSON.stringify(pixels)},s=r.width/640;return{face0:at(r.x+(20+60)*s,r.y+(30+90)*s),face1:at(r.x+(320+60)*s,r.y+(30+90)*s),badge0:at(r.x+(20+170)*s,r.y+(30+30)*s)}})()`,
  );
  const near = (actual, expected) =>
    actual.every((value, index) => Math.abs(value - expected[index]) < 10);
  assert.ok(
    near(colourAt.face0, [231, 54, 91]),
    `package-relative picture drawn ${colourAt.face0}`,
  );
  assert.ok(near(colourAt.face1, [231, 54, 91]), `second nested copy drawn ${colourAt.face1}`);
  assert.ok(
    near(colourAt.badge0, [39, 205, 123]),
    `assets-rooted picture drawn ${colourAt.badge0}`,
  );
  await oneScreen('a Prefab is open, both panels open');
  await picture('nested-prefab-open');
  check('nested Prefabs and pictures from two conventions are drawn', { ...drawn, colourAt });

  // 4. Panels fold to an edge tab and come back; the choice survives a reload; the canvas takes the room.
  const shell = () =>
    browser.evaluate(
      `(()=>{const r=document.getElementById('stage-shell').getBoundingClientRect();return{x:r.x,right:r.right,width:r.width}})()`,
    );
  const open = await shell();
  await click('#left-fold');
  await click('#right-fold');
  await settle();
  const folded = await browser.evaluate(
    `['left-panel','right-panel','left-unfold','right-unfold'].map(id=>getComputedStyle(document.getElementById(id)).display!=='none')`,
  );
  assert.deepEqual(folded, [false, false, true, true]);
  assert.ok((await shell()).width >= open.width, 'the canvas is not smaller with the panels away');
  await oneScreen('both panels folded');
  await picture('panels-folded');
  await leaving(() => browser.evaluate('location.reload()'), loaded, 'the reload');
  assert.deepEqual(
    await browser.evaluate(
      `['left-panel','right-panel'].map(id=>getComputedStyle(document.getElementById(id)).display!=='none')`,
    ),
    [false, false],
    'folded panels stay folded after a reload',
  );
  await click('#left-unfold');
  await click('#right-unfold');
  await click('[data-fold="sec-assets"]');
  await settle();
  assert.equal(
    await browser.evaluate(
      `getComputedStyle(document.querySelector('#sec-assets .sec-body')).display==='none' && getComputedStyle(document.querySelector('#sec-hierarchy .sec-body')).display!=='none'`,
    ),
    true,
    'a section folds on its heading and gives its room to the other',
  );
  await click('[data-fold="sec-assets"]');
  await settle();
  check('panels and their sections fold, unfold and remember');

  // 5. Zoom and pan never make the page scroll; "fit" brings the whole asset back.
  const fit = await shell();
  for (let i = 0; i < 6; i += 1) await click('#zoom-in');
  await settle();
  const zoomed = await shell();
  assert.ok(zoomed.width > fit.width * 3, `zoomed in ${zoomed.width} vs ${fit.width}`);
  await oneScreen('zoomed in past the screen');
  await click('#zoom-fit');
  await settle();
  assert.ok(Math.abs((await shell()).width - fit.width) < 1, 'fit restores the view');
  check('zoom keeps the page one screen', { fit: fit.width, zoomed: zoomed.width });

  // 6. An edit is saved into the real file. Nothing else on the disk changes and no copy is made.
  await click('#tree [data-node-id="slot0"]');
  await browser.evaluate(
    `(()=>{const input=[...document.querySelectorAll('#inspector .field')].find(f=>f.querySelector('label').textContent==='X').querySelector('input');input.value='55';input.dispatchEvent(new Event('change',{bubbles:true}))})()`,
  );
  assert.equal(await text('status'), 'Unsaved changes');
  // leaving with unsaved work asks first, and "no" stays
  await browser.evaluate(`window.__asked=0;window.confirm=()=>{window.__asked+=1;return false}`);
  await click('#tree .link');
  await settle();
  assert.equal(await browser.evaluate('window.__asked'), 1, 'unsaved changes are asked about');
  assert.equal(
    (await where()).prefab,
    'assets/ui/cards/prefabs/Board.lh',
    'still on the same file',
  );
  await click('#save');
  await until(
    `document.getElementById('status').textContent.startsWith('Saved · backup')`,
    'the save',
  );
  const after = await snapshot();
  const relative = 'games/alpha/assets/ui/cards/prefabs/Board.lh';
  assert.equal(JSON.parse(await fs.readFile(boardFile, 'utf8'))._$child[0].x, 55);
  assert.deepEqual(
    Object.keys(after).filter((name) => !(name in before)),
    [`${relative}.bak`],
    'the only new file anywhere is the backup beside the original',
  );
  assert.deepEqual(
    Object.keys(before).filter((name) => after[name] !== before[name]),
    [relative],
    'the only changed file is the one that was edited',
  );
  assert.equal(after[`${relative}.bak`], before[relative]);
  check('save writes the real file and makes no copy', { file: boardFile });

  // 7. The link of a nested Prefab opens that Prefab's own file.
  await staying(
    () => click('#tree .link'),
    `${loaded} && /Card\\.lh/.test(document.getElementById('path').textContent)`,
    'the nested Prefab to open',
  );
  at = await where();
  assert.equal(at.file, cardFile);
  check('a nested reference opens its own file', at);

  // 8. A dropped directory becomes the workspace — the real one, found by its content.
  await leaving(
    () => drop(directoryTransfer('beta', [{ name: 'screens', kind: 'directory' }])),
    `document.getElementById('status').textContent==='選一個 Prefab' && /個/.test(document.getElementById('asset-count').textContent)`,
    'the dropped directory to open',
  );
  at = await where();
  assert.deepEqual([at.root, at.prefab], [beta, null]);
  assert.deepEqual(
    await browser.evaluate(
      `[...document.querySelectorAll('#asset-tree .asset-row')].map(r=>r.dataset.path)`,
    ),
    ['screens/Screen.ls'],
    'every Prefab and Scene of the dropped directory is listed',
  );
  await oneScreen('a workspace with nothing selected');
  await picture('dropped-directory');
  check('a dropped directory is the workspace', at);

  // 9. Choosing from the list opens it; a Scene keeps its own design size.
  await staying(() => click('#asset-tree .asset-row.scene'), loaded, 'the Scene to open');
  at = await where();
  assert.equal(at.file, screenFile);
  assert.match(await text('path'), /480×800/);
  check('a Scene opens from the list of the workspace', at);

  // 10. A dropped .lh finds its project by itself, wherever the current workspace is.
  const cardBytes = await fs.readFile(cardFile);
  await browser.evaluate(`window.__leaving = true`);
  await drop(fileTransfer('Card.lh', cardBytes));
  assert.deepEqual(
    await browser.evaluate(`[window.__dropEffect, window.__overlay]`),
    ['link', 'grid'],
    'a drag over the window shows the drop target and asks for a link, not a copy',
  );
  await until(`!window.__leaving && (${loaded})`, 'the dropped Prefab to open');
  await settle();
  at = await where();
  assert.deepEqual(at, { root: alpha, prefab: 'assets/ui/cards/prefabs/Card.lh', file: cardFile });
  assert.deepEqual(await snapshot(), after, 'a drop reads; it leaves nothing on the disk');
  await picture('dropped-prefab');
  check('a dropped .lh opens at its real place', at);

  // 11. Two identical files on the disk: the artist is asked which one, with the full paths.
  await fs.mkdir(path.join(base, 'backup'), { recursive: true });
  const copy = path.join(base, 'backup', 'Card.lh');
  await fs.copyFile(cardFile, copy);
  await drop(fileTransfer('Card.lh', cardBytes));
  await until(`document.getElementById('locate-dialog').open`, 'the chooser');
  const choices = await browser.evaluate(
    `[...document.querySelectorAll('#locate-choices button')].map(b=>b.textContent)`,
  );
  assert.deepEqual(choices.slice(0, 2).sort(), [copy, cardFile].sort());
  await oneScreen('the chooser is open');
  await picture('two-identical-files');
  await leaving(
    () =>
      browser.evaluate(
        `[...document.querySelectorAll('#locate-choices button')].find(b=>b.textContent===${JSON.stringify(copy)}).click()`,
      ),
    loaded,
    'the chosen copy to open',
  );
  at = await where();
  assert.deepEqual([at.root, at.file], [path.join(base, 'backup'), copy]);
  check('identical files are offered by full path', { choices: choices.slice(0, 2) });

  // 12. Something that is nowhere to be found: say so and take a path instead.
  await drop(fileTransfer('Ghost.lh', Buffer.from('{"not":"on this disk"}')));
  await until(`document.getElementById('locate-dialog').open`, 'the not-found dialog');
  assert.match(await text('locate-title'), /找不到「Ghost\.lh」/);
  await browser.evaluate(
    `document.getElementById('locate-path').value=${JSON.stringify(screenFile)}`,
  );
  await leaving(() => click('#locate-open'), loaded, 'the path typed into the dialog');
  assert.equal((await where()).file, screenFile);
  // a file that is not a Prefab or a Scene is refused with its name
  await drop(fileTransfer('notes.txt', Buffer.from('hello')));
  await until(`/notes\\.txt/.test(document.getElementById('error').textContent)`, 'the refusal');
  check('an unknown drop is explained, a wrong file is refused');

  // 13. The system window: a folder, then a file, then a cancel.
  nextPick = alpha;
  await leaving(
    () => click('#workspace-folder'),
    `document.getElementById('status').textContent==='選一個 Prefab'`,
    'the picked folder',
  );
  assert.deepEqual([(await where()).root, (await where()).prefab], [alpha, null]);
  nextPick = boardFile;
  await leaving(() => click('#workspace-file'), loaded, 'the picked file');
  assert.equal((await where()).file, boardFile);
  nextPick = null;
  await click('#workspace-file');
  await until(`document.getElementById('status').textContent==='已取消'`, 'the cancel');
  assert.deepEqual(picked, ['directory', 'file', 'file']);
  check('the system folder and file windows open what was picked');

  // 14. One level up: the same real file, addressed from the parent directory.
  await leaving(() => click('#workspace-up'), loaded, 'the parent workspace');
  at = await where();
  assert.deepEqual(at, {
    root: path.join(base, 'games'),
    prefab: 'alpha/assets/ui/cards/prefabs/Board.lh',
    file: boardFile,
  });
  assert.equal(
    await browser.evaluate(
      `[...document.querySelectorAll('#tree .link')].map(b=>b.textContent)[0]`,
    ),
    '↗ Card.lh',
    'references still resolve from the wider workspace',
  );
  check('the parent directory as the workspace shows the same file', at);

  // 15. One screen at every size, with a Prefab open and the panels as they are.
  for (const [width, height] of [
    [1920, 1080],
    [1280, 720],
    [1024, 768],
    [800, 600],
    [640, 360],
    [390, 844],
    [320, 480],
  ]) {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await settle();
    await oneScreen(`${width}x${height}`);
    const inside = await browser.evaluate(
      `(()=>{const r=document.getElementById('stage-shell').getBoundingClientRect();return r.width>20&&r.height>20&&r.x>=-1&&r.y>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1})()`,
    );
    assert.equal(inside, true, `${width}x${height}: the whole asset is on screen`);
    for (const id of ['save', 'left-unfold', 'left-fold', 'right-unfold', 'right-fold'].filter(
      Boolean,
    )) {
      const reachable = await browser.evaluate(
        `(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e.getClientRects().length)return 'hidden';const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===e||e.contains(hit)})()`,
      );
      assert.notEqual(reachable, false, `${width}x${height}: #${id} can be clicked`);
    }
    if ([1920, 800, 390].includes(width)) await picture(`size-${width}x${height}`);
  }
  check('one screen at seven sizes');

  // 16. Structure: nodes are added, nested, copied, reordered and removed in memory; a save writes the
  //     real file once, and nothing else on the disk changes.
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // a Prefab nothing can refer to (no .meta), and one the editor may only show
  await fs.writeFile(path.join(cards, 'prefabs', 'Plain.lh'), json({ ...card, name: 'Plain' }));
  await fs.writeFile(
    path.join(cards, 'prefabs', 'Vendor.lh'),
    json({ ...card, name: 'Vendor', _$child: [{ _$id: 'x', _$type: 'GButton', name: 'Mystery' }] }),
  );
  const boardUrl = `${origin}?root=${encodeURIComponent(alpha)}&prefab=${encodeURIComponent('assets/ui/cards/prefabs/Board.lh')}`;
  await leaving(
    () => browser.evaluate(`location.href=${JSON.stringify(boardUrl)}`),
    loaded,
    'the Board to open again',
  );
  const beforeStructure = await snapshot();
  const tree = () =>
    browser.evaluate(
      `(()=>({rows:[...document.querySelectorAll('#tree .tree-node')].map(r=>r.dataset.nodeId),selected:document.querySelector('#tree .tree-node.selected')?.dataset.nodeId||'',count:document.getElementById('hierarchy-count').textContent,status:document.getElementById('status').textContent,error:document.getElementById('error').textContent,bar:Object.fromEntries(['node-add','node-duplicate','node-up','node-down','node-delete'].map(id=>[id,!document.getElementById(id).disabled]))}))()`,
    );
  const nodes = (count) =>
    until(
      `document.getElementById('hierarchy-count').textContent===${JSON.stringify(`${count} 個節點`)} && /尚未存檔|Unsaved/.test(document.getElementById('status').textContent)`,
      `${count} nodes`,
    );
  const selectNode = (id) => click(`#tree [data-node-id="${id}"]`);
  const field = (key, value) =>
    browser.evaluate(
      `(()=>{const input=document.querySelector('#inspector [data-field=${JSON.stringify(key)}]');input.value=${JSON.stringify(String(value))};input.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    );
  const key = (name, options = {}, target = 'document.body') =>
    browser.evaluate(
      `${target}.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key: name, bubbles: true, cancelable: true, ...options })}))`,
    );
  const colourAtDesign = async (x, y) => {
    await settle();
    const frame = await browser.evaluate(
      `(()=>{const r=document.querySelector('#stage canvas').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width}})()`,
    );
    const shotBytes = await browser.screenshot();
    return browser.evaluate(
      `(async()=>{const img=await createImageBitmap(await(await fetch('data:image/png;base64,${shotBytes.toString('base64')}')).blob());const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const g=c.getContext('2d');g.drawImage(img,0,0);const r=${JSON.stringify(frame)},s=r.width/640;return[...g.getImageData(Math.round(r.x+${x}*s),Math.round(r.y+${y}*s),1,1).data].slice(0,3)})()`,
    );
  };
  const assetRow = (relative) => `#asset-tree .asset-row[data-path="${relative}"]`;

  // the root is the file itself: it takes children, and cannot be copied, moved or removed
  let now = await tree();
  assert.deepEqual(now.rows, ['board', 'slot0', 'slot1', 'slot2']);
  assert.equal(now.selected, 'board');
  assert.deepEqual(now.bar, {
    'node-add': true,
    'node-duplicate': false,
    'node-up': false,
    'node-down': false,
    'node-delete': false,
  });
  await key('Delete');
  await settle();
  assert.deepEqual((await tree()).rows, now.rows, 'Delete on the root removes nothing');

  // a new node of the chosen type goes under the selected node and is selected
  await browser.evaluate(`document.getElementById('node-type').value='Text'`);
  await click('#node-add');
  await nodes(5);
  now = await tree();
  assert.deepEqual(now.rows, ['board', 'slot0', 'slot1', 'slot2', 'Text']);
  assert.equal(now.selected, 'Text');
  assert.match(now.status, /已新增 Text（在 Board 底下）/);
  assert.equal(
    await browser.evaluate(
      `(()=>{let found=null;const walk=n=>{if(n.name==='Text'&&n.text==='Text')found=n;for(let i=0;i<n.numChildren;i++)walk(n.getChildAt(i))};walk(Laya.stage);return Boolean(found)})()`,
    ),
    true,
    'the new Text is on the canvas',
  );
  check('a new node is added under the selection', { rows: now.rows });

  // a picture of the workspace becomes an Image node: the source gets its logical id, at its real size
  await selectNode('board');
  await click(assetRow('assets/ui/cards/images'));
  await until(
    `document.querySelector(${JSON.stringify(assetRow('assets/ui/cards/images/face.png'))})`,
    'the images folder to list',
  );
  await click(`${assetRow('assets/ui/cards/images/face.png')} .add`);
  await nodes(6);
  now = await tree();
  assert.equal(now.error, '');
  assert.equal(now.selected, 'face');
  assert.deepEqual(
    await browser.evaluate(
      `['skin','width','height'].map(k=>document.querySelector('#inspector [data-field='+JSON.stringify(k)+']').value)`,
    ),
    ['images/face.png', '16', '16'],
  );
  await field('x', 400);
  await field('y', 250);
  await field('width', 64);
  await field('height', 64);
  assert.ok(
    near(await colourAtDesign(432, 282), [231, 54, 91]),
    'the added picture is drawn where it was put',
  );
  // the Skin field takes an id typed by hand; one that leads nowhere is named, not drawn
  await field('skin', 'art/badge.png');
  await until(
    `/Skin → art\\/badge\\.png/.test(document.getElementById('status').textContent)`,
    'the typed skin',
  );
  assert.ok(near(await colourAtDesign(432, 282), [39, 205, 123]), 'the typed id is drawn');
  await field('skin', 'nope/none.png');
  await until(
    `/找不到圖片 nope\\/none\\.png/.test(document.getElementById('status').textContent)`,
    'the missing skin',
  );
  assert.match(await text('warnings'), /找不到圖片：nope\/none\.png/);
  await click('#undo');
  await until(`!/nope/.test(document.getElementById('warnings').textContent)`, 'the undo');
  // a picture chosen in Assets is given to the selected Image
  await selectNode('face');
  await click(assetRow('assets/ui/cards/images/face.png'));
  await until(`document.getElementById('asset-use-image')`, 'the picture actions');
  await click('#asset-use-image');
  await until(
    `/Skin → images\\/face\\.png/.test(document.getElementById('status').textContent)`,
    'the chosen skin',
  );
  assert.ok(near(await colourAtDesign(432, 282), [231, 54, 91]), 'the chosen picture is drawn');
  // …and only to an Image
  await selectNode('Text');
  await click('#asset-use-image');
  await until(
    `/先在階層選一個 Image 節點/.test(document.getElementById('error').textContent)`,
    'the refusal',
  );
  check('a picture is added as an Image and set as a skin by id', { id: 'images/face.png' });

  // another Prefab is nested by reference: its uuid and a placement, never its content
  await selectNode('board');
  assert.equal(
    await browser.evaluate(
      `Boolean(document.querySelector(${JSON.stringify(`${assetRow('assets/ui/cards/prefabs/Board.lh')} .add`)}))`,
    ),
    false,
    'the open Prefab cannot be nested into itself',
  );
  await click(`${assetRow('assets/ui/cards/prefabs/Plain.lh')} .add`);
  await until(
    `/no \\.meta uuid/.test(document.getElementById('error').textContent)`,
    'the Prefab without a uuid',
  );
  assert.equal((await tree()).count, '6 個節點');
  await click(`${assetRow('assets/ui/cards/prefabs/Card.lh')} .add`);
  await nodes(7);
  now = await tree();
  assert.equal(now.error, '');
  assert.equal(now.selected, 'Card');
  assert.deepEqual(
    await browser.evaluate(
      `(()=>{const names=[];const walk=n=>{names.push(n.name);for(let i=0;i<n.numChildren;i++)walk(n.getChildAt(i))};walk(Laya.stage);return[names.filter(n=>n==='Face').length,[...document.querySelectorAll('#tree .link')].filter(b=>b.textContent==='↗ Card.lh').length]})()`,
    ),
    [3, 3],
    'the nested Prefab is drawn with its own content and links to its own file',
  );
  check('a Prefab is nested by reference from Assets');

  // copy (button and Ctrl+D): new ids, a new name among its siblings, right after the original
  await selectNode('slot0');
  await click('#node-duplicate');
  await nodes(8);
  await key('d', { ctrlKey: true });
  await nodes(9);
  now = await tree();
  assert.deepEqual(now.rows, [
    'board',
    'slot0',
    'slot0_copy',
    'slot0_copy_copy',
    'slot1',
    'slot2',
    'Text',
    'face',
    'Card',
  ]);
  assert.equal(now.selected, 'slot0_copy_copy');
  // order: up is drawn earlier; the ends cannot go further
  await selectNode('Text');
  await click('#node-up');
  await until(`/已上移/.test(document.getElementById('status').textContent)`, 'the move');
  now = await tree();
  assert.deepEqual(now.rows.slice(4), ['slot1', 'Text', 'slot2', 'face', 'Card']);
  assert.equal(now.selected, 'Text');
  await selectNode('slot0');
  assert.deepEqual([(await tree()).bar['node-up'], (await tree()).bar['node-down']], [false, true]);
  await selectNode('Card');
  assert.deepEqual([(await tree()).bar['node-up'], (await tree()).bar['node-down']], [true, false]);
  check('nodes are copied and reordered', { rows: now.rows });

  // Delete removes the selected node with its children; undo brings it back; a key typed in a field is
  // that field's own
  await selectNode('slot0_copy_copy');
  await key('Delete');
  await nodes(8);
  now = await tree();
  assert.equal(now.rows.includes('slot0_copy_copy'), false);
  assert.equal(now.selected, 'slot1', 'the next sibling is selected');
  await click('#undo');
  await until(`document.getElementById('hierarchy-count').textContent==='9 個節點'`, 'the undo');
  await click('#redo');
  await until(`document.getElementById('hierarchy-count').textContent==='8 個節點'`, 'the redo');
  await selectNode('slot1');
  await key('Delete', {}, `document.querySelector('#inspector [data-field="name"]')`);
  await key('d', { ctrlKey: true }, `document.querySelector('#inspector [data-field="name"]')`);
  await settle();
  assert.equal((await tree()).count, '8 個節點', 'keys typed into a field do not touch the tree');
  await selectNode('slot2');
  await click('#node-delete');
  await nodes(7);
  await oneScreen('after structure edits');
  await picture('structure-edited');
  check('nodes are deleted, with undo and redo');

  // nothing was written yet; the save writes this one file
  assert.deepEqual(
    await snapshot(),
    beforeStructure,
    'structure edits stay in memory until a save',
  );
  await click('#save');
  await until(
    `document.getElementById('status').textContent.startsWith('Saved · backup')`,
    'the structure save',
  );
  const written = JSON.parse(await fs.readFile(boardFile, 'utf8'));
  assert.deepEqual(
    written._$child.map((child) => [
      child._$id,
      child.name,
      child._$type ?? `prefab:${child._$prefab}`,
    ]),
    [
      ['slot0', 'Slot0', 'prefab:uuid-card'],
      ['slot0_copy', 'Slot0_copy', 'prefab:uuid-card'],
      ['slot1', 'Slot1', 'prefab:uuid-card'],
      ['Text', 'Text', 'Text'],
      ['face', 'face', 'Image'],
      ['Card', 'Card', 'prefab:uuid-card'],
    ],
  );
  assert.deepEqual(written._$child[4], {
    _$id: 'face',
    _$type: 'Image',
    name: 'face',
    x: 400,
    y: 250,
    width: 64,
    height: 64,
    skin: 'images/face.png',
  });
  assert.deepEqual(written._$child[5], {
    _$id: 'Card',
    _$prefab: 'uuid-card',
    name: 'Card',
    x: 0,
    y: 0,
  });
  const afterStructure = await snapshot();
  assert.deepEqual(
    Object.keys(afterStructure).filter((name) => !(name in beforeStructure)),
    [],
    'a structure save makes no new file',
  );
  assert.deepEqual(
    Object.keys(beforeStructure)
      .filter((name) => afterStructure[name] !== beforeStructure[name])
      .sort(),
    [relative, `${relative}.bak`],
    'only the edited Prefab and its backup changed: no picture, no nested Prefab',
  );
  assert.equal(afterStructure[`${relative}.bak`], beforeStructure[relative]);
  await leaving(
    () => browser.evaluate('location.reload()'),
    loaded,
    'the saved structure to reload',
  );
  assert.deepEqual((await tree()).rows, [
    'board',
    'slot0',
    'slot0_copy',
    'slot1',
    'Text',
    'face',
    'Card',
  ]);
  assert.equal(
    await text('warnings'),
    '找不到圖片：images/missing.png',
    'everything that was added is found again: only the picture the fixture lacks is named',
  );
  check('a structure save writes only the real file', { file: boardFile });

  // a file that is only shown offers no structure tools
  //     Opening it from Assets changes the canvas, the Hierarchy and the Inspector; the Assets panel
  //     stays as it is: the same page, the same open folders, the same scroll position.
  const assetsPanel = () =>
    browser.evaluate(
      `(()=>{const host=document.getElementById('asset-tree'),box=host.parentElement;return{top:box.scrollTop,canScroll:box.scrollHeight>box.clientHeight,rows:[...host.querySelectorAll('.asset-row')].map(r=>r.querySelector('.mark').textContent+' '+r.dataset.path)}})()`,
    );
  // a short page makes the list longer than its box
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 400,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await settle();
  await browser.evaluate(
    // part of the way down: at the very end the position also follows the height of the box
    `(()=>{const box=document.getElementById('asset-tree').parentElement;box.scrollTop=48})()`,
  );
  const assetsBefore = await assetsPanel();
  const canvasBefore = await text('path');
  await staying(
    () => click(assetRow('assets/ui/cards/prefabs/Vendor.lh')),
    `document.getElementById('status').textContent==='唯讀預覽'`,
    'the read-only Prefab',
  );
  const assetsAfter = await assetsPanel();
  assert.ok(assetsBefore.canScroll && assetsBefore.top > 0, 'the Assets list was scrolled down');
  assert.deepEqual(assetsAfter, assetsBefore, 'Assets keeps its folders and its scroll position');
  assert.notEqual(await text('path'), canvasBefore, 'the canvas shows the other file');
  assert.match(await text('path'), /Vendor\.lh/);
  assert.equal(
    await browser.evaluate(
      `document.querySelector('#asset-tree .asset-row.selected')?.dataset.path`,
    ),
    'assets/ui/cards/prefabs/Vendor.lh',
    'the row of the open file is marked',
  );
  // Back shows the file before it, still in the same page
  await staying(
    () => browser.evaluate('history.back()'),
    `${loaded} && /Board\\.lh/.test(document.getElementById('path').textContent)`,
    'Back to the Board',
  );
  assert.deepEqual((await assetsPanel()).rows, assetsBefore.rows, 'Back leaves the folders alone');
  await staying(
    () => browser.evaluate('history.forward()'),
    `document.getElementById('status').textContent==='唯讀預覽'`,
    'Forward to the read-only Prefab',
  );
  await browser.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await settle();
  check('another file opens in the same page and Assets stays where it was', {
    rows: assetsAfter.rows.length,
    top: assetsAfter.top,
  });
  assert.deepEqual(
    await browser.evaluate(
      `[getComputedStyle(document.getElementById('node-bar')).display,[...document.querySelectorAll('#asset-tree .asset-row .add')].filter(e=>getComputedStyle(e).display!=='none').length,document.querySelector('#inspector [data-field="name"]').disabled]`,
    ),
    ['none', 0, true],
  );
  await selectNode('x');
  await key('Delete');
  await key('d', { ctrlKey: true });
  await settle();
  assert.equal((await tree()).count, '2 個節點', 'a read-only file keeps its nodes');
  check('a read-only file has no structure tools');

  // 17. A folder of the tree becomes the workspace only when asked by name from its right-click menu:
  //     a double click is two clicks and leaves the workspace alone.
  const menuState = () =>
    browser.evaluate(
      `(()=>{const m=document.getElementById('context-menu'),r=m.getBoundingClientRect();return{open:!m.hidden&&getComputedStyle(m).display!=='none',head:m.querySelector('.menu-head')?.textContent||'',items:[...m.querySelectorAll('button')].map(b=>b.textContent+(b.disabled?' (off)':'')),inside:r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,focused:document.activeElement?.textContent||''}})()`,
    );
  const rightClick = (selector, x, y) =>
    browser.evaluate(
      `(()=>{const row=document.querySelector(${JSON.stringify(selector)}),r=row.getBoundingClientRect();return row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:${x ?? 'r.x+20'},clientY:${y ?? 'r.y+6'}}))})()`,
    );
  const menuItem = (label) =>
    browser.evaluate(
      `[...document.querySelectorAll('#context-menu button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`,
    );
  const prefabsFolder = assetRow('assets/ui/cards/prefabs');
  await browser.evaluate(
    `(()=>{window.__stayed=true;const row=document.querySelector(${JSON.stringify(prefabsFolder)});row.click();row.click();row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}))})()`,
  );
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(
    await browser.evaluate('window.__stayed'),
    true,
    'a double click does not leave the page',
  );
  assert.equal((await where()).root, alpha, 'a double click does not change the workspace');
  assert.equal(
    await rightClick(prefabsFolder),
    false,
    'the row takes the right click: the browser menu does not open',
  );
  let menu = await menuState();
  assert.equal(menu.open, true);
  assert.equal(menu.head, 'prefabs');
  assert.deepEqual(menu.items, ['收合', '設為工作區目錄', '複製路徑']);
  assert.equal(menu.focused, '收合', 'the menu can be used from the keyboard');
  await key('ArrowDown');
  assert.equal((await menuState()).focused, '設為工作區目錄');
  await key('Escape');
  assert.equal((await menuState()).open, false, 'Escape closes the menu');
  assert.equal((await where()).root, alpha);
  // asked for at the far corner, the menu is still whole on the one screen
  await rightClick(prefabsFolder, 1439, 899);
  menu = await menuState();
  assert.deepEqual([menu.open, menu.inside], [true, true]);
  await oneScreen('the right-click menu at the corner');
  await picture('right-click-menu');
  await browser.evaluate(
    `document.getElementById('right-panel').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`,
  );
  assert.equal((await menuState()).open, false, 'a press elsewhere closes the menu');
  // what a row offers follows what it is and whether the open file can be changed
  await rightClick(assetRow('assets/ui/cards/prefabs/Card.lh'));
  assert.deepEqual((await menuState()).items, ['開啟', '以巢狀 Prefab 加入 (off)', '複製路徑']);
  await key('Delete');
  await settle();
  assert.equal(
    (await tree()).count,
    '2 個節點',
    'a key pressed in the menu does not reach the tree',
  );
  await key('Escape');
  await rightClick(assetRow('assets/ui/cards/prefabs/Vendor.lh'));
  assert.deepEqual((await menuState()).items, [
    '開啟 (off)',
    '以巢狀 Prefab 加入 (off)',
    '複製路徑',
  ]);
  await key('Escape');
  // the named item is what changes the workspace
  await rightClick(prefabsFolder);
  await leaving(
    () => menuItem('設為工作區目錄'),
    `document.getElementById('status').textContent==='選一個 Prefab' && /個/.test(document.getElementById('asset-count').textContent)`,
    'the folder chosen from the menu',
  );
  at = await where();
  assert.deepEqual([at.root, at.prefab], [path.join(cards, 'prefabs'), null]);
  check('a folder becomes the workspace from its right-click menu, never by a double click', at);

  assert.deepEqual(browser.errors, []);
  report.passed = true;
  console.log(`PASS: ${report.checks.length} workbench checks; ${output}`);
} catch (error) {
  report.failure = String(error.stack || error);
  if (browser) await browser.screenshot(path.join(output, 'failure.png')).catch(() => {});
  throw error;
} finally {
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await editor.close();
}
