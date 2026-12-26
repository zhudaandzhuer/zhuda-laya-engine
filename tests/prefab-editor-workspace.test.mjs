import { authorizedFetch } from './helpers/editor-request.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  detectWorkspaceRoot,
  findPrefabsByUuid,
  findStaticAssets,
  listWorkspaceDirectory,
  locateDropped,
  normalizeEnteredPath,
  prefabUuid,
  resolveAssetIds,
  resolveWorkspaceTarget,
  suggestAssetId,
} from '../packages/compiler/editor-workspace.mjs';
import {
  createPrefabEditorServer,
  parsePrefabEditorArgs,
  validatePrefabHierarchy,
} from '../packages/compiler/prefab-editor-server.mjs';
import { editorHtml } from '../packages/compiler/prefab-editor-page.mjs';

const real = (file) => fsSync.realpathSync.native(file);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const card = (name = 'Card') => ({
  _$ver: 1,
  _$id: 'root',
  _$type: 'Sprite',
  name,
  width: 200,
  height: 120,
  _$child: [
    {
      _$id: 'face',
      _$type: 'Image',
      name: 'Face',
      width: 200,
      height: 120,
      skin: 'images/face.png',
    },
    { _$id: 'badge', _$type: 'Image', name: 'Badge', x: 8, y: 8, skin: 'art/badge.png' },
    { _$id: 'gone', _$type: 'Image', name: 'Gone', skin: 'images/missing.png' },
  ],
});
const board = () => ({
  _$ver: 1,
  _$id: 'board',
  _$type: 'Sprite',
  name: 'Board',
  width: 640,
  height: 360,
  _$child: [
    { _$id: 'slot0', _$prefab: 'uuid-card', name: 'Slot0', x: 10, y: 20 },
    { _$id: 'slot1', _$prefab: 'uuid-nowhere', name: 'Slot1', x: 300, y: 20 },
  ],
});

/**
 * Two projects of different shapes under one parent, as on an artist's disk:
 *   <base>/games/alpha            — has assets/, a package (ui/cards) with images/ beside prefabs/
 *   <base>/loose                  — no project marker at all, one stray Prefab
 */
async function makeDisk() {
  const base = real(await fs.mkdtemp(path.join(os.tmpdir(), 'zhuda-workbench-')));
  const alpha = path.join(base, 'games', 'alpha');
  const cards = path.join(alpha, 'assets', 'ui', 'cards');
  await fs.mkdir(path.join(cards, 'prefabs'), { recursive: true });
  await fs.mkdir(path.join(cards, 'images'), { recursive: true });
  await fs.mkdir(path.join(alpha, 'assets', 'art'), { recursive: true });
  await fs.mkdir(path.join(alpha, 'node_modules', 'dep'), { recursive: true });
  await fs.mkdir(path.join(alpha, '.cache'), { recursive: true });
  await fs.writeFile(path.join(cards, 'prefabs', 'Card.lh'), json(card()));
  await fs.writeFile(path.join(cards, 'prefabs', 'Card.lh.meta'), json({ uuid: 'uuid-card' }));
  await fs.writeFile(path.join(cards, 'prefabs', 'Board.lh'), json(board()));
  await fs.writeFile(path.join(cards, 'images', 'face.png'), 'face');
  await fs.writeFile(path.join(alpha, 'assets', 'art', 'badge.png'), 'badge');
  await fs.writeFile(
    path.join(alpha, 'assets', 'Main.ls'),
    json({ ...card('Main'), _$type: 'Scene' }),
  );
  await fs.writeFile(path.join(alpha, 'assets', 'old.lh.bak'), 'backup');
  await fs.writeFile(path.join(alpha, 'node_modules', 'dep', 'Dep.lh'), json(card('Dep')));
  await fs.writeFile(path.join(alpha, '.cache', 'Hidden.lh'), json(card('Hidden')));
  await fs.mkdir(path.join(base, 'loose'), { recursive: true });
  await fs.writeFile(path.join(base, 'loose', 'Stray.lh'), json(card('Stray')));
  return { base, alpha, cards, cardFile: path.join(cards, 'prefabs', 'Card.lh') };
}

