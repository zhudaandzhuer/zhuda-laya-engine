import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { realPath, inside, publicAssetPath } from './editor-http.mjs';

/**
 * The workbench side of the Prefab editor: any directory on this machine can be the workspace, and a
 * single .lh / .ls names its own. Nothing here copies a file. Every path that leaves this module is the
 * real location on disk (realpath), so a save goes to the file the artist pointed at.
 */

const STATIC_ASSET = /\.(?:lh|ls)$/i;
const WINDOWS = process.platform === 'win32';
const sameName = (a, b) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);
const toPosix = (value) => value.split(path.sep).join('/');

/** Directories a recursive walk never enters: dependency trees, VCS data, OS and tool folders. */
const WALK_SKIPPED = new Set([
  'node_modules',
  '$recycle.bin',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  'library',
  'proc',
  'sys',
  'dev',
]);
const walkable = (name) => !name.startsWith('.') && !WALK_SKIPPED.has(name.toLowerCase());

export const assetKind = (file) => {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.lh') return 'prefab';
  if (extension === '.ls') return 'scene';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(extension)) return 'image';
  if (['.mp3', '.wav', '.ogg', '.m4a'].includes(extension)) return 'audio';
  if (['.glb', '.gltf', '.fbx', '.obj'].includes(extension)) return 'model';
  if (['.json', '.txt', '.csv', '.atlas', '.skel', '.css', '.ts', '.js'].includes(extension))
    return 'text';
  return 'file';
};

