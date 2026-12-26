import { cliMain } from './cli.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import {
  realPath,
  inside,
  resolveProjectFile,
  createEditorAccess,
  respondStatic,
  publicAssetPath,
} from './editor-http.mjs';
import {
  assetKind,
  resolveWorkspaceTarget,
  listWorkspaceDirectory,
  findStaticAssets,
  resolveAssetIds,
  findPrefabsByUuid,
  suggestAssetId,
  prefabUuid,
  locateDropped,
  pickNativePath,
} from './editor-workspace.mjs';
import { editorHtml } from './prefab-editor-page.mjs';
export { resolveProjectFile } from './editor-http.mjs';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const defaultEngineRoot = path.resolve(moduleDir, '..', '..');

// The static editor is intentionally a 2D-only profile. Keep this contract in
// one place so a future editor change cannot accidentally pull the 3D/GLTF
// renderer into every artist preview.
export const PREFAB_EDITOR_ENGINE_FILES = Object.freeze([
  'laya.core.js',
  'laya.webgl_2D.js',
  'laya.ui.js',
]);
export const PREFAB_EDITOR_FEATURES = Object.freeze(['core', '2d', 'ui']);
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const SUPPORTED_NODE_TYPES = new Set(['Sprite', 'Text', 'Label', 'Image', 'Box', 'Scene']);

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const VALUE_OPTIONS = new Set([
  '--project',
  '--prefab',
  '--asset',
  '--host',
  '--port',
  '--engine-root',
  '--preview-controller',
]);

/**
 * `zhuda-prefab-editor [PATH]`: PATH is any directory (the workspace) or a .lh / .ls (its project is
 * found from the file). With no PATH the workbench opens empty and waits for a drop or a typed path.
 * `--project DIRECTORY --prefab RELATIVE` is the older, explicit form and means the same as before.
 */
export function parsePrefabEditorArgs(argv = process.argv.slice(2)) {
  const read = (name, fallback) => {
    const index = argv.indexOf(name);
    return index === -1 ? fallback : argv[index + 1];
  };
  const positional = argv.find(
    (value, index) => !value.startsWith('--') && !VALUE_OPTIONS.has(argv[index - 1]),
  );
  const explicitProject = read('--project');
  let project = explicitProject === undefined ? null : path.resolve(explicitProject);
  let prefab = read('--prefab') ?? null;
  const host = read('--host', '127.0.0.1');
  const port = Number(read('--port', '8891'));
  const engineRoot = path.resolve(read('--engine-root', defaultEngineRoot));
  const previewController = read('--preview-controller');
  if (
    argv.includes('--preview-controller') &&
    (!previewController || previewController.startsWith('--'))
  )
    throw Error('--preview-controller needs a project-relative module path');
  if (argv.includes('--prefab') && (!prefab || prefab.startsWith('--')))
    throw Error('--prefab needs a .lh or .ls path');
  if (positional !== undefined) {
    if (project || prefab) throw Error('Give either a PATH, or --project with --prefab');
    const target = resolveWorkspaceTarget(path.resolve(positional));
    project = target.root;
    prefab = target.prefab;
  } else if (prefab && path.isAbsolute(prefab) && !project) {
    const target = resolveWorkspaceTarget(prefab);
    project = target.root;
    prefab = target.prefab;
  } else if (prefab) {
    if (
      prefab.startsWith('/') ||
      prefab.includes('\\') ||
      prefab.split('/').some((part) => !part || part === '.' || part === '..')
    ) {
      throw Error(
        'Use --prefab with a project-relative .lh or .ls path (for example assets/prefabs/rocket.lh)',
      );
    }
    if (!/\.(?:lh|ls)$/i.test(prefab)) throw Error('--prefab must point to a .lh or .ls file');
    project ??= process.cwd();
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid --port');
  if (!host || host.includes('/') || host.includes(':')) throw Error('Invalid --host');
  if (project && (!fs.existsSync(project) || !fs.statSync(project).isDirectory()))
    throw Error(`Project does not exist: ${project}`);
  return {
    project,
    projectRoot: project,
    prefab,
    host,
    port,
    engineRoot,
    previewController,
    allowRemote: argv.includes('--allow-remote'),
  };
}

function validateNumber(value, label) {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))
    throw Error(`${label} must be a finite number`);
}