/** Every file below a directory with its content hash: what "nothing was copied" is measured against. */
async function snapshot(directory) {
  const files = {};
  const walk = async (current) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(file);
      else
        files[path.relative(directory, file).split(path.sep).join('/')] = sha256(
          await fs.readFile(file),
        );
    }
  };
  await walk(directory);
  return files;
}

const startEditor = (options = {}) =>
  createPrefabEditorServer({ port: 0, bundle: '// test bundle', ...options });
async function call(editor, base, route, body) {
  const response = await authorizedFetch(
    editor,
    `${base}${route}`,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  return { status: response.status, body: await response.json() };
}

test('an entered path is forgiving about quotes and file:// but must be absolute', async () => {
  const { cardFile } = await makeDisk();
  assert.equal(normalizeEnteredPath(`  "${cardFile}"  `), path.normalize(cardFile));
  assert.equal(normalizeEnteredPath(pathToFileURL(cardFile).href), path.normalize(cardFile));
  assert.throws(() => normalizeEnteredPath('assets/prefabs/Card.lh'), /full path/);
  assert.throws(() => normalizeEnteredPath('   '), /path is required/);
  assert.throws(() => normalizeEnteredPath(42), /path is required/);
});

test('a dropped Prefab finds its own workspace; a directory is the workspace', async () => {
  const { base, alpha, cardFile } = await makeDisk();
  assert.deepEqual(detectWorkspaceRoot(cardFile), { root: alpha, reason: 'assets folder' });
  assert.deepEqual(resolveWorkspaceTarget(cardFile), {
    root: alpha,
    prefab: 'assets/ui/cards/prefabs/Card.lh',
    reason: 'assets folder',
  });
  // no project marker anywhere above it: the file's own folder
  const stray = path.join(base, 'loose', 'Stray.lh');
  assert.deepEqual(resolveWorkspaceTarget(stray), {
    root: path.join(base, 'loose'),
    prefab: 'Stray.lh',
    reason: 'own folder',
  });
  // a project marker without an assets/ folder
  const tool = path.join(base, 'tool');
  await fs.mkdir(path.join(tool, 'ui', 'deep'), { recursive: true });
  await fs.writeFile(path.join(tool, 'package.json'), '{}');
  await fs.writeFile(path.join(tool, 'ui', 'deep', 'Panel.lh'), json(card('Panel')));
  assert.deepEqual(resolveWorkspaceTarget(path.join(tool, 'ui', 'deep', 'Panel.lh')), {
    root: tool,
    prefab: 'ui/deep/Panel.lh',
    reason: 'package.json',
  });
  // any directory, however deep or shallow, is taken as given
  assert.deepEqual(resolveWorkspaceTarget(base), { root: base, prefab: null, reason: 'directory' });
  assert.deepEqual(resolveWorkspaceTarget(path.join(alpha, 'assets', 'ui')), {
    root: path.join(alpha, 'assets', 'ui'),
    prefab: null,
    reason: 'directory',
  });
  assert.throws(() => resolveWorkspaceTarget(path.join(base, 'nothing-here')), /Nothing at/);
  assert.throws(
    () => resolveWorkspaceTarget(path.join(alpha, 'assets', 'art', 'badge.png')),
    /directory, a \.lh Prefab or a \.ls Scene/,
  );
});

test('the workspace tree lists one level and keeps private files out', async () => {
  const { alpha } = await makeDisk();
  const top = await listWorkspaceDirectory(alpha);
  assert.deepEqual(
    top.entries.map((entry) => [entry.name, entry.kind]),
    [
      ['assets', 'directory'],
      ['node_modules', 'directory'],
    ],
  );
  const prefabs = await listWorkspaceDirectory(alpha, 'assets/ui/cards/prefabs');
  assert.deepEqual(
    prefabs.entries.map((entry) => [entry.path, entry.kind]),
    [
      ['assets/ui/cards/prefabs/Board.lh', 'prefab'],
      ['assets/ui/cards/prefabs/Card.lh', 'prefab'],
    ],
    'the .meta sidecar is not a row of its own',
  );
  assert.ok(prefabs.entries.every((entry) => entry.bytes > 0));
  const assets = await listWorkspaceDirectory(alpha, 'assets');
  assert.deepEqual(
    assets.entries.map((entry) => entry.name).sort(),
    ['Main.ls', 'art', 'ui'],
    'a .bak backup is not listed',
  );
  await assert.rejects(listWorkspaceDirectory(alpha, '../..'), /escapes|Private|relative/);
  await assert.rejects(listWorkspaceDirectory(alpha, '.cache'), /Private/);
  await assert.rejects(listWorkspaceDirectory(alpha, 'assets\\ui'), /workspace-relative/);
});

test('every Prefab and Scene of a workspace is found, dependencies and hidden folders are not', async () => {
  const { base, alpha } = await makeDisk();
  assert.deepEqual(
    findStaticAssets(alpha).entries.map((entry) => `${entry.kind} ${entry.path}`),
    [
      'scene assets/Main.ls',
      'prefab assets/ui/cards/prefabs/Board.lh',
      'prefab assets/ui/cards/prefabs/Card.lh',
    ],
  );
  // the parent directory as the workspace sees both projects
  const all = findStaticAssets(base);
  assert.equal(all.complete, true);
  assert.deepEqual(
    all.entries.map((entry) => entry.path),
    [
      'games/alpha/assets/Main.ls',
      'games/alpha/assets/ui/cards/prefabs/Board.lh',
      'games/alpha/assets/ui/cards/prefabs/Card.lh',
      'loose/Stray.lh',
    ],
  );
  assert.equal(findStaticAssets(base, { limit: 2 }).complete, false, 'a cut-off list says so');
});

test('picture ids resolve to where each project keeps them', async () => {
  const { base, alpha } = await makeDisk();
  const ids = ['images/face.png', 'art/badge.png', 'images/missing.png', 'https://cdn.test/x.png'];
  assert.deepEqual(resolveAssetIds(alpha, 'assets/ui/cards/prefabs/Card.lh', ids), {
    // relative to the Prefab's package (the folder that holds prefabs/ and images/)
    'images/face.png': 'assets/ui/cards/images/face.png',
    // relative to the project's assets/ root
    'art/badge.png': 'assets/art/badge.png',
    'images/missing.png': null,
  });
  // the same ids from a workspace two levels up still land on the same files
  assert.deepEqual(
    resolveAssetIds(base, 'games/alpha/assets/ui/cards/prefabs/Card.lh', ids)['art/badge.png'],
    'games/alpha/assets/art/badge.png',
  );
  // an id may not climb out of the workspace
  assert.deepEqual(resolveAssetIds(alpha, 'assets/Main.ls', ['../../loose/Stray.lh']), {
    '../../loose/Stray.lh': null,
  });
});

test('a nested Prefab reference is found by the uuid of its .meta file', async () => {
  const { alpha } = await makeDisk();
  assert.deepEqual(
    findPrefabsByUuid(alpha, ['uuid-card', 'uuid-nowhere'], {
      near: 'assets/ui/cards/prefabs/Board.lh',
    }),
    { 'uuid-card': 'assets/ui/cards/prefabs/Card.lh' },
  );
  assert.doesNotThrow(() => validatePrefabHierarchy(board()));
  assert.throws(
    () => validatePrefabHierarchy({ _$id: 'r', _$prefab: 'uuid-card', name: 'Root' }),
    /unsupported|root/i,
    'the root of a file cannot itself be a reference',
  );
});

test('a dropped item is located on disk by its content, never by a copy', async () => {
  const { base, alpha, cardFile } = await makeDisk();
  const bytes = await fs.readFile(cardFile);
  const before = await snapshot(base);
  const file = { kind: 'file', name: 'Card.lh', size: bytes.length, sha256: sha256(bytes) };
  const one = await locateDropped(file, { roots: [base] });
  assert.deepEqual(one.matches, [cardFile]);
  assert.equal(one.complete, true);

  // same name, other content elsewhere: not the dropped file
  await fs.mkdir(path.join(base, 'other'), { recursive: true });
  await fs.writeFile(path.join(base, 'other', 'Card.lh'), json(card('Different')));
  assert.deepEqual((await locateDropped(file, { roots: [base] })).matches, [cardFile]);

  // a byte-identical copy elsewhere: both are returned and the artist chooses
  await fs.mkdir(path.join(base, 'backup'), { recursive: true });
  await fs.copyFile(cardFile, path.join(base, 'backup', 'Card.lh'));
  assert.deepEqual(
    (await locateDropped(file, { roots: [base] })).matches.sort(),
    [path.join(base, 'backup', 'Card.lh'), cardFile].sort(),
  );

  // a directory is recognised by its first-level content
  const directory = {
    kind: 'directory',
    name: 'alpha',
    children: [
      { name: 'assets', kind: 'directory' },
      { name: 'node_modules', kind: 'directory' },
    ],
  };
  assert.deepEqual((await locateDropped(directory, { roots: [base] })).matches, [alpha]);
  assert.deepEqual(
    (
      await locateDropped(
        { ...directory, children: [{ name: 'not-in-there', kind: 'directory' }] },
        { roots: [base] },
      )
    ).matches,
    [],
  );
  // the root that is searched can itself be what was dropped
  assert.deepEqual(
    (
      await locateDropped(
        { kind: 'directory', name: path.basename(base), children: [] },
        { roots: [base] },
      )
    ).matches,
    [base],
  );
  await assert.rejects(
    locateDropped({ kind: 'file', name: '../Card.lh', size: 1 }),
    /dropped name/,
  );
  await assert.rejects(locateDropped({ kind: 'file', name: 'Card.lh' }), /file size/);
  await assert.rejects(locateDropped({ kind: 'link', name: 'Card.lh' }), /file or a directory/);

  // A first place that is deeper than the walk goes does not stop the next place from being searched:
  // the answer is still found, and it says that not everything was looked at.
  const deep = path.join(base, 'deep', 'a', 'b', 'c', 'd');
  await fs.mkdir(deep, { recursive: true });
  const shallow = await locateDropped(file, {
    roots: [path.join(base, 'deep'), path.join(alpha, 'assets', 'ui', 'cards')],
    maxDepth: 1,
  });
  assert.deepEqual(shallow.matches, [cardFile]);
  assert.equal(shallow.complete, false);
  // The search goes outwards and ends at the first level with a match: the copy in backup/ holds the
  // same bytes, and it is not offered while the level around the project has the file.
  const outwards = await locateDropped(file, { roots: [[alpha], [base]] });
  assert.deepEqual(outwards.matches, [cardFile]);
  assert.equal(outwards.complete, false, 'the outer level was not looked at');
  // nothing near: the outer level is searched and both copies there are offered
  const farther = await locateDropped(file, { roots: [[path.join(base, 'loose')], [base]] });
  assert.deepEqual(farther.matches.sort(), [path.join(base, 'backup', 'Card.lh'), cardFile].sort());
  assert.equal(farther.complete, true);
  // out of time before anything was read: nothing found, and it says so
  const hurried = await locateDropped(file, { roots: [base], budgetMs: -1 });
  assert.deepEqual([hurried.matches, hurried.complete], [[], false]);

  // looking never writes: only the two files this test added are new
  const after = await snapshot(base);
  assert.deepEqual(
    Object.keys(after)
      .filter((name) => !(name in before))
      .sort(),
    ['backup/Card.lh', 'other/Card.lh'],
  );
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], name);
});