/** An absolute path the artist typed or pasted: quotes and a file:// prefix are forgiven. */
export function normalizeEnteredPath(value) {
  if (typeof value !== 'string') throw Error('A path is required');
  let entered = value.trim().replace(/^["']+|["']+$/g, '');
  if (/^file:\/\//i.test(entered)) {
    try {
      entered = decodeURIComponent(new URL(entered).pathname);
      if (WINDOWS) entered = entered.replace(/^\/([a-zA-Z]:)/, '$1');
    } catch {
      throw Error('Unreadable file:// address');
    }
  }
  if (!entered) throw Error('A path is required');
  if (!path.isAbsolute(entered))
    throw Error(
      `Enter a full path (for example ${WINDOWS ? 'C:\\games\\rocket' : '/home/me/rocket'})`,
    );
  return path.normalize(entered);
}

/**
 * The workspace a single static asset belongs to: the nearest folder above it that looks like a project
 * (its `assets/` folder is on the way down, or it carries a Zhuda config, a package.json or a .git).
 * A file that is in no project is its own folder's workspace. A home directory or a drive is never
 * taken for a project, whatever stray package.json lies there: it would make the whole disk the workspace.
 */
export function detectWorkspaceRoot(file) {
  const start = path.dirname(realPath(file));
  let home = '';
  try {
    home = realPath(os.homedir());
  } catch {
    // no home directory to stop at
  }
  let directory = start;
  let cameFrom = '';
  for (let depth = 0; depth < 24; depth += 1) {
    if (directory !== start && (sameName(directory, home) || path.dirname(directory) === directory))
      break;
    if (cameFrom.toLowerCase() === 'assets') return { root: directory, reason: 'assets folder' };
    for (const marker of [
      'zhuda.config.json',
      'zhuda.editor.ts',
      'zhuda.editor.mjs',
      'zhuda.editor.js',
      'package.json',
      '.git',
    ])
      if (fs.existsSync(path.join(directory, marker))) return { root: directory, reason: marker };
    const parent = path.dirname(directory);
    if (parent === directory) break;
    cameFrom = path.basename(directory);
    directory = parent;
  }
  return { root: start, reason: 'own folder' };
}

/**
 * What a path the artist gave turns into: a directory is the workspace; a .lh / .ls picks its workspace
 * and is selected in it. Returns real paths only.
 */
export function resolveWorkspaceTarget(entered) {
  const target = normalizeEnteredPath(entered);
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    throw Error(`Nothing at ${target}`);
  }
  const real = realPath(target);
  if (stat.isDirectory()) return { root: real, prefab: null, reason: 'directory' };
  if (!stat.isFile()) throw Error(`Not a file or a directory: ${target}`);
  if (!STATIC_ASSET.test(real)) throw Error('Open a directory, a .lh Prefab or a .ls Scene');
  const { root, reason } = detectWorkspaceRoot(real);
  return { root, prefab: toPosix(path.relative(root, real)), reason };
}

/** One level of the workspace tree. Private names (dot files, .bak, temporary saves) are not listed. */
export async function listWorkspaceDirectory(root, relative = '', { limit = 3000 } = {}) {
  const workspace = realPath(root);
  if (typeof relative !== 'string' || relative.includes('\\') || path.isAbsolute(relative))
    throw Error('Directory must be workspace-relative');
  if (relative && !publicAssetPath(relative)) throw Error('Private workspace path');
  const directory = relative ? realPath(path.resolve(workspace, relative)) : workspace;
  if (!inside(workspace, directory)) throw Error('Directory escapes the workspace');
  const names = await fsp.readdir(directory, { withFileTypes: true });
  const entries = [];
  let truncated = false;
  for (const entry of names) {
    // a .meta sidecar belongs to its asset; listing it would double every row of the tree
    if (!publicAssetPath(entry.name) || /\.meta$/i.test(entry.name)) continue;
    const candidate = path.join(directory, entry.name);
    let resolved;
    let stat;
    try {
      resolved = realPath(candidate);
      stat = await fsp.stat(resolved);
    } catch {
      continue;
    }
    if (!inside(workspace, resolved)) continue;
    const child = toPosix(path.relative(workspace, candidate));
    if (stat.isDirectory()) entries.push({ name: entry.name, path: child, kind: 'directory' });
    else if (stat.isFile())
      entries.push({
        name: entry.name,
        path: child,
        kind: assetKind(entry.name),
        bytes: stat.size,
      });
    if (entries.length >= limit) {
      truncated = true;
      break;
    }
  }
  entries.sort(
    (a, b) =>
      Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  return { path: relative, entries, truncated };
}

/**
 * Every .lh / .ls under the workspace, nearest folders first, for the overview list. Bounded by count and
 * by time so that a whole drive as the workspace still answers.
 */
export function findStaticAssets(root, { limit = 20000, budgetMs = 6000 } = {}) {
  const workspace = realPath(root);
  const started = Date.now();
  const entries = [];
  let complete = true;
  let queue = [workspace];
  while (queue.length && complete) {
    const next = [];
    for (const directory of queue) {
      if (Date.now() - started > budgetMs || entries.length >= limit) {
        complete = false;
        break;
      }
      let names;
      try {
        names = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of names) {
        if (entry.isDirectory()) {
          if (walkable(entry.name)) next.push(path.join(directory, entry.name));
        } else if (entry.isFile() && STATIC_ASSET.test(entry.name) && publicAssetPath(entry.name)) {
          const relative = toPosix(path.relative(workspace, path.join(directory, entry.name)));
          if (publicAssetPath(relative))
            entries.push({ path: relative, kind: assetKind(entry.name) });
        }
      }
    }
    queue = next;
  }
  entries.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  return { entries, complete };
}

const REMOTE_ID = /^(?:data:|blob:|https?:\/\/)/;

/**
 * Where a Prefab's logical picture ids are on disk. Projects differ: an id may be relative to the Prefab's
 * package (`images/bg.png` beside `prefabs/`), to an `assets/` root, or to the workspace. The nearest
 * existing file wins, looked up from the Prefab's own folder outwards, then `<workspace>/assets`.
 */
export function resolveAssetIds(root, prefabRelative, ids) {
  const workspace = realPath(root);
  const prefabDirectory = path.dirname(path.resolve(workspace, prefabRelative));
  const bases = [];
  let base = prefabDirectory;
  while (inside(workspace, base)) {
    bases.push(base);
    if (base === workspace) break;
    base = path.dirname(base);
  }
  bases.push(path.join(workspace, 'assets'));
  const resolved = {};
  for (const id of new Set(ids)) {
    if (typeof id !== 'string' || !id || REMOTE_ID.test(id)) continue;
    const clean = id.replace(/^\.?\//, '').replace(/^\/+/, '');
    resolved[id] = null;
    if (!clean || clean.includes('\\') || clean.split('/').includes('..')) continue;
    for (const folder of bases) {
      const candidate = path.resolve(folder, clean);
      if (!inside(workspace, candidate) || !fs.existsSync(candidate)) continue;
      let real;
      try {
        real = realPath(candidate);
      } catch {
        continue;
      }
      const relative = toPosix(path.relative(workspace, real));
      if (!inside(workspace, real) || !publicAssetPath(relative) || !fs.statSync(real).isFile())
        continue;
      resolved[id] = relative;
      break;
    }
  }
  return resolved;
}

/**
 * The logical id to write into a Prefab for a picture of the workspace: the shortest id that the rule of
 * `resolveAssetIds` leads back to that very file. Null when the file cannot be reached from this Prefab
 * (it is outside every folder the Prefab's ids are looked up in).
 */
export function suggestAssetId(root, prefabRelative, fileRelative) {
  const workspace = realPath(root);
  if (typeof fileRelative !== 'string' || !fileRelative || !publicAssetPath(fileRelative))
    throw Error('Not a public file of the workspace');
  const file = realPath(path.resolve(workspace, fileRelative));
  if (!inside(workspace, file) || !fs.statSync(file).isFile())
    throw Error('Not a file of the workspace');
  const bases = [];
  let base = path.dirname(path.resolve(workspace, prefabRelative));
  while (inside(workspace, base)) {
    bases.push(base);
    if (base === workspace) break;
    base = path.dirname(base);
  }
  bases.push(path.join(workspace, 'assets'));
  // the deepest folder that holds the file gives the shortest id
  const holding = bases
    .filter((folder) => inside(folder, file) && !sameName(folder, file))
    .sort((a, b) => b.length - a.length);
  for (const folder of holding) {
    const id = toPosix(path.relative(folder, file));
    if (!id || id.startsWith('..')) continue;
    const back = resolveAssetIds(workspace, prefabRelative, [id])[id];
    if (back && sameName(realPath(path.resolve(workspace, back)), file)) return id;
  }
  return null;
}

/** The uuid another Prefab refers to this one by, from its `.meta` sidecar; null when it has none. */
export function prefabUuid(root, prefabRelative) {
  const workspace = realPath(root);
  const meta = `${path.resolve(workspace, prefabRelative)}.meta`;
  if (!inside(workspace, meta)) throw Error('Not a file of the workspace');
  try {
    const uuid = JSON.parse(fs.readFileSync(meta, 'utf8')).uuid;
    return typeof uuid === 'string' && uuid ? uuid : null;
  } catch {
    return null;
  }
}

/** uuid -> workspace-relative .lh, read from the `<name>.lh.meta` files LayaAir writes beside a Prefab. */
export function findPrefabsByUuid(root, uuids, { near = '', budgetMs = 3000 } = {}) {
  const workspace = realPath(root);
  const wanted = new Set(uuids);
  const found = {};
  if (!wanted.size) return found;
  const started = Date.now();
  const seen = new Set();
  const scan = (directory) => {
    if (seen.has(directory)) return [];
    seen.add(directory);
    let names;
    try {
      names = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return [];
    }
    const below = [];
    for (const entry of names) {
      if (entry.isDirectory()) {
        if (walkable(entry.name)) below.push(path.join(directory, entry.name));
      } else if (entry.isFile() && /\.lh\.meta$/i.test(entry.name)) {
        try {
          const uuid = JSON.parse(fs.readFileSync(path.join(directory, entry.name), 'utf8')).uuid;
          const prefab = path.join(directory, entry.name.slice(0, -'.meta'.length));
          if (wanted.has(uuid) && !found[uuid] && fs.existsSync(prefab))
            found[uuid] = toPosix(path.relative(workspace, prefab));
        } catch {
          // a meta file that is not JSON names nothing
        }
      }
    }
    return below;
  };
  const done = () => Object.keys(found).length === wanted.size || Date.now() - started > budgetMs;
  // the referring Prefab's own folder and the folders above it first: siblings are the usual case
  let above = path.dirname(path.resolve(workspace, near || '.'));
  while (inside(workspace, above) && !done()) {
    scan(above);
    if (above === workspace) break;
    above = path.dirname(above);
  }
  seen.clear();
  let queue = [workspace];
  while (queue.length && !done()) {
    const next = [];
    for (const directory of queue) {
      if (done()) break;
      next.push(...scan(directory));
    }
    queue = next;
  }
  return found;
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function driveRoots() {
  if (!WINDOWS) return ['/'];
  const drives = [];
  for (let code = 67; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:\\`;
    if (fs.existsSync(drive)) drives.push(drive);
  }
  return drives;
}

/**
 * Where to look for a dropped item, as levels going outwards: around the workspaces the artist has used,
 * then the usual project places of this machine, then whole drives.
 */
export function locateSearchRoots(hints = []) {
  const seen = [];
  const level = () => {
    const roots = [];
    const add = (directory) => {
      if (typeof directory !== 'string' || !directory || !path.isAbsolute(directory)) return;
      try {
        const real = realPath(directory);
        if (fs.statSync(real).isDirectory() && !seen.some((known) => sameName(known, real))) {
          seen.push(real);
          roots.push(real);
        }
      } catch {
        // a place that is gone is not searched
      }
    };
    const withParents = (directory, levels) => {
      add(directory);
      let current = directory;
      for (let step = 0; step < levels; step += 1) {
        const parent = path.dirname(current);
        if (parent === current || parent === path.parse(parent).root) break;
        add(parent);
        current = parent;
      }
    };
    return { roots, add, withParents };
  };
  const home = os.homedir();
  const near = level();
  for (const hint of hints)
    if (typeof hint === 'string' && path.isAbsolute(hint)) {
      // never the whole home directory at this level: that is the next one
      near.add(hint);
      let current = hint;
      for (let step = 0; step < 3; step += 1) {
        const parent = path.dirname(current);
        if (parent === current || parent === path.parse(parent).root || sameName(parent, home))
          break;
        near.add(parent);
        current = parent;
      }
    }
  const usual = level();
  usual.withParents(process.cwd(), 2);
  for (const folder of ['Desktop', 'Documents', 'Downloads', 'Projects', 'source', 'dev'])
    usual.add(path.join(home, folder));
  usual.add(home);
  const drives = level();
  for (const drive of driveRoots()) drives.add(drive);
  return [near.roots, usual.roots, drives.roots].filter((roots) => roots.length);
}

/**
 * A browser never tells a page where a dropped file came from. The page sends what it can see (the name,
 * the size and the SHA-256 of a file; the name and the first-level content of a directory) and this finds
 * the real location on disk. A file is confirmed by its bytes, a directory by every listed child, so a
 * match is the same content.
 *
 * The search goes outwards level by level (`locateSearchRoots`) and ends at the first level that has a
 * match: a build output or a backup somewhere else on the disk holds the same bytes, and it must not turn
 * every drop into a question. Several matches within that level are all returned, for the artist to
 * choose. `roots` replaces the levels (one level, or an array of levels). `complete` is false when not
 * every place was looked at: time ran out, a folder was deeper than the walk, or an outer level was not
 * needed.
 */
export async function locateDropped(
  descriptor,
  { hints = [], roots, budgetMs = 6000, maxDepth = 10, limit = 8 } = {},
) {
  if (!descriptor || typeof descriptor !== 'object') throw Error('Nothing to locate');
  const { kind, name } = descriptor;
  if (kind !== 'file' && kind !== 'directory') throw Error('Locate a file or a directory');
  if (typeof name !== 'string' || !name || /[\\/]/.test(name) || name === '.' || name === '..')
    throw Error('Locate needs the dropped name');
  const size = Number(descriptor.size);
  const hash = typeof descriptor.sha256 === 'string' ? descriptor.sha256.toLowerCase() : '';
  const children = Array.isArray(descriptor.children) ? descriptor.children.slice(0, 64) : [];
  if (kind === 'file' && !Number.isSafeInteger(size)) throw Error('Locate needs the file size');
  const started = Date.now();
  const expired = () => Date.now() - started > budgetMs;
  const matches = [];
  const visited = new Set();
  const key = (directory) => (WINDOWS ? directory.toLowerCase() : directory);

  const confirmFile = async (file) => {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return false;
    }
    if (!stat.isFile() || stat.size !== size) return false;
    if (!hash) return true;
    try {
      return (await sha256File(file)) === hash;
    } catch {
      return false;
    }
  };
  const confirmDirectory = (directory) => {
    let names;
    try {
      names = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return false;
    }
    return children.every((child) => {
      if (!child || typeof child.name !== 'string') return false;
      const entry = names.find((candidate) => sameName(candidate.name, child.name));
      if (!entry) return false;
      if (child.kind === 'directory') return entry.isDirectory();
      if (!entry.isFile()) return false;
      if (!Number.isSafeInteger(child.size)) return true;
      try {
        return fs.statSync(path.join(directory, entry.name)).size === child.size;
      } catch {
        return false;
      }
    });
  };
  const record = (found) => {
    let real;
    try {
      real = realPath(found);
    } catch {
      return;
    }
    if (!matches.some((known) => sameName(known, real))) matches.push(real);
  };

  // `complete` says whether every place was looked at; `stopped` ends the search (time or enough
  // matches). A root that is deeper than the walk goes makes the answer incomplete but does not stop
  // the roots after it from being searched.
  let complete = true;
  let stopped = false;
  const given = roots ?? locateSearchRoots(hints);
  const levels = given.length && Array.isArray(given[0]) ? given : [given];
  let reached = 0;
  for (const level of levels) {
    reached += 1;
    for (const root of level) {
      // the root itself can be what was dropped
      if (kind === 'directory' && sameName(path.basename(root), name) && confirmDirectory(root))
        record(root);
      let queue = [root];
      for (let depth = 0; depth <= maxDepth && queue.length && !stopped; depth += 1) {
        const next = [];
        for (const directory of queue) {
          if (expired() || matches.length >= limit) {
            stopped = true;
            break;
          }
          if (visited.has(key(directory))) continue;
          visited.add(key(directory));
          let names;
          try {
            names = fs.readdirSync(directory, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const entry of names) {
            const candidate = path.join(directory, entry.name);
            if (entry.isDirectory()) {
              if (kind === 'directory' && sameName(entry.name, name) && confirmDirectory(candidate))
                record(candidate);
              if (walkable(entry.name)) next.push(candidate);
            } else if (kind === 'file' && entry.isFile() && sameName(entry.name, name)) {
              if (await confirmFile(candidate)) record(candidate);
            }
          }
        }
        queue = next;
        if (depth === maxDepth && next.some((directory) => !visited.has(key(directory))))
          complete = false;
      }
      if (stopped) break;
    }
    if (stopped || matches.length) break;
  }
  if (stopped || reached < levels.length) complete = false;
  return { matches, complete, elapsedMs: Date.now() - started };
}

const run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 10 * 60 * 1000, windowsHide: true, encoding: 'utf8', ...options },
      (error, stdout) => resolve({ error, stdout: String(stdout || '') }),
    );
  });

/**
 * The operating system's own "choose a folder / a file" window, which is the one place a real path comes
 * from without typing it. Resolves to the chosen absolute path, or null when the artist cancelled.
 */
export async function pickNativePath(kind = 'directory') {
  const directory = kind !== 'file';
  let result;
  if (WINDOWS) {
    const dialog = directory
      ? "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Zhuda Prefab Editor: workspace folder'; $d.ShowNewFolderButton = $false; if ($d.ShowDialog($o) -eq 'OK') { $p = $d.SelectedPath }"
      : "$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'Zhuda Prefab Editor: Prefab or Scene'; $d.Filter = 'Prefab / Scene (*.lh;*.ls)|*.lh;*.ls'; if ($d.ShowDialog($o) -eq 'OK') { $p = $d.FileName }";
    const script =
      'Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
      "$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }; " +
      `$o.Show(); $o.Activate(); $p = ''; ${dialog}; $o.Close(); Write-Output $p`;
    result = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
  } else if (process.platform === 'darwin') {
    result = await run('osascript', [
      '-e',
      directory
        ? 'POSIX path of (choose folder with prompt "Zhuda Prefab Editor: workspace folder")'
        : 'POSIX path of (choose file with prompt "Zhuda Prefab Editor: Prefab or Scene")',
    ]);
  } else {
    result = await run('zenity', ['--file-selection', ...(directory ? ['--directory'] : [])]);
    if (result.error?.code === 'ENOENT')
      result = await run('kdialog', [directory ? '--getexistingdirectory' : '--getopenfilename']);
  }
  if (result.error?.code === 'ENOENT')
    throw Error('This system has no folder window to open; type or paste the path instead');
  const chosen = result.stdout.trim().split(/\r?\n/).pop() || '';
  return chosen && path.isAbsolute(chosen) ? path.normalize(chosen) : null;
}