function validateAnchor(value, label) {
  validateNumber(value, label);
  if (value !== undefined && (value < 0 || value > 1))
    throw Error(`${label} must be between 0 and 1`);
}

export function validatePrefabHierarchy(value) {
  const errors = [];
  const ids = new Set();
  const visit = (node, nodePath, root = false) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      errors.push(`${nodePath}: node must be an object`);
      return;
    }
    if (typeof node._$id !== 'string' || !node._$id) errors.push(`${nodePath}: _$id is required`);
    else if (ids.has(node._$id)) errors.push(`${nodePath}: _$id must be unique (${node._$id})`);
    else ids.add(node._$id);
    // A nested Prefab (`_$prefab`: the uuid in the other file's .lh.meta) has no type of its own: the
    // reference keeps its name and placement here and its content stays in the file it points at.
    const reference =
      node._$type === undefined && typeof node._$prefab === 'string' && node._$prefab;
    if (reference && root) errors.push(`${nodePath}: the root cannot be a Prefab reference`);
    if (!reference && (typeof node._$type !== 'string' || !SUPPORTED_NODE_TYPES.has(node._$type)))
      errors.push(`${nodePath}: unsupported _$type ${String(node._$type)}`);
    if (node.name !== undefined && (typeof node.name !== 'string' || node.name.includes('/')))
      errors.push(`${nodePath}: name must be a slash-free string`);
    for (const key of [
      'x',
      'y',
      'width',
      'height',
      'pivotX',
      'pivotY',
      'scaleX',
      'scaleY',
      'rotation',
      'alpha',
      'fontSize',
      'leading',
      'stroke',
    ])
      validateNumber(node[key], `${nodePath}.${key}`);
    for (const key of ['anchorX', 'anchorY']) validateAnchor(node[key], `${nodePath}.${key}`);
    for (const key of ['visible', 'mouseEnabled', 'bold'])
      if (node[key] !== undefined && typeof node[key] !== 'boolean')
        errors.push(`${nodePath}.${key} must be boolean`);
    for (const key of [
      'text',
      'font',
      'color',
      'align',
      'valign',
      'skin',
      'sizeGrid',
      'strokeColor',
    ])
      if (node[key] !== undefined && typeof node[key] !== 'string')
        errors.push(`${nodePath}.${key} must be a string`);
    if (node._$child !== undefined && !Array.isArray(node._$child))
      errors.push(`${nodePath}._$child must be an array`);
    const names = new Set();
    for (const [index, child] of (node._$child || []).entries()) {
      const name = child && typeof child.name === 'string' ? child.name : '';
      if (!name || names.has(name))
        errors.push(`${nodePath}: child names must be unique and non-empty`);
      names.add(name);
      visit(child, `${nodePath}/${name || index}`);
    }
    if (node._gcmds !== undefined && !Array.isArray(node._gcmds))
      errors.push(`${nodePath}._gcmds must be an array`);
    if (root && node._$type === 'Scene' && typeof node.width !== 'number')
      errors.push('root Scene needs a finite width');
  };
  visit(value, 'root', true);
  if (errors.length)
    throw Error(`Invalid Prefab hierarchy:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  return value;
}

/**
 * `strict` is the editing contract: anything the editor cannot write back safely is an error. A look at
 * a file is lenient: what the hydrator can draw is shown, and the reasons it cannot be saved come back
 * as `issues` (the page then opens it read-only).
 */
async function readJson(file, { strict = true } = {}) {
  let bytes;
  try {
    bytes = await fsp.readFile(file);
  } catch (error) {
    throw Error(`Unable to read Prefab: ${error.message}`);
  }
  if (bytes.length > MAX_BODY_BYTES) throw Error('Prefab exceeds the editor size limit');
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw Error(`Invalid Prefab JSON: ${error.message}`);
  }
  let issues = [];
  try {
    validatePrefabHierarchy(value);
  } catch (error) {
    if (strict || !value || typeof value !== 'object' || Array.isArray(value)) throw error;
    issues = error.message
      .split('\n')
      .slice(1)
      .map((line) => line.replace(/^- /, ''));
  }
  return { value, bytes, issues };
}

function collectReferences(node, ids, uuids) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.skin === 'string') ids.push(node.skin);
  for (const command of Array.isArray(node._gcmds) ? node._gcmds : [])
    if (command && command._$type === 'DrawTextureCmd' && typeof command.textureId === 'string')
      ids.push(command.textureId);
  if (typeof node._$prefab === 'string' && node._$type === undefined) uuids.add(node._$prefab);
  for (const child of Array.isArray(node._$child) ? node._$child : [])
    collectReferences(child, ids, uuids);
}

/**
 * Everything the page needs to draw one static asset: where its pictures are on disk, and the Prefabs it
 * nests (by uuid), each with its own pictures. Bounded in depth and count; a cycle stops at its repeat.
 */
async function describeReferences(workspace, relative, value) {
  const ids = [];
  const uuids = new Set();
  collectReferences(value, ids, uuids);
  const assets = resolveAssetIds(workspace, relative, ids);
  const linked = {};
  let pending = [{ from: relative, uuids }];
  for (let depth = 0; depth < 6 && pending.length; depth += 1) {
    const next = [];
    for (const { from, uuids: wanted } of pending) {
      const missing = [...wanted].filter((uuid) => !(uuid in linked));
      if (!missing.length) continue;
      const found = findPrefabsByUuid(workspace, missing, { near: from });
      for (const uuid of missing) {
        const target = found[uuid];
        if (!target || Object.keys(linked).length >= 200) {
          linked[uuid] = null;
          continue;
        }
        try {
          const nested = await readJson(path.join(workspace, target), { strict: false });
          const nestedIds = [];
          const nestedUuids = new Set();
          collectReferences(nested.value, nestedIds, nestedUuids);
          linked[uuid] = {
            path: target,
            prefab: nested.value,
            assets: resolveAssetIds(workspace, target, nestedIds),
          };
          if (nestedUuids.size) next.push({ from: target, uuids: nestedUuids });
        } catch {
          linked[uuid] = null;
        }
      }
    }
    pending = next;
  }
  return { assets, linked };
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Error('Request body exceeds the editor size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function json(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  response.end(body);
}

/**
 * Return metadata for the consumer's assets/ tree without exposing files
 * outside that tree. The editor uses this as its Project/Assets panel; the
 * actual preview still goes through the existing /__project static route.
 */
export async function scanProjectAssets(projectRoot) {
  const project = realPath(projectRoot);
  const assetsRoot = path.join(project, 'assets');
  if (!fs.existsSync(assetsRoot)) return [];
  const root = realPath(assetsRoot);
  if (!inside(project, root)) throw Error('Asset root escapes project');
  const files = [];
  const visited = new Set();
  const visit = async (directory) => {
    if (visited.has(directory)) return;
    visited.add(directory);
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!publicAssetPath(entry.name)) continue;
      const candidate = path.join(directory, entry.name);
      const resolved = realPath(candidate);
      if (!inside(root, resolved))
        throw Error(`Asset symlink escapes project assets: ${path.relative(project, candidate)}`);
      if (!publicAssetPath(path.relative(project, resolved))) continue;
      const stat = await fsp.stat(resolved);
      if (stat.isDirectory()) await visit(resolved);
      else if (stat.isFile()) {
        const relative = path.relative(project, resolved).split(path.sep).join('/');
        files.push({
          path: relative,
          kind: assetKind(relative),
          bytes: stat.size,
          sha256: await sha256File(resolved),
        });
      }
    }
  };
  await visit(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function selectedPrefabPath(project, urlOrPath, fallback) {
  const requested =
    typeof urlOrPath === 'string'
      ? urlOrPath
      : urlOrPath.searchParams.get('prefab') || urlOrPath.searchParams.get('asset') || fallback;
  if (!requested) throw Error('Select a .lh Prefab or a .ls Scene of the workspace');
  if (!/\.(?:lh|ls)$/i.test(requested))
    throw Error('Selected asset must be a project-relative .lh or .ls file');
  const file = resolveProjectFile(project, requested, { mustExist: true });
  return { file, path: path.relative(project, file).split(path.sep).join('/') };
}

// Share the same public SDK module between the editor and consumer controller.
// No controller may import a second engine copy through a private subpath.
const previewSdkPlugin = {
  name: 'editor-public-sdk',
  setup(build) {
    build.onResolve({ filter: /^zhuda-laya-engine$/ }, () => ({
      path: '/__editor/sdk.js',
      external: true,
    }));
    build.onResolve({ filter: /^zhuda-laya-engine\// }, (args) => ({
      errors: [
        {
          text: `Preview controllers must import the public zhuda-laya-engine entry: ${args.path}`,
        },
      ],
    }));
  },
};

export async function buildPrefabEditorController({ projectRoot, previewController } = {}) {
  const project = realPath(projectRoot);
  const selected =
    previewController ??
    ['zhuda.editor.ts', 'zhuda.editor.mjs', 'zhuda.editor.js'].find((file) =>
      fs.existsSync(path.join(project, file)),
    ) ??
    null;
  if (!selected) return null;
  if (!/\.(?:ts|js|mjs)$/.test(selected))
    throw Error('Preview controller must be a project-relative .ts, .js or .mjs module');
  const entry = resolveProjectFile(project, selected, { mustExist: true });
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    write: false,
    sourcemap: 'inline',
    absWorkingDir: project,
    plugins: [previewSdkPlugin],
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return {
    code,
    path: path.relative(project, entry).split(path.sep).join('/'),
    url: `/__editor/preview-controller.js?v=${sha256(code)}`,
  };
}

export async function buildPrefabEditorBundle({ engineRoot = defaultEngineRoot } = {}) {
  engineRoot = path.resolve(engineRoot);
  const candidate = path.join(engineRoot, 'packages', 'compiler', 'prefab-editor-client.ts');
  const entry = fs.existsSync(candidate)
    ? candidate
    : path.join(moduleDir, 'prefab-editor-client.ts');
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    write: false,
    sourcemap: 'inline',
    absWorkingDir: engineRoot,
    plugins: [previewSdkPlugin],
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

export async function createPrefabEditorServer({
  projectRoot,
  prefab,
  engineRoot = defaultEngineRoot,
  host = '127.0.0.1',
  port = 8891,
  historyLimit = 10,
  bundle,
  previewController,
  previewTimeoutMs = 15000,
  allowRemote = false,
  locateRoots,
  pickPath = pickNativePath,
} = {}) {
  // The workspace is whatever directory the artist points at; it can change while the server runs.
  // A selection is a workspace-relative .lh / .ls. Both are null in an empty workbench.
  let project = projectRoot ? realPath(projectRoot) : null;
  let selection = null;
  if (prefab !== undefined && prefab !== null) {
    if (!project) project = realPath(process.cwd());
    selection = selectedPrefabPath(project, String(prefab), String(prefab));
  }
  const engine = realPath(engineRoot);
  const engineLibRoot = path.join(engine, 'vendor', 'laya-3.4.2', 'libs');
  const engineFiles = PREFAB_EDITOR_ENGINE_FILES;
  for (const file of engineFiles)
    if (!fs.existsSync(path.join(engineLibRoot, file)))
      throw Error(`Missing pinned engine library: ${file}`);
  const editorBundle = bundle ?? (await buildPrefabEditorBundle({ engineRoot: engine }));
  if (!Number.isSafeInteger(previewTimeoutMs) || previewTimeoutMs < 1 || previewTimeoutMs > 60000)
    throw Error('Invalid preview timeout');
  // An explicit --preview-controller that fails to build is a start-up error, as before; a workspace
  // opened later only reports its own zhuda.editor.* problem and keeps Play off.
  let controller = project
    ? await buildPrefabEditorController({ projectRoot: project, previewController })
    : null;
  let controllerError = '';
  const sdkFile = path.join(engine, 'dist', 'sdk', 'zhuda-laya-engine.esm.js');
  if (!fs.existsSync(sdkFile))
    throw Error('Editor SDK bundle missing; run npm run build in the engine');
  // A file the editor cannot write back safely still opens (read-only), so starting on it is not an error.
  let revision = selection ? sha256((await readJson(selection.file, { strict: false })).bytes) : '';
  const history = [];
  const addHistory = (bytes) => {
    history.push(bytes);
    while (history.length > Math.max(1, historyLimit)) history.shift();
  };
  const access = createEditorAccess(host, { allowRemote });
  // A remote session edits the project it was started on and nothing else on the machine.
  const canSwitch = !access.remote;
  const needWorkspace = () => {
    if (!project) throw Error('Open a directory, a .lh Prefab or a .ls Scene first');
    return project;
  };
  // A page names the workspace it was opened on. When another window has moved the server to a different
  // directory since, the same relative path would be another file: refuse instead of touching it.
  const sameWorkspace = (claimed) => {
    if (typeof claimed !== 'string' || !claimed || !project) return;
    const same =
      process.platform === 'win32'
        ? claimed.toLowerCase() === project.toLowerCase()
        : claimed === project;
    if (!same)
      throw Object.assign(
        Error(`The workspace is now ${project}, not ${claimed}; reload this page to continue`),
        { status: 409 },
      );
  };
  const workspaceState = (extra = {}) => ({
    root: project,
    prefab: selection?.path ?? null,
    canSwitch,
    separator: path.sep,
    ...extra,
  });
  const openWorkspace = async (target) => {
    if (!canSwitch)
      throw Error('The workspace cannot be changed in a remote (--allow-remote) session');
    const changed = target.root !== project;
    project = target.root;
    selection = target.prefab ? selectedPrefabPath(project, target.prefab, target.prefab) : null;
    if (changed) {
      history.length = 0;
      revision = '';
      controllerError = '';
      try {
        controller = await buildPrefabEditorController({ projectRoot: project });
      } catch (error) {
        controller = null;
        controllerError = error instanceof Error ? error.message : String(error);
      }
    }
    return workspaceState({ reason: target.reason });
  };
  const server = http.createServer(async (request, response) => {
    try {
      const url = access.validate(request, response);
      const route = `${request.method} ${url.pathname}`;
      if (route === 'GET /api/editor') {
        json(response, 200, {
          previewController: controller ? { path: controller.path, url: controller.url } : null,
          previewControllerError: controllerError || null,
          previewTimeoutMs,
        });
        return;
      }
      if (route === 'GET /api/workspace') {
        json(response, 200, workspaceState());
        return;
      }
      if (route === 'POST /api/workspace/open') {
        const body = JSON.parse(await readRequestBody(request));
        // `root` (with an optional workspace-relative `prefab`) names the workspace itself; `path` is
        // whatever the artist gave, and a .lh / .ls then finds its own workspace.
        let target;
        if (typeof body?.root === 'string') {
          target = resolveWorkspaceTarget(body.root);
          if (target.prefab) throw Error('A workspace is a directory');
          if (typeof body.prefab === 'string' && body.prefab) target.prefab = body.prefab;
        } else target = resolveWorkspaceTarget(body?.path);
        json(response, 200, await openWorkspace(target));
        return;
      }
      if (route === 'POST /api/workspace/up') {
        const current = needWorkspace();
        const parent = path.dirname(current);
        if (parent === current) throw Error('This is already the top of the drive');
        const kept = selection
          ? path.relative(parent, selection.file).split(path.sep).join('/')
          : null;
        json(response, 200, await openWorkspace({ root: parent, prefab: kept, reason: 'parent' }));
        return;
      }
      if (route === 'POST /api/workspace/locate') {
        if (!canSwitch)
          throw Error('The workspace cannot be changed in a remote (--allow-remote) session');
        const body = JSON.parse(await readRequestBody(request));
        const hints = [project, ...(Array.isArray(body?.hints) ? body.hints.slice(0, 12) : [])];
        json(response, 200, await locateDropped(body, { hints, roots: locateRoots }));
        return;
      }
      if (route === 'POST /api/workspace/pick') {
        if (!canSwitch)
          throw Error('The workspace cannot be changed in a remote (--allow-remote) session');
        const body = JSON.parse(await readRequestBody(request));
        json(response, 200, { path: await pickPath(body?.kind === 'file' ? 'file' : 'directory') });
        return;
      }
      if (route === 'GET /api/tree') {
        json(
          response,
          200,
          await listWorkspaceDirectory(needWorkspace(), url.searchParams.get('dir') || ''),
        );
        return;
      }
      if (route === 'POST /api/resolve') {
        // What the page needs to put something new into the open Prefab without touching the disk:
        // where typed picture ids lead, the id to write for a picture of the workspace, and the uuid
        // and content of a Prefab that is to be nested by reference.
        const workspace = needWorkspace();
        const body = JSON.parse(await readRequestBody(request));
        sameWorkspace(body?.root);
        const selected = selectedPrefabPath(
          workspace,
          typeof body?.path === 'string' ? body.path : selection?.path,
          selection?.path,
        );
        const strings = (value, limit) =>
          (Array.isArray(value) ? value : [])
            .filter((item) => typeof item === 'string' && item)
            .slice(0, limit);
        const answer = {
          assets: resolveAssetIds(workspace, selected.path, strings(body?.ids, 500)),
          ids: {},
          prefabs: {},
        };
        for (const file of strings(body?.files, 50)) {
          try {
            answer.ids[file] = suggestAssetId(workspace, selected.path, file);
          } catch {
            answer.ids[file] = null;
          }
        }
        for (const nested of strings(body?.prefabs, 20)) {
          try {
            const target = selectedPrefabPath(workspace, nested, nested);
            if (!/\.lh$/i.test(target.path)) throw Error('Only a .lh Prefab can be nested');
            const uuid = prefabUuid(workspace, target.path);
            if (!uuid) throw Error(`${target.path} has no .meta uuid, so nothing can refer to it`);
            const content = await readJson(target.file, { strict: false });
            answer.prefabs[nested] = {
              uuid,
              path: target.path,
              prefab: content.value,
              ...(await describeReferences(workspace, target.path, content.value)),
            };
          } catch (error) {
            answer.prefabs[nested] = {
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }
        json(response, 200, answer);
        return;
      }
      if (route === 'GET /api/statics') {
        json(response, 200, findStaticAssets(needWorkspace()));
        return;
      }
      if (route === 'GET /api/prefab') {
        const workspace = needWorkspace();
        sameWorkspace(url.searchParams.get('root'));
        const selected = selectedPrefabPath(workspace, url, selection?.path);
        const current = await readJson(selected.file, { strict: false });
        selection = selected;
        revision = sha256(current.bytes);
        json(response, 200, {
          prefab: current.value,
          revision,
          path: selected.path,
          file: selected.file,
          backup: `${selected.path}.bak`,
          editable: current.issues.length === 0,
          issues: current.issues,
          ...(await describeReferences(workspace, selected.path, current.value)),
        });
        return;
      }
      if (route === 'GET /api/assets') {
        json(response, 200, { root: 'assets', entries: await scanProjectAssets(needWorkspace()) });
        return;
      }
      if (route === 'POST /api/save') {
        const workspace = needWorkspace();
        const body = JSON.parse(await readRequestBody(request));
        if (
          !body ||
          typeof body !== 'object' ||
          typeof body.baseRevision !== 'string' ||
          !body.prefab
        )
          throw Error('Save requires baseRevision and prefab');
        sameWorkspace(body.root);
        const selected = selectedPrefabPath(
          workspace,
          typeof body.path === 'string' ? body.path : selection?.path,
          selection?.path,
        );
        const current = await readJson(selected.file, { strict: false });
        const currentRevision = sha256(current.bytes);
        if (body.baseRevision !== currentRevision) {
          json(response, 409, {
            error: 'Prefab changed on disk; reload before saving',
            revision: currentRevision,
          });
          return;
        }
        validatePrefabHierarchy(body.prefab);
        const nextBytes = Buffer.from(`${JSON.stringify(body.prefab, null, 2)}\n`);
        const nextRevision = sha256(nextBytes);
        if (nextRevision === currentRevision) {
          revision = currentRevision;
          json(response, 200, { saved: false, revision, path: selected.path });
          return;
        }
        addHistory(current.bytes);
        // The write lands on the real file: a temporary sibling, synced, then renamed over it.
        const backup = `${selected.file}.bak`;
        const temporary = `${selected.file}.tmp-${process.pid}-${Date.now()}`;
        await fsp.writeFile(backup, current.bytes, { flag: 'w' });
        const handle = await fsp.open(temporary, 'w');
        try {
          await handle.writeFile(nextBytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fsp.rename(temporary, selected.file);
        revision = nextRevision;
        json(response, 200, {
          saved: true,
          revision,
          path: selected.path,
          file: selected.file,
          backup: path.relative(workspace, backup).split(path.sep).join('/'),
        });
        return;
      }
      if (route === 'GET /api/history') {
        json(response, 200, { available: history.length, revision });
        return;
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const requested = url.searchParams.get('prefab') || url.searchParams.get('asset');
        const html = editorHtml(engineFiles, requested || selection?.path || '', access.token);
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(html);
        return;
      }
      if (url.pathname === '/__editor/sdk.js') {
        await respondStatic(path.dirname(sdkFile), path.basename(sdkFile), response);
        return;
      }
      if (url.pathname === '/__editor/preview-controller.js' && controller) {
        response.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(controller.code);
        return;
      }
      if (url.pathname === '/__editor/editor.js') {
        response.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        response.end(editorBundle);
        return;
      }
      if (url.pathname.startsWith('/__editor/engine/')) {
        await respondStatic(
          engineLibRoot,
          url.pathname.slice('/__editor/engine/'.length),
          response,
        );
        return;
      }
      if (url.pathname.startsWith('/__project/') && project) {
        // Any public file of the workspace: a Prefab's pictures are wherever its project keeps them.
        await respondStatic(project, url.pathname.slice('/__project/'.length), response, {
          workspace: true,
        });
        return;
      }
      response.writeHead(404);
      response.end('Not found');
    } catch (error) {
      if (!response.headersSent)
        json(response, error.status || 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      else response.destroy();
    }
  });
  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server.address()));
  });
  const close = async () => {
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return {
    server,
    listening,
    close,
    token: access.token,
    remote: access.remote,
    startQuery: access.startQuery,
    get projectRoot() {
      return project;
    },
    get prefabFile() {
      return selection?.file ?? null;
    },
    engineRoot: engine,
    revision: () => revision,
    history,
  };
}

const launched = cliMain(
  import.meta.url,
  'Usage: zhuda-prefab-editor [DIRECTORY | FILE.lh | FILE.ls] [--project DIRECTORY --prefab assets/FILE.lh] [--host HOST] [--port PORT] [--preview-controller MODULE] [--allow-remote]',
);
if (launched) {
  try {
    const args = parsePrefabEditorArgs();
    const editor = await createPrefabEditorServer(args);
    const address = await editor.listening;
    console.log(
      `[Zhuda Prefab Editor] http://${args.host}:${address.port}/${editor.startQuery ? '?' + editor.startQuery : ''}`,
    );
    if (editor.remote)
      console.warn(
        '[Zhuda Prefab Editor] --allow-remote: anyone holding this URL can edit project files. Do not share it.',
      );
    console.log(
      editor.projectRoot
        ? `[Zhuda Prefab Editor] workspace ${editor.projectRoot}${args.prefab ? `, editing ${args.prefab}` : ''}`
        : '[Zhuda Prefab Editor] no workspace yet: drop a directory or a .lh / .ls on the page, or type its path',
    );
    const stop = async () => {
      await editor.close();
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