test('the command line takes any path, a project with a prefab, or nothing', async () => {
  const { alpha, cardFile } = await makeDisk();
  const fromFile = parsePrefabEditorArgs([cardFile, '--port', '9123']);
  assert.equal(fromFile.projectRoot, alpha);
  assert.equal(fromFile.prefab, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(fromFile.port, 9123);
  const fromDirectory = parsePrefabEditorArgs([alpha]);
  assert.equal(fromDirectory.projectRoot, alpha);
  assert.equal(fromDirectory.prefab ?? null, null);
  const empty = parsePrefabEditorArgs([]);
  assert.equal(empty.projectRoot ?? null, null);
  assert.equal(empty.prefab ?? null, null);
  const classic = parsePrefabEditorArgs(['--project', alpha, '--prefab', 'assets/Main.ls']);
  assert.equal(real(classic.projectRoot), alpha);
  assert.equal(classic.prefab, 'assets/Main.ls');
  assert.throws(() => parsePrefabEditorArgs([cardFile, '--project', alpha]), /either a PATH/);
  assert.throws(() => parsePrefabEditorArgs([path.join(alpha, 'nope')]), /Nothing at/);
});

test('the page is one screen: html and body are the viewport and never scroll', () => {
  const html = editorHtml(['laya.js'], '', 'token');
  assert.match(
    html,
    /html,body\{[^}]*width:100vw;height:100vh;[^}]*overflow:hidden/,
    'html and body are exactly the viewport and clip',
  );
  assert.match(html, /body\{position:fixed;inset:0/);
  for (const id of [
    'left-panel',
    'left-fold',
    'left-unfold',
    'right-panel',
    'right-fold',
    'right-unfold',
    'sec-hierarchy',
    'sec-assets',
    'tree',
    'asset-tree',
    'inspector',
    'workspace-path',
    'workspace-open',
    'workspace-folder',
    'workspace-file',
    'workspace-up',
    'empty-path',
    'drop-overlay',
    'locate-dialog',
    'zoom-fit',
  ])
    assert.ok(html.includes(`id="${id}"`), `page has #${id}`);
  assert.match(html, /<aside class="float side left" id="left-panel"/);
  assert.match(html, /<aside class="float side right inspector" id="right-panel"/);
});

test('the editor starts empty, opens any directory or file where it is, and saves into that real file', async (t) => {
  const { base, alpha, cardFile } = await makeDisk();
  const picked = [];
  const editor = await startEditor({
    locateRoots: [base],
    pickPath: async (kind) => {
      picked.push(kind);
      return kind === 'file' ? cardFile : alpha;
    },
  });
  t.after(() => editor.close());
  const { port } = await editor.listening;
  const origin = `http://127.0.0.1:${port}`;

  // nothing open yet
  assert.deepEqual((await call(editor, origin, '/api/workspace')).body, {
    root: null,
    prefab: null,
    canSwitch: true,
    separator: path.sep,
  });
  assert.equal((await call(editor, origin, '/api/prefab')).status, 400);
  assert.equal((await call(editor, origin, '/api/tree')).status, 400);
  const page = await authorizedFetch(editor, `${origin}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /class="no-asset no-workspace"/);

  // a Prefab path: its project becomes the workspace and it is selected
  const opened = await call(editor, origin, '/api/workspace/open', { path: cardFile });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.root, alpha);
  assert.equal(opened.body.prefab, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(opened.body.reason, 'assets folder');
  assert.equal(editor.projectRoot, alpha);
  assert.equal(editor.prefabFile, cardFile);

  const loaded = (await call(editor, origin, '/api/prefab')).body;
  assert.equal(loaded.file, cardFile, 'the page is told the real location');
  assert.equal(loaded.path, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(loaded.editable, true);
  assert.deepEqual(loaded.assets, {
    'images/face.png': 'assets/ui/cards/images/face.png',
    'art/badge.png': 'assets/art/badge.png',
    'images/missing.png': null,
  });
  const picture = await authorizedFetch(
    editor,
    `${origin}/__project/assets/ui/cards/images/face.png`,
  );
  assert.equal(picture.status, 200);
  assert.equal(await picture.text(), 'face');
  assert.equal(
    (await authorizedFetch(editor, `${origin}/__project/assets/old.lh.bak`)).status,
    403,
    'a backup is not served',
  );

  // saving changes exactly that file (and writes its .bak beside it); nothing else appears anywhere
  const before = await snapshot(base);
  const edited = { ...loaded.prefab, name: 'Card edited' };
  const saved = await call(editor, origin, '/api/save', {
    root: alpha,
    path: loaded.path,
    baseRevision: loaded.revision,
    prefab: edited,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.file, cardFile);
  assert.equal(JSON.parse(await fs.readFile(cardFile, 'utf8')).name, 'Card edited');
  const after = await snapshot(base);
  const relative = 'games/alpha/assets/ui/cards/prefabs/Card.lh';
  assert.deepEqual(
    Object.keys(after).filter((name) => !(name in before)),
    [`${relative}.bak`],
    'the only new file is the backup beside the original',
  );
  assert.deepEqual(
    Object.keys(before).filter((name) => after[name] !== before[name]),
    [relative],
    'the only changed file is the original itself',
  );
  assert.equal(after[`${relative}.bak`], before[relative], 'the backup is the previous content');
  assert.equal(
    (await fs.readdir(os.tmpdir())).some((name) => name === 'Card.lh'),
    false,
    'no copy in the temporary folder',
  );

  // a nested reference loads, stays editable, and names the file it points at
  const boardLoaded = (
    await call(
      editor,
      origin,
      `/api/prefab?prefab=${encodeURIComponent('assets/ui/cards/prefabs/Board.lh')}`,
    )
  ).body;
  assert.equal(boardLoaded.editable, true);
  assert.equal(boardLoaded.linked['uuid-card'].path, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(boardLoaded.linked['uuid-card'].prefab.name, 'Card edited');
  assert.equal(boardLoaded.linked['uuid-nowhere'], null);

  // the tree and the whole-workspace list
  const tree = (await call(editor, origin, '/api/tree?dir=assets')).body;
  assert.deepEqual(tree.entries.map((entry) => entry.name).sort(), ['Main.ls', 'art', 'ui']);
  const statics = (await call(editor, origin, '/api/statics')).body;
  assert.equal(statics.entries.length, 3);

  // one level up: the same file, now addressed from the parent directory
  const up = (await call(editor, origin, '/api/workspace/up', {})).body;
  assert.equal(up.root, path.join(base, 'games'));
  assert.equal(up.prefab, 'alpha/assets/ui/cards/prefabs/Board.lh');
  assert.equal(editor.prefabFile, path.join(alpha, 'assets', 'ui', 'cards', 'prefabs', 'Board.lh'));

  // a page that still believes in the previous workspace may not load or save through the new one
  const stale = await call(editor, origin, '/api/save', {
    root: alpha,
    path: 'assets/ui/cards/prefabs/Card.lh',
    baseRevision: saved.body.revision,
    prefab: { ...edited, name: 'wrong place' },
  });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /workspace is now/);
  assert.equal(JSON.parse(await fs.readFile(cardFile, 'utf8')).name, 'Card edited');
  assert.equal(
    (await call(editor, origin, `/api/prefab?root=${encodeURIComponent(alpha)}`)).status,
    409,
  );

  // a directory by name, with a Prefab of it selected
  const again = await call(editor, origin, '/api/workspace/open', {
    root: base,
    prefab: 'loose/Stray.lh',
  });
  assert.equal(again.body.root, base);
  assert.equal(again.body.prefab, 'loose/Stray.lh');
  assert.equal(
    (await call(editor, origin, '/api/prefab')).body.file,
    path.join(base, 'loose', 'Stray.lh'),
  );
  assert.equal(
    (await call(editor, origin, '/api/workspace/open', { root: cardFile })).status,
    400,
    'a workspace is a directory',
  );
  assert.equal(
    (await call(editor, origin, '/api/workspace/open', { root: base, prefab: '../escape.lh' }))
      .status,
    400,
  );
  assert.equal(
    (await call(editor, origin, '/api/workspace/open', { path: 'relative/Card.lh' })).status,
    400,
  );

  // a drop: the server answers with the real location and nothing else
  const bytes = await fs.readFile(cardFile);
  const located = await call(editor, origin, '/api/workspace/locate', {
    kind: 'file',
    name: 'Card.lh',
    size: bytes.length,
    sha256: sha256(bytes),
  });
  assert.deepEqual(located.body.matches, [cardFile]);

  // the system folder / file window is asked for one path
  assert.deepEqual((await call(editor, origin, '/api/workspace/pick', { kind: 'file' })).body, {
    path: cardFile,
  });
  assert.deepEqual(
    (await call(editor, origin, '/api/workspace/pick', { kind: 'directory' })).body,
    {
      path: alpha,
    },
  );
  assert.deepEqual(picked, ['file', 'directory']);

  // all of this needs the page's capability token
  const anonymous = await fetch(`${origin}/api/workspace/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: alpha }),
  });
  assert.ok(anonymous.status >= 400, 'no token, no workspace change');
  assert.equal(editor.projectRoot, base);
});

test('a file the editor cannot write back safely opens read-only and refuses to save', async (t) => {
  const { alpha } = await makeDisk();
  const file = path.join(alpha, 'assets', 'Vendor.lh');
  const vendor = {
    ...card('Vendor'),
    _$child: [{ _$id: 'x', _$type: 'GButton', name: 'Mystery' }],
  };
  await fs.writeFile(file, json(vendor));
  const editor = await startEditor({ projectRoot: alpha, prefab: 'assets/Vendor.lh' });
  t.after(() => editor.close());
  const { port } = await editor.listening;
  const origin = `http://127.0.0.1:${port}`;
  const loaded = (await call(editor, origin, '/api/prefab')).body;
  assert.equal(loaded.editable, false);
  assert.ok(loaded.issues.some((issue) => /GButton/.test(issue)));
  assert.equal(loaded.prefab._$child[0].name, 'Mystery', 'it is still shown');
  const before = await fs.readFile(file, 'utf8');
  const refused = await call(editor, origin, '/api/save', {
    root: alpha,
    path: 'assets/Vendor.lh',
    baseRevision: loaded.revision,
    prefab: { ...vendor, name: 'changed' },
  });
  assert.equal(refused.status, 400);
  assert.equal(await fs.readFile(file, 'utf8'), before, 'the file on disk is untouched');
  assert.equal(fsSync.existsSync(`${file}.bak`), false);
});

test('a picture of the workspace gets the id that leads back to that very file', async () => {
  const { base, alpha, cards } = await makeDisk();
  const prefab = 'assets/ui/cards/prefabs/Card.lh';
  // beside prefabs/: relative to the package; under assets/: relative to assets/
  assert.equal(suggestAssetId(alpha, prefab, 'assets/ui/cards/images/face.png'), 'images/face.png');
  assert.equal(suggestAssetId(alpha, prefab, 'assets/art/badge.png'), 'art/badge.png');
  // the same file from a workspace two levels up keeps the same id, so the file means the same anywhere
  assert.equal(
    suggestAssetId(base, `games/alpha/${prefab}`, 'games/alpha/assets/ui/cards/images/face.png'),
    'images/face.png',
  );
  // every suggestion resolves to the file it was asked for
  for (const file of ['assets/ui/cards/images/face.png', 'assets/art/badge.png'])
    assert.equal(
      resolveAssetIds(alpha, prefab, [suggestAssetId(alpha, prefab, file)])[
        suggestAssetId(alpha, prefab, file)
      ],
      file,
    );
  // a nearer file of the same short id would be drawn instead: the id grows until it is unambiguous
  await fs.mkdir(path.join(cards, 'art'), { recursive: true });
  await fs.writeFile(path.join(cards, 'art', 'badge.png'), 'another badge');
  assert.equal(suggestAssetId(alpha, prefab, 'assets/ui/cards/art/badge.png'), 'art/badge.png');
  assert.equal(suggestAssetId(alpha, prefab, 'assets/art/badge.png'), 'assets/art/badge.png');
  // nothing outside the workspace, nothing private, nothing that is not there
  assert.throws(() => suggestAssetId(alpha, prefab, '../../loose/Stray.lh'));
  assert.throws(() => suggestAssetId(alpha, prefab, 'assets/old.lh.bak'));
  assert.throws(() => suggestAssetId(alpha, prefab, '.cache/Hidden.lh'));
  assert.throws(() => suggestAssetId(alpha, prefab, 'assets/art/none.png'));
  // the uuid another Prefab refers to this one by
  assert.equal(prefabUuid(alpha, prefab), 'uuid-card');
  assert.equal(prefabUuid(alpha, 'assets/ui/cards/prefabs/Board.lh'), null);
});

test('nodes are added, nested and removed in memory and written only by a save of the real file', async (t) => {
  const { base, alpha, cards } = await makeDisk();
  const boardFile = path.join(cards, 'prefabs', 'Board.lh');
  const boardPath = 'assets/ui/cards/prefabs/Board.lh';
  const editor = await startEditor({ projectRoot: alpha, prefab: boardPath });
  t.after(() => editor.close());
  const { port } = await editor.listening;
  const origin = `http://127.0.0.1:${port}`;
  const loaded = (await call(editor, origin, '/api/prefab')).body;
  const before = await snapshot(base);

  // what the page asks before it puts something new into the open Prefab
  const answer = await call(editor, origin, '/api/resolve', {
    root: alpha,
    path: boardPath,
    ids: ['images/face.png', 'images/none.png'],
    files: ['assets/art/badge.png', '../../loose/Stray.lh', 'assets/old.lh.bak'],
    prefabs: [
      'assets/ui/cards/prefabs/Card.lh',
      boardPath,
      'assets/Main.ls',
      '../../loose/Stray.lh',
    ],
  });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.assets, {
    'images/face.png': 'assets/ui/cards/images/face.png',
    'images/none.png': null,
  });
  assert.deepEqual(answer.body.ids, {
    'assets/art/badge.png': 'art/badge.png',
    '../../loose/Stray.lh': null,
    'assets/old.lh.bak': null,
  });
  const nested = answer.body.prefabs['assets/ui/cards/prefabs/Card.lh'];
  assert.equal(nested.uuid, 'uuid-card');
  assert.equal(nested.path, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(nested.prefab.name, 'Card');
  assert.equal(nested.assets['art/badge.png'], 'assets/art/badge.png');
  assert.match(answer.body.prefabs[boardPath].error, /no \.meta uuid/);
  assert.match(answer.body.prefabs['assets/Main.ls'].error, /Only a \.lh/);
  assert.ok(answer.body.prefabs['../../loose/Stray.lh'].error, 'nothing outside the workspace');
  assert.deepEqual(await snapshot(base), before, 'asking changes nothing on the disk');
  // the same guards as every other route
  assert.equal(
    (await call(editor, origin, '/api/resolve', { root: base, path: boardPath, ids: [] })).status,
    409,
    'a page of another workspace is told so',
  );
  const anonymous = await fetch(`${origin}/api/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ root: alpha, path: boardPath, ids: [] }),
  });
  assert.ok(anonymous.status >= 400, 'no token, no answer');

  // the page's result: one node removed, a text, a picture and a nested Prefab added, one moved
  const edited = {
    ...loaded.prefab,
    _$child: [
      { _$id: 'Card', _$prefab: nested.uuid, name: 'Card', x: 0, y: 0 },
      loaded.prefab._$child[0],
      {
        _$id: 'Text',
        _$type: 'Text',
        name: 'Text',
        x: 0,
        y: 0,
        width: 200,
        height: 40,
        text: 'Text',
        fontSize: 24,
        color: '#ffffff',
      },
      {
        _$id: 'badge',
        _$type: 'Image',
        name: 'badge',
        x: 0,
        y: 0,
        width: 16,
        height: 16,
        skin: answer.body.ids['assets/art/badge.png'],
      },
    ],
  };
  const save = (prefab, baseRevision) =>
    call(editor, origin, '/api/save', { root: alpha, path: boardPath, baseRevision, prefab });
  // what would break the file is refused before anything is written
  const twin = {
    ...edited,
    _$child: [...edited._$child, { ...edited._$child[2], _$id: 'Text_2' }],
  };
  const sameName = await save(twin, loaded.revision);
  assert.equal(sameName.status, 400);
  assert.match(sameName.body.error, /child names must be unique/);
  const sameId = await save(
    { ...edited, _$child: [...edited._$child, { ...edited._$child[2], name: 'Text2' }] },
    loaded.revision,
  );
  assert.equal(sameId.status, 400);
  assert.match(sameId.body.error, /_\$id must be unique \(Text\)/);
  const noRoot = await save({ _$id: 'r', _$prefab: nested.uuid, name: 'Board' }, loaded.revision);
  assert.equal(noRoot.status, 400);
  assert.deepEqual(await snapshot(base), before, 'a refused save leaves the disk as it was');

  const saved = await save(edited, loaded.revision);
  assert.equal(saved.status, 200);
  const onDisk = JSON.parse(await fs.readFile(boardFile, 'utf8'));
  assert.deepEqual(
    onDisk._$child.map((child) => [child._$id, child._$type ?? `prefab:${child._$prefab}`]),
    [
      ['Card', 'prefab:uuid-card'],
      ['slot0', 'prefab:uuid-card'],
      ['Text', 'Text'],
      ['badge', 'Image'],
    ],
  );
  const after = await snapshot(base);
  const relative = `games/alpha/${boardPath}`;
  assert.deepEqual(
    Object.keys(after).filter((name) => !(name in before)),
    [`${relative}.bak`],
    'the only new file is the backup beside the original',
  );
  assert.deepEqual(
    Object.keys(before).filter((name) => after[name] !== before[name]),
    [relative],
    'the only changed file is the edited Prefab: no picture and no nested Prefab was touched',
  );
  assert.equal(after[`${relative}.bak`], before[relative], 'the backup is the file as it was');
  // opened again, the new reference and the new picture are found like any other
  const again = (await call(editor, origin, '/api/prefab')).body;
  assert.equal(again.editable, true);
  assert.equal(again.linked['uuid-card'].path, 'assets/ui/cards/prefabs/Card.lh');
  assert.equal(again.assets['art/badge.png'], 'assets/art/badge.png');
});
