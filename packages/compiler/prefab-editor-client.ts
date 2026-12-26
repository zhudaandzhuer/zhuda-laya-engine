import { editorFetch } from './editor-request.ts';
import { ZhudaEngine, ZhudaPrefab } from 'zhuda-laya-engine';
import { PrefabEditorPreviewSession } from './prefab-editor-preview.ts';
import type { ZhudaPrefabEditorPreviewModule } from '../types/editor-preview.ts';
import type { LayaHierarchyNodeData } from '../types/index.ts';

type JsonObject = LayaHierarchyNodeData & Record<string, any>;
type TreeEntry = { name: string; path: string; kind: string; bytes?: number };
type Listing = { entries: TreeEntry[]; truncated: boolean };
type Workspace = {
  root: string | null;
  prefab: string | null;
  canSwitch: boolean;
  separator: string;
};
type LinkedPrefab = { path: string; prefab: JsonObject; assets: Record<string, string | null> };
type EditorState = {
  data: JsonObject | null;
  revision: string;
  root: any;
  context: any;
  selectedId: string;
  history: JsonObject[];
  historyIndex: number;
  savedData: JsonObject | null;
  dirty: boolean;
  designWidth: number;
  designHeight: number;
  assetPath: string;
  drag?: {
    id: string;
    pointerId: number;
    canvas: HTMLCanvasElement;
    start: Laya.Point;
    before: JsonObject;
    x: number;
    y: number;
  };
  loadSerial: number;
  ready?: boolean;
  preview?: PrefabEditorPreviewSession;
  previewConfig?: { url: string; timeoutMs: number };
  /** The real location of the open file on this machine. */
  file: string;
  /** False when the file holds something the editor cannot write back: it is shown, not saved. */
  editable: boolean;
  issues: string[];
  warnings: string[];
  assets: Record<string, string | null>;
  linked: Record<string, LinkedPrefab | null>;
};

// Keep the Web Static Asset Editor on the minimal 2D topology. Scene files
// use Laya Scene/Sprite nodes here; 3D assets have their own model editor and
// must not inflate every 2D artist preview.
const PREFAB_EDITOR_FEATURES = ['core', '2d', 'ui'] as const;

const state: EditorState = {
  data: null,
  revision: '',
  root: null,
  context: null,
  selectedId: '',
  history: [],
  historyIndex: -1,
  savedData: null,
  dirty: false,
  designWidth: 800,
  designHeight: 600,
  assetPath: '',
  loadSerial: 0,
  file: '',
  editable: true,
  issues: [],
  warnings: [],
  assets: {},
  linked: {},
};
let workspace: Workspace = { root: null, prefab: null, canSwitch: true, separator: '/' };
/** 0 = fit the free area of the page; otherwise the scale the artist chose. */
const view = { zoom: 0, panX: 0, panY: 0 };
/** The runtime reads this on every resize, so another file's canvas size takes effect without a new page. */
const stageDesign = { width: 800, height: 600 };
const REMOTE_ID = /^(?:data:|blob:|https?:\/\/)/;
const $ = (id: string) => document.getElementById(id)!;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const text = (value: unknown) => String(value ?? '');
const setStatus = (value: string, kind: '' | 'dirty' | 'error' = '') => {
  const node = $('status');
  node.textContent = value;
  node.className = `status ${kind}`;
};
const showError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  $('error').textContent = message;
  setStatus('Error', 'error');
};
const clearError = () => {
  $('error').textContent = '';
};

async function api<T = any>(url: string, body?: unknown): Promise<T> {
  const response = await editorFetch(
    url,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(Error(payload.error || `Request failed (${response.status})`), {
      status: response.status,
      payload,
    });
  return payload as T;
}

/** The address of a workspace file for the preview; the source keeps its logical id. */
function workspaceUrl(relative: string) {
  return `/__project/${relative
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/')}`;
}

function encodedProjectUrl(value: string) {
  const known = state.assets[value];
  if (known) return workspaceUrl(known);
  const clean = value.replace(/^\.?\//, '').replace(/^\/+/, '');
  // Consumer AssetProvider IDs are rooted at the consumer's assets/ directory;
  // keep source IDs logical while resolving the editor-only preview URL.
  const projectPath = clean.startsWith('assets/') ? clean : `assets/${clean}`;
  return `/__project/${projectPath
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/')}`;
}

function walkData(
  node: JsonObject,
  callback: (node: JsonObject, parent: JsonObject | null) => void,
  parent: JsonObject | null = null,
) {
  callback(node, parent);
  for (const child of node._$child || []) walkData(child, callback, node);
}

function findData(id: string): JsonObject | null {
  let result: JsonObject | null = null;
  if (state.data)
    walkData(state.data, (node) => {
      if (node._$id === id) result = node;
    });
  return result;
}

function dataPath(id: string) {
  const parts: string[] = [];
  const visit = (node: JsonObject, path: string[]) => {
    if (node._$id === id) {
      parts.push(...path);
      return true;
    }
    for (const child of node._$child || [])
      if (visit(child, [...path, child.name || child._$id])) return true;
    return false;
  };
  if (state.data) visit(state.data, [state.data.name || state.data._$id]);
  return parts.join('/');
}

function indexRuntime(node: any, data: JsonObject) {
  node.__zhudaPrefabId = data._$id;
  for (let i = 0; i < (node.numChildren || 0); i++) {
    const child = node.getChildAt(i);
    const childData = (data._$child || []).find(
      (item: JsonObject) => item.name === child.name || item._$id === child.__zhudaPrefabId,
    );
    if (childData) indexRuntime(child, childData);
  }
}

function runtimeNode(id: string) {
  let result: any;
  const visit = (node: any) => {
    if (node?.__zhudaPrefabId === id) {
      result = node;
      return;
    }
    for (let i = 0; i < (node?.numChildren || 0) && !result; i++) visit(node.getChildAt(i));
  };
  visit(state.root);
  return result;
}

/**
 * The tree the canvas draws, made from the source without changing it: every picture id becomes the
 * address of the file it resolves to, and a nested Prefab reference is replaced by that Prefab's own
 * content at the reference's place. What cannot be found is left out and reported.
 */
function buildPreview(source: JsonObject) {
  const urls = new Set<string>();
  const warnings = new Set<string>();
  const place = (node: JsonObject, assets: Record<string, string | null>) => {
    if (typeof node.skin === 'string' && !REMOTE_ID.test(node.skin)) {
      const found = assets[node.skin];
      if (found) {
        node.skin = workspaceUrl(found);
        urls.add(node.skin);
      } else {
        warnings.add(`找不到圖片：${node.skin}`);
        delete node.skin;
      }
    }
    if (Array.isArray(node._gcmds))
      node._gcmds = node._gcmds.filter((command: any) => {
        if (
          command?._$type !== 'DrawTextureCmd' ||
          typeof command.textureId !== 'string' ||
          REMOTE_ID.test(command.textureId)
        )
          return true;
        const found = assets[command.textureId];
        if (!found) {
          warnings.add(`找不到圖片：${command.textureId}`);
          return false;
        }
        command.textureId = workspaceUrl(found);
        urls.add(command.textureId);
        return true;
      });
  };
  const prefix = (node: JsonObject, owner: string) => {
    for (const child of node._$child || []) {
      child._$id = `${owner}:${child._$id}`;
      prefix(child, owner);
    }
  };
  const expand = (
    node: JsonObject,
    assets: Record<string, string | null>,
    trail: string[],
  ): JsonObject => {
    if (node._$type === undefined && typeof node._$prefab === 'string') {
      const link = state.linked[node._$prefab];
      const { _$prefab: uuid, _$child: _ignored, ...placement } = node;
      if (!link || trail.length > 6 || trail.includes(uuid)) {
        warnings.add(`找不到巢狀 Prefab：${node.name || node._$id}（${uuid}）`);
        return { ...placement, _$type: 'Sprite' } as JsonObject;
      }
      const inner = expand(clone(link.prefab), link.assets, [...trail, uuid]);
      prefix(inner, node._$id);
      return { ...inner, ...placement } as JsonObject;
    }
    place(node, assets);
    if (Array.isArray(node._$child))
      node._$child = node._$child.map((child: JsonObject) => expand(child, assets, trail));
    return node;
  };
  const data = expand(clone(source), state.assets, []);
  return { data, urls: [...urls], warnings: [...warnings] };
}

async function preloadTextures(urls: string[]) {
  const loader = (globalThis as any).Laya?.loader;
  const failed: string[] = [];
  if (!loader || typeof loader.load !== 'function') return failed;
  for (const url of urls) {
    try {
      const result = loader.load(url, { type: (globalThis as any).Laya?.Loader?.IMAGE });
      if (!(result?.then ? await result : result)) failed.push(url);
    } catch {
      failed.push(url);
    }
  }
  return failed;
}

function setDirty(value: boolean) {
  state.dirty = value;
  setStatus(value ? 'Unsaved changes' : 'Saved', value ? 'dirty' : '');
}
function updateDirtyFromSource() {
  setDirty(Boolean(state.data && JSON.stringify(state.data) !== JSON.stringify(state.savedData)));
}

function recordHistory() {
  if (!state.data) return;
  const snapshot = clone(state.data);
  const current = state.history[state.historyIndex];
  if (current && JSON.stringify(current) === JSON.stringify(snapshot)) return;
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(snapshot);
  state.historyIndex = state.history.length - 1;
  setDirty(true);
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const playing = Boolean(state.preview);
  ($('save') as HTMLButtonElement).disabled = playing || !state.editable;
  ($('reload') as HTMLButtonElement).disabled = playing;
  ($('undo') as HTMLButtonElement).disabled = playing || state.historyIndex <= 0;
  ($('redo') as HTMLButtonElement).disabled =
    playing || state.historyIndex < 0 || state.historyIndex >= state.history.length - 1;
}

function renderTree() {
  const host = $('tree');
  host.textContent = '';
  let count = 0;
  if (!state.data) {
    $('hierarchy-count').textContent = '';
    updateNodeBar();
    return;
  }
  const render = (node: JsonObject, depth: number) => {
    count += 1;
    const item = document.createElement('div');
    item.className = `tree-node ${node._$id === state.selectedId ? 'selected' : ''}`;
    item.style.paddingLeft = `${8 + depth * 14}px`;
    item.dataset.nodeId = node._$id;
    const reference = node._$type === undefined && typeof node._$prefab === 'string';
    const link = reference ? state.linked[node._$prefab] : null;
    item.innerHTML = `${escapeHtml(node.name || node._$id)} <span class="type">${escapeHtml(reference ? 'Prefab' : node._$type)}</span>`;
    if (reference) {
      // A nested Prefab's content lives in its own file: one click opens that file.
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'link';
      open.textContent = link ? `↗ ${baseName(link.path)}` : '↗ 找不到';
      open.title = link ? `開啟 ${link.path}` : `工作區內找不到 uuid ${node._$prefab}`;
      open.disabled = !link;
      open.addEventListener('click', (event) => {
        event.stopPropagation();
        if (link) navigate(workspace.root, link.path);
      });
      item.appendChild(open);
    }
    item.addEventListener('click', () => {
      if (state.preview) return;
      finishDrag(false);
      state.selectedId = node._$id;
      renderTree();
      renderInspector();
      updateSelectionBox();
    });
    host.appendChild(item);
    for (const child of node._$child || []) render(child, depth + 1);
  };
  render(state.data, 0);
  $('hierarchy-count').textContent = `${count} 個節點`;
  updateNodeBar();
}

const escapeHtml = (value: unknown) =>
  text(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
const baseName = (value: string) => value.split('/').pop() || value;
const folderOf = (value: string) => value.split('/').slice(0, -1).join('/');
function formatAssetBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
/** A workspace-relative path the way this machine writes it, for showing and copying. */
const nativePath = (relative: string) =>
  [workspace.root?.replace(/[\\/]+$/, ''), ...relative.split('/').filter(Boolean)]
    .filter((part) => part !== undefined && part !== null)
    .join(workspace.separator);

// ---- Assets: the workspace tree, read one folder at a time, and the list of every Prefab / Scene in it
const listings = new Map<string, Listing | 'loading' | Error>();
const openFolders = new Set<string>(['']);
let assetMode: 'tree' | 'all' = 'tree';
let statics: { entries: Array<{ path: string; kind: string }>; complete: boolean } | null = null;
let staticsError = '';
let shownAsset = '';
const KIND_MARK: Record<string, string> = {
  prefab: 'LH',
  scene: 'LS',
  image: 'IMG',
  audio: 'SND',
  model: '3D',
  text: 'TXT',
  file: '·',
};

async function ensureListing(directory: string) {
  if (listings.has(directory)) return;
  listings.set(directory, 'loading');
  try {
    listings.set(directory, await api<Listing>(`/api/tree?dir=${encodeURIComponent(directory)}`));
  } catch (error) {
    listings.set(directory, error instanceof Error ? error : Error(String(error)));
  }
  renderAssets();
}

function assetRow(entry: TreeEntry, depth: number, label = entry.name) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = `asset-row ${entry.kind}`;
  row.classList.toggle('selected', entry.path === state.assetPath || entry.path === shownAsset);
  // a deep folder must not push the names out of the panel
  row.style.paddingLeft = `${6 + Math.min(depth, 10) * (narrowPage() ? 6 : 12)}px`;
  row.dataset.path = entry.path;
  row.title = nativePath(entry.path);
  const mark = document.createElement('span');
  mark.className = 'mark';
  mark.textContent =
    entry.kind === 'directory'
      ? openFolders.has(entry.path)
        ? '▾'
        : '▸'
      : KIND_MARK[entry.kind] || '·';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = label;
  row.append(mark, name);
  if (entry.kind !== 'directory' && typeof entry.bytes === 'number') {
    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = formatAssetBytes(entry.bytes);
    row.appendChild(size);
  }
  if ((entry.kind === 'image' || entry.kind === 'prefab') && entry.path !== state.assetPath) {
    // a row is a button already, so the second action inside it is a span that acts like one
    const add = document.createElement('span');
    add.className = 'add';
    add.setAttribute('role', 'button');
    add.textContent = '＋';
    add.title =
      entry.kind === 'image'
        ? '加入為 Image 節點（放在選取的節點底下）'
        : '以巢狀 Prefab 加入：只寫入參照，內容仍在它自己的檔案';
    add.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!canEdit() || !state.data) return;
      clearError();
      void (
        entry.kind === 'image' ? addImageFromAsset(entry.path) : addPrefabReference(entry.path)
      ).catch(showError);
    });
    row.appendChild(add);
  }
  row.addEventListener('click', () => {
    if (state.preview) return;
    if (entry.kind === 'directory') {
      if (openFolders.has(entry.path)) openFolders.delete(entry.path);
      else {
        openFolders.add(entry.path);
        void ensureListing(entry.path);
      }
      renderAssets();
    } else if (entry.kind === 'prefab' || entry.kind === 'scene')
      navigate(workspace.root, entry.path);
    else {
      shownAsset = entry.path;
      renderAssets();
      renderFileInfo();
      setStatus(
        `${entry.path}${typeof entry.bytes === 'number' ? ` · ${formatAssetBytes(entry.bytes)}` : ''}`,
      );
    }
  });
  row.title += '\n右鍵：更多動作';
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (state.preview) return;
    // a menu asked for from the keyboard has no pointer position: it opens at the row
    const box = row.getBoundingClientRect();
    const pointed = event.clientX > 0 || event.clientY > 0;
    openMenu(
      entry.name,
      assetMenuItems(entry),
      pointed ? event.clientX : box.left + 24,
      pointed ? event.clientY : box.bottom,
    );
  });
  return row;
}

// ---- The right-click menu of an Assets row. Changing the workspace is asked for here, by name: a plain
//      click only opens or folds, and a double click does nothing more than two clicks.
type MenuItem = { label: string; title?: string; disabled?: boolean; run: () => unknown };

function closeMenu() {
  const menu = $('context-menu');
  if (menu.hidden) return;
  menu.hidden = true;
  menu.textContent = '';
}

function openMenu(heading: string, items: MenuItem[], x: number, y: number) {
  const menu = $('context-menu');
  menu.textContent = '';
  const head = document.createElement('div');
  head.className = 'menu-head';
  head.textContent = heading;
  menu.appendChild(head);
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = item.label;
    button.title = item.title || '';
    button.disabled = Boolean(item.disabled);
    button.addEventListener('click', () => {
      closeMenu();
      clearError();
      try {
        void Promise.resolve(item.run()).catch(showError);
      } catch (error) {
        showError(error);
      }
    });
    menu.appendChild(button);
  }
  menu.hidden = false;
  // wherever the pointer was, the whole menu stays inside the one screen
  const box = menu.getBoundingClientRect();
  const page = document.body.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, page.width - box.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, page.height - box.height - 4))}px`;
  (menu.querySelector('button:not(:disabled)') as HTMLElement | null)?.focus();
}

function assetMenuItems(entry: TreeEntry): MenuItem[] {
  const copyPath: MenuItem = {
    label: '複製路徑',
    title: nativePath(entry.path),
    run: () =>
      navigator.clipboard?.writeText(nativePath(entry.path)).then(
        () => setStatus('已複製路徑'),
        () => setStatus('無法複製路徑', 'error'),
      ),
  };
  const editing = canEdit() && Boolean(state.data);
  const notEditing = state.data ? '這個檔案是唯讀預覽' : '先開啟一個 Prefab / Scene';
  if (entry.kind === 'directory')
    return [
      {
        label: openFolders.has(entry.path) ? '收合' : '展開',
        run: () => {
          if (openFolders.has(entry.path)) openFolders.delete(entry.path);
          else {
            openFolders.add(entry.path);
            void ensureListing(entry.path);
          }
          renderAssets();
        },
      },
      {
        label: '設為工作區目錄',
        title: workspace.canSwitch
          ? `把 ${nativePath(entry.path)} 當成工作區（頁面會重新開在這個目錄）`
          : '遠端連線的工作階段不能切換工作區',
        disabled: !workspace.canSwitch,
        run: () => openPath(nativePath(entry.path)),
      },
      copyPath,
    ];
  if (entry.kind === 'prefab' || entry.kind === 'scene')
    return [
      {
        label: '開啟',
        disabled: entry.path === state.assetPath,
        title: entry.path === state.assetPath ? '已經開著' : '',
        run: () => navigate(workspace.root, entry.path),
      },
      ...(entry.kind === 'prefab'
        ? [
            {
              label: '以巢狀 Prefab 加入',
              title: editing ? '只寫入參照，內容仍在它自己的檔案' : notEditing,
              disabled: !editing || entry.path === state.assetPath,
              run: () => addPrefabReference(entry.path),
            },
          ]
        : []),
      copyPath,
    ];
  if (entry.kind === 'image')
    return [
      {
        label: '加入為 Image 節點',
        title: editing ? '放在選取的節點底下，大小取圖片原尺寸' : notEditing,
        disabled: !editing,
        run: () => addImageFromAsset(entry.path),
      },
      {
        label: '設為選取節點的圖',
        title: editing ? '把選取的 Image 節點的 Skin 換成這張圖' : notEditing,
        disabled: !editing,
        run: () => useAssetAsSkin(entry.path),
      },
      copyPath,
    ];
  return [copyPath];
}

function installMenu() {
  const menu = $('context-menu');
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (!menu.hidden && !menu.contains(event.target as Node)) closeMenu();
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (menu.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    },
    true,
  );
  for (const type of ['blur', 'resize']) window.addEventListener(type, closeMenu);
  window.addEventListener('wheel', closeMenu, { passive: true, capture: true });
}

function renderAssetTree(host: HTMLElement) {
  let shown = 0;
  const render = (directory: string, depth: number) => {
    const listing = listings.get(directory);
    if (!listing) {
      void ensureListing(directory);
      return;
    }
    if (listing === 'loading' || listing instanceof Error) {
      const note = document.createElement('div');
      note.className = 'asset-note';
      note.style.paddingLeft = `${10 + depth * 12}px`;
      note.textContent = listing === 'loading' ? '讀取中…' : listing.message;
      host.appendChild(note);
      return;
    }
    for (const entry of listing.entries) {
      shown += 1;
      host.appendChild(assetRow(entry, depth));
      if (entry.kind === 'directory' && openFolders.has(entry.path)) render(entry.path, depth + 1);
    }
    if (listing.truncated) {
      const note = document.createElement('div');
      note.className = 'asset-note';
      note.textContent = '這個資料夾的項目太多，只列出前一部分。';
      host.appendChild(note);
    }
  };
  render('', 0);
  $('asset-count').textContent = shown ? `${shown} 項` : '';
}

function renderAllStatics(host: HTMLElement) {
  if (!statics) {
    const note = document.createElement('div');
    note.className = 'asset-note';
    note.textContent = staticsError || '掃描工作區內的 Prefab / Scene…';
    host.appendChild(note);
    $('asset-count').textContent = '';
    return;
  }
  const wanted = ($('asset-search') as HTMLInputElement).value.trim().toLowerCase();
  const matching = statics.entries.filter((entry) => entry.path.toLowerCase().includes(wanted));
  $('asset-count').textContent =
    `${matching.length} / ${statics.entries.length} 個${statics.complete ? '' : '（未掃完）'}`;
  const limit = 600;
  let group = '\0';
  for (const entry of matching.slice(0, limit)) {
    const folder = folderOf(entry.path);
    if (folder !== group) {
      group = folder;
      const head = document.createElement('div');
      head.className = 'asset-group';
      // rtl keeps the end of a long folder path in view; the mark restores left-to-right reading
      head.textContent = `\u200e${folder || '（工作區根目錄）'}`;
      head.title = nativePath(folder);
      host.appendChild(head);
    }
    host.appendChild(assetRow({ name: baseName(entry.path), ...entry }, 0));
  }
  if (!matching.length || matching.length > limit) {
    const note = document.createElement('div');
    note.className = 'asset-note';
    note.textContent = matching.length
      ? `還有 ${matching.length - limit} 個沒有列出，輸入關鍵字縮小範圍。`
      : '沒有符合的 Prefab / Scene。';
    host.appendChild(note);
  }
}

/** Redraw the rows where they are: the list keeps its scroll position and the row in use keeps the focus. */
function renderAssets() {
  const host = $('asset-tree');
  const scroller = host.parentElement!;
  const top = scroller.scrollTop;
  const active = document.activeElement as HTMLElement | null;
  const focused = active && host.contains(active) ? active.dataset.path : undefined;
  drawAssets(host);
  scroller.scrollTop = top;
  if (focused !== undefined)
    Array.from(host.querySelectorAll<HTMLElement>('.asset-row'))
      .find((row) => row.dataset.path === focused)
      ?.focus({ preventScroll: true });
}

function drawAssets(host: HTMLElement) {
  host.textContent = '';
  $('asset-all').setAttribute('aria-pressed', String(assetMode === 'all'));
  if (!workspace.root) {
    const note = document.createElement('div');
    note.className = 'asset-note';
    note.textContent = '還沒有工作區。';
    host.appendChild(note);
    $('asset-count').textContent = '';
    return;
  }
  if (assetMode === 'all') renderAllStatics(host);
  else renderAssetTree(host);
}

async function showAllStatics() {
  assetMode = 'all';
  renderAssets();
  if (statics || !workspace.root) return;
  try {
    statics = await api('/api/statics');
  } catch (error) {
    staticsError = error instanceof Error ? error.message : String(error);
  }
  renderAssets();
}

function installAssets() {
  // another list, or other matches: these start from the top
  const fromTop = () => {
    $('asset-tree').parentElement!.scrollTop = 0;
  };
  $('asset-all').addEventListener('click', () => {
    fromTop();
    if (assetMode === 'all') {
      assetMode = 'tree';
      renderAssets();
    } else void showAllStatics();
  });
  $('asset-search').addEventListener('input', () => {
    fromTop();
    if (assetMode !== 'all') void showAllStatics();
    else renderAssets();
  });
  // the open file's own folders are open when the page starts
  const parts = folderOf(state.assetPath).split('/').filter(Boolean);
  for (let index = 1; index <= parts.length; index += 1)
    openFolders.add(parts.slice(0, index).join('/'));
  renderAssets();
  for (const folder of openFolders) if (workspace.root) void ensureListing(folder);
}

/** Where the open file really is, what stops it from being saved, and what could not be drawn. */
function renderFileInfo() {
  const host = $('file-info');
  host.textContent = '';
  if (state.file) {
    const note = document.createElement('div');
    note.className = 'note';
    const label = document.createElement('div');
    label.textContent = '磁碟上的原始檔（存檔寫回這裡）';
    const where = document.createElement('code');
    where.textContent = state.file;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = '複製路徑';
    copy.style.marginTop = '6px';
    copy.addEventListener('click', () => {
      void navigator.clipboard?.writeText(state.file).then(
        () => setStatus('已複製路徑'),
        () => setStatus('無法複製路徑', 'error'),
      );
    });
    note.append(label, where, document.createElement('br'), copy);
    host.appendChild(note);
  }
  if (shownAsset) {
    const note = document.createElement('div');
    note.className = 'note';
    const where = document.createElement('code');
    where.textContent = nativePath(shownAsset);
    note.appendChild(where);
    if (/\.(?:png|jpe?g|webp|gif|svg)$/i.test(shownAsset)) {
      const picture = document.createElement('img');
      picture.alt = shownAsset;
      picture.src = workspaceUrl(shownAsset);
      picture.addEventListener('load', () => {
        const size = document.createElement('div');
        size.textContent = `${picture.naturalWidth} × ${picture.naturalHeight}`;
        note.appendChild(size);
      });
      note.appendChild(picture);
      if (state.data && state.editable) {
        const shown = shownAsset;
        const action = (id: string, label: string, title: string, work: () => Promise<void>) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.id = id;
          button.textContent = label;
          button.title = title;
          button.style.margin = '6px 6px 0 0';
          button.addEventListener('click', () => {
            clearError();
            void work().catch(showError);
          });
          note.appendChild(button);
        };
        note.appendChild(document.createElement('br'));
        action(
          'asset-add-image',
          '＋ 加入為 Image 節點',
          '放在選取的節點底下，大小取圖片原尺寸',
          () => addImageFromAsset(shown),
        );
        action('asset-use-image', '設為選取節點的圖', '把選取的 Image 節點的 Skin 換成這張圖', () =>
          useAssetAsSkin(shown),
        );
      }
    }
    host.appendChild(note);
  }
  const warnings = $('warnings');
  warnings.textContent = '';
  const lines = [
    ...(state.editable
      ? []
      : ['唯讀預覽：這個檔案含有編輯器不能安全寫回的內容，所以不能存檔。', ...state.issues]),
    ...state.warnings,
  ];
  if (lines.length) {
    const note = document.createElement('div');
    note.className = 'note warn';
    for (const line of lines.slice(0, 40)) {
      const row = document.createElement('div');
      row.textContent = line;
      note.appendChild(row);
    }
    if (lines.length > 40) note.append(`…還有 ${lines.length - 40} 項`);
    warnings.appendChild(note);
  }
}

const inspectorFields: Array<{
  key: string;
  label: string;
  type: 'number' | 'text' | 'checkbox';
  step?: string;
}> = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'x', label: 'X', type: 'number', step: '0.1' },
  { key: 'y', label: 'Y', type: 'number', step: '0.1' },
  { key: 'width', label: 'Width', type: 'number', step: '0.1' },
  { key: 'height', label: 'Height', type: 'number', step: '0.1' },
  { key: 'anchorX', label: 'Anchor X', type: 'number', step: '0.01' },
  { key: 'anchorY', label: 'Anchor Y', type: 'number', step: '0.01' },
  { key: 'pivotX', label: 'Pivot X', type: 'number', step: '0.1' },
  { key: 'pivotY', label: 'Pivot Y', type: 'number', step: '0.1' },
  { key: 'scaleX', label: 'Scale X', type: 'number', step: '0.01' },
  { key: 'scaleY', label: 'Scale Y', type: 'number', step: '0.01' },
  { key: 'rotation', label: 'Rotation', type: 'number', step: '0.1' },
  { key: 'alpha', label: 'Alpha', type: 'number', step: '0.01' },
  { key: 'visible', label: 'Visible', type: 'checkbox' },
  { key: 'text', label: 'Text', type: 'text' },
  { key: 'font', label: 'Font', type: 'text' },
  { key: 'fontSize', label: 'Font size', type: 'number', step: '1' },
  { key: 'color', label: 'Color', type: 'text' },
  { key: 'align', label: 'Align', type: 'text' },
  { key: 'valign', label: 'Valign', type: 'text' },
];

const canEdit = () => !state.preview && state.editable;

function editProperty(key: string, raw: string | boolean) {
  if (!canEdit()) return;
  const dataNode = findData(state.selectedId);
  const live = runtimeNode(state.selectedId);
  if (!dataNode || !live) return;
  let value: any = raw;
  const field = inspectorFields.find((item) => item.key === key);
  if (field?.type === 'number') {
    value = Number(raw);
    if (!Number.isFinite(value)) return;
  }
  dataNode[key] = value;
  if (key === 'name') live.name = value;
  else live[key] = value;
  if (key === 'name') renderTree();
  recordHistory();
  updateSelectionBox();
}

function renderInspector() {
  const host = $('inspector');
  host.textContent = '';
  const dataNode = findData(state.selectedId);
  if (!dataNode) {
    host.innerHTML = '<div class="empty">選擇一個節點開始編輯。</div>';
    return;
  }
  const reference = dataNode._$type === undefined && typeof dataNode._$prefab === 'string';
  const link = reference ? state.linked[dataNode._$prefab] : null;
  const width = Number(dataNode.width || 0);
  const height = Number(dataNode.height || 0);
  const anchorX = Number(dataNode.anchorX) || 0;
  const anchorY = Number(dataNode.anchorY) || 0;
  const pivotX = Number.isFinite(Number(dataNode.pivotX))
    ? Number(dataNode.pivotX)
    : width * anchorX;
  const pivotY = Number.isFinite(Number(dataNode.pivotY))
    ? Number(dataNode.pivotY)
    : height * anchorY;
  const kind = reference
    ? `巢狀 Prefab → ${link ? link.path : `找不到（${dataNode._$prefab}）`}`
    : dataNode._$type;
  const title = document.createElement('div');
  title.className = 'note';
  title.innerHTML = `<strong>${escapeHtml(dataNode.name || dataNode._$id)}</strong><br><code>${escapeHtml(dataPath(state.selectedId))}</code><br><span>${escapeHtml(kind)}</span><br><span>Size ${width} × ${height} · Anchor ${(anchorX * 100).toFixed(0)}% / ${(anchorY * 100).toFixed(0)}% · Pivot ${pivotX} / ${pivotY}</span>`;
  host.appendChild(title);
  for (const field of inspectorFields) {
    if (
      field.key === 'text' &&
      !['Text', 'Label'].includes(dataNode._$type) &&
      dataNode.text === undefined
    )
      continue;
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.textContent = field.label;
    row.appendChild(label);
    const input = document.createElement('input');
    input.type = field.type;
    input.value =
      field.type === 'checkbox'
        ? ''
        : text(
            dataNode[field.key] ??
              (field.type === 'number' && ['scaleX', 'scaleY', 'alpha'].includes(field.key)
                ? 1
                : 0),
          );
    input.disabled = !canEdit();
    input.dataset.field = field.key;
    if (field.type === 'number') input.step = field.step || 'any';
    if (field.type === 'checkbox') input.checked = dataNode[field.key] !== false;
    input.addEventListener('change', () =>
      editProperty(field.key, field.type === 'checkbox' ? input.checked : input.value),
    );
    row.appendChild(input);
    host.appendChild(row);
  }
  if (dataNode._$type === 'Image' || typeof dataNode.skin === 'string') {
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.textContent = 'Skin';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = text(dataNode.skin ?? '');
    input.placeholder = '圖片 id，或從 Assets 選圖';
    input.disabled = !canEdit();
    input.dataset.field = 'skin';
    input.addEventListener('change', () => {
      clearError();
      void setSkin(input.value).catch(showError);
    });
    row.append(label, input);
    host.appendChild(row);
  }
  if (dataNode.skin) {
    const row = document.createElement('div');
    row.className = 'note';
    const found = state.assets[dataNode.skin];
    row.textContent = `Skin: ${dataNode.skin}${found ? ` → ${found}` : REMOTE_ID.test(dataNode.skin) ? '' : ' → 找不到檔案'}`;
    host.appendChild(row);
  }
}

// ---- Structure: add, duplicate, reorder, delete. Only the copy in memory changes; Save writes the file.
const isReference = (node: JsonObject) =>
  node._$type === undefined && typeof node._$prefab === 'string';
const childrenOf = (node: JsonObject) => (node._$child || []) as JsonObject[];

function findParent(id: string): { parent: JsonObject; index: number } | null {
  let result: { parent: JsonObject; index: number } | null = null;
  if (state.data)
    walkData(state.data, (node, parent) => {
      if (node._$id === id && parent) result = { parent, index: childrenOf(parent).indexOf(node) };
    });
  return result;
}

function usedIds() {
  const ids = new Set<string>();
  if (state.data) walkData(state.data, (node) => ids.add(node._$id));
  return ids;
}

/** A node id nothing in this file uses yet. */
function freshId(stem: string, used: Set<string>) {
  const clean = stem.replace(/[\s/\\:"'<>]+/g, '_').replace(/^_+|_+$/g, '') || 'node';
  let id = clean;
  for (let n = 2; used.has(id); n += 1) id = `${clean}_${n}`;
  used.add(id);
  return id;
}

/** A child name no other child of `parent` uses yet: the save contract finds children by name. */
function freshName(parent: JsonObject, base: string) {
  const taken = new Set(childrenOf(parent).map((child) => child.name));
  const clean = base.replace(/\//g, '_').trim() || 'Node';
  let name = clean;
  for (let n = 2; taken.has(name); n += 1) name = `${clean}${n}`;
  return name;
}

/** Where a new node goes: inside the selected node, or right after it when that is a nested Prefab. */
function insertionPoint(): { parent: JsonObject; index: number } | null {
  const selected = findData(state.selectedId) || state.data;
  if (!selected) return null;
  if (isReference(selected)) {
    const place = findParent(selected._$id);
    return place ? { parent: place.parent, index: place.index + 1 } : null;
  }
  return { parent: selected, index: childrenOf(selected).length };
}

/** Keeps the selected row inside its own panel; the page itself is never scrolled. */
function revealTreeRow(id: string) {
  const row = Array.from(document.querySelectorAll<HTMLElement>('#tree .tree-node')).find(
    (item) => item.dataset.nodeId === id,
  );
  const box = row?.closest('.sec-body') as HTMLElement | null | undefined;
  if (!row || !box) return;
  const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const bar = $('node-bar').offsetHeight;
  if (top < bar) box.scrollTop += top - bar;
  else if (top + row.offsetHeight > box.clientHeight)
    box.scrollTop += top + row.offsetHeight - box.clientHeight;
}

function updateNodeBar() {
  const editing = canEdit() && Boolean(state.data);
  const place = editing ? findParent(state.selectedId) : null;
  const enable = (id: string, on: boolean) => {
    ($(id) as HTMLButtonElement | HTMLSelectElement).disabled = !on;
  };
  enable('node-type', editing);
  enable('node-add', editing);
  // the root is the file itself: it stays, and it has no siblings to move among
  enable('node-duplicate', Boolean(place));
  enable('node-delete', Boolean(place));
  enable('node-up', Boolean(place && place.index > 0));
  enable('node-down', Boolean(place && place.index < childrenOf(place.parent).length - 1));
}

async function commitStructure(selectId: string, message: string) {
  state.selectedId = selectId;
  recordHistory();
  await rebuild();
  updateSelectionBox();
  revealTreeRow(selectId);
  setStatus(`${message} · 尚未存檔`, 'dirty');
}

const NEW_NODE: Record<string, () => Record<string, unknown>> = {
  Sprite: () => ({ width: 100, height: 100 }),
  Image: () => ({ width: 100, height: 100 }),
  Text: () => ({ width: 200, height: 40, text: 'Text', fontSize: 24, color: '#ffffff' }),
  Box: () => ({ width: 100, height: 100 }),
};

/** `type` '' makes a node without a type of its own: a nested Prefab reference (`extra._$prefab`). */
async function addNode(type: string, extra: Record<string, unknown> = {}, wantedName = type) {
  if (!canEdit() || !state.data) return;
  if (type && !NEW_NODE[type]) throw Error(`不支援的節點類型：${type}`);
  const place = insertionPoint();
  if (!place) return;
  const name = freshName(place.parent, wantedName);
  const node = {
    _$id: freshId(name, usedIds()),
    ...(type ? { _$type: type } : {}),
    name,
    x: 0,
    y: 0,
    ...(NEW_NODE[type]?.() || {}),
    ...extra,
  } as JsonObject;
  if (!Array.isArray(place.parent._$child)) place.parent._$child = [];
  childrenOf(place.parent).splice(place.index, 0, node);
  await commitStructure(
    node._$id,
    `已新增 ${name}（在 ${place.parent.name || place.parent._$id} 底下）`,
  );
}

async function duplicateSelected() {
  const place = canEdit() ? findParent(state.selectedId) : null;
  if (!place) return;
  const copy = clone(childrenOf(place.parent)[place.index]);
  const used = usedIds();
  walkData(copy, (node) => {
    node._$id = freshId(`${node._$id}_copy`, used);
  });
  copy.name = freshName(place.parent, `${copy.name || 'Node'}_copy`);
  childrenOf(place.parent).splice(place.index + 1, 0, copy);
  await commitStructure(copy._$id, `已複製為 ${copy.name}`);
}

async function deleteSelected() {
  const place = canEdit() ? findParent(state.selectedId) : null;
  if (!place) return;
  const list = childrenOf(place.parent);
  const [gone] = list.splice(place.index, 1);
  let count = 0;
  walkData(gone, () => {
    count += 1;
  });
  const next = list[place.index] || list[place.index - 1] || place.parent;
  await commitStructure(
    next._$id,
    `已刪除 ${gone.name || gone._$id}${count > 1 ? `（連同 ${count - 1} 個子節點）` : ''} · Ctrl+Z 復原`,
  );
}

async function moveSelected(delta: -1 | 1) {
  const place = canEdit() ? findParent(state.selectedId) : null;
  if (!place) return;
  const list = childrenOf(place.parent);
  const to = place.index + delta;
  if (to < 0 || to >= list.length) return;
  [list[place.index], list[to]] = [list[to], list[place.index]];
  await commitStructure(state.selectedId, delta < 0 ? '已上移（較早繪製）' : '已下移（較晚繪製）');
}

const resolveOnServer = (body: Record<string, unknown>) =>
  api('/api/resolve', { root: workspace.root, path: state.assetPath, ...body });
const stemOf = (relative: string) => baseName(relative).replace(/\.[^.]+$/, '');

function pictureSize(relative: string) {
  return new Promise<{ width: number; height: number } | null>((resolve) => {
    const picture = new Image();
    picture.onload = () => resolve({ width: picture.naturalWidth, height: picture.naturalHeight });
    picture.onerror = () => resolve(null);
    picture.src = workspaceUrl(relative);
  });
}

/** The id to write into this Prefab for a picture of the workspace; the file itself is not touched. */
async function pictureId(relative: string) {
  const answer = await resolveOnServer({ files: [relative] });
  const id = answer.ids?.[relative];
  if (typeof id !== 'string' || !id)
    throw Error(`${relative} 不在這個 Prefab 讀得到圖片的位置，沒有 id 可以指到它。`);
  state.assets[id] = relative;
  return id;
}

async function addImageFromAsset(relative: string) {
  if (!canEdit()) return;
  const [id, size] = await Promise.all([pictureId(relative), pictureSize(relative)]);
  await addNode('Image', { skin: id, ...(size || {}) }, stemOf(relative));
}

async function useAssetAsSkin(relative: string) {
  if (!canEdit()) return;
  const dataNode = findData(state.selectedId);
  if (!dataNode || dataNode._$type !== 'Image')
    throw Error('先在階層選一個 Image 節點，再把這張圖設給它。');
  dataNode.skin = await pictureId(relative);
  await commitStructure(dataNode._$id, `Skin → ${dataNode.skin}`);
}

async function setSkin(raw: string) {
  if (!canEdit()) return;
  const dataNode = findData(state.selectedId);
  if (!dataNode) return;
  const id = raw.trim();
  if (id && !REMOTE_ID.test(id) && !state.assets[id]) {
    const answer = await resolveOnServer({ ids: [id] });
    Object.assign(state.assets, answer.assets || {});
  }
  if (id) dataNode.skin = id;
  else delete dataNode.skin;
  await commitStructure(
    dataNode._$id,
    !id
      ? '已清除 Skin'
      : REMOTE_ID.test(id) || state.assets[id]
        ? `Skin → ${id}`
        : `找不到圖片 ${id}`,
  );
}

/** Nests another Prefab by reference: only its uuid and a placement are written here. */
async function addPrefabReference(relative: string) {
  if (!canEdit()) return;
  if (relative === state.assetPath) throw Error('Prefab 不能巢狀放進它自己。');
  const answer = await resolveOnServer({ prefabs: [relative] });
  const found = answer.prefabs?.[relative];
  if (!found || found.error) throw Error(found?.error || `無法讀取 ${relative}`);
  const inner = Object.values(found.linked || {}) as Array<LinkedPrefab | null>;
  if (inner.some((link) => link?.path === state.assetPath))
    throw Error(`${relative} 裡面已經放了這個 Prefab，互相巢狀會無限循環。`);
  state.linked[found.uuid] = {
    path: found.path,
    prefab: found.prefab,
    assets: found.assets || {},
  };
  for (const [uuid, link] of Object.entries(found.linked || {}))
    if (!state.linked[uuid]) state.linked[uuid] = link as LinkedPrefab | null;
  await addNode('', { _$prefab: found.uuid }, stemOf(relative));
}

function installStructure() {
  const run = (work: () => Promise<void>) => {
    clearError();
    void work().catch(showError);
  };
  $('node-add').addEventListener('click', () =>
    run(() => addNode(($('node-type') as HTMLSelectElement).value)),
  );
  $('node-duplicate').addEventListener('click', () => run(duplicateSelected));
  $('node-delete').addEventListener('click', () => run(deleteSelected));
  $('node-up').addEventListener('click', () => run(() => moveSelected(-1)));
  $('node-down').addEventListener('click', () => run(() => moveSelected(1)));
  window.addEventListener('keydown', (event) => {
    if (
      state.preview ||
      !canEdit() ||
      document.querySelector('dialog[open]') ||
      !$('context-menu').hidden
    )
      return;
    const target = event.target as HTMLElement | null;
    // a key typed into a field belongs to that field
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target?.isContentEditable
    )
      return;
    const command = event.ctrlKey || event.metaKey;
    if (event.key === 'Delete' && !command && !event.altKey) {
      event.preventDefault();
      run(deleteSelected);
    } else if (command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      run(duplicateSelected);
    }
  });
  updateNodeBar();
}

// ---- The canvas fills whatever the floating panels leave free; the page itself never scrolls.
let fitFrame = 0;
function scheduleFitStage() {
  if (fitFrame) return;
  fitFrame = requestAnimationFrame(() => {
    fitFrame = 0;
    fitStage();
  });
}

function installResponsiveLayout() {
  const observer = new ResizeObserver(scheduleFitStage);
  for (const id of ['stage-panel', 'left-panel', 'right-panel', 'zoom']) observer.observe($(id));
  const top = document.querySelector('.top');
  if (top) observer.observe(top);
  window.addEventListener('resize', scheduleFitStage);
  window.visualViewport?.addEventListener('resize', scheduleFitStage);
  const cleanup = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    observer.disconnect();
    cancelAnimationFrame(fitFrame);
    fitFrame = 0;
    window.removeEventListener('resize', scheduleFitStage);
    window.visualViewport?.removeEventListener('resize', scheduleFitStage);
    window.removeEventListener('pagehide', cleanup);
  };
  window.addEventListener('pagehide', cleanup);
}

const shown = (element: Element | null): element is HTMLElement =>
  Boolean(element) && getComputedStyle(element as Element).display !== 'none';

/** The part of the page no floating panel covers, in page pixels. */
function freeRect() {
  const page = $('stage-panel').getBoundingClientRect();
  const gap = 8;
  const left = page.left + gap,
    right = page.right - gap;
  let top = page.top + gap,
    bottom = page.bottom - gap;
  const bar = document.querySelector('.top');
  if (shown(bar)) {
    // the bar wraps onto a second row on a narrow page; the panels start below wherever it ends
    document.body.style.setProperty('--bar', `${bar.offsetHeight}px`);
    top = bar.getBoundingClientRect().bottom + gap;
  }
  const zoom = $('zoom');
  if (shown(zoom)) bottom = Math.min(bottom, zoom.getBoundingClientRect().top - gap);
  let inner = { left, right };
  for (const id of ['left-panel', 'left-unfold']) {
    const element = $(id);
    if (shown(element))
      inner.left = Math.max(inner.left, element.getBoundingClientRect().right + gap);
  }
  for (const id of ['right-panel', 'right-unfold']) {
    const element = $(id);
    if (shown(element))
      inner.right = Math.min(inner.right, element.getBoundingClientRect().left - gap);
  }
  // On a page too narrow for both panels and a canvas, the canvas keeps the page and the panels float over it.
  if (inner.right - inner.left < 160) inner = { left, right };
  return {
    left: inner.left,
    top,
    width: Math.max(1, inner.right - inner.left),
    height: Math.max(1, bottom - top),
  };
}

const MAX_ZOOM = 8;
let fitScale = 1;
const currentScale = () => view.zoom || fitScale;

function fitStage() {
  const panel = document.getElementById('stage-panel');
  if (!panel) return;
  const shell = $('stage-shell');
  const free = freeRect();
  if (document.body.classList.contains('no-asset')) {
    // nothing to draw yet: the "open something" card takes the middle of the free area
    const card = $('empty-state');
    card.style.width = `${Math.max(200, Math.min(620, free.width - 8))}px`;
    card.style.maxHeight = `${Math.max(120, free.height - 8)}px`;
    card.style.left = `${free.left + free.width / 2}px`;
    card.style.top = `${free.top + free.height / 2}px`;
    return;
  }
  fitScale = Math.max(
    0.01,
    Math.min(1, (free.width - 2) / state.designWidth, (free.height - 2) / state.designHeight),
  );
  const scale = currentScale();
  const width = Math.max(1, state.designWidth * scale);
  const height = Math.max(1, state.designHeight * scale);
  // Resize the container, not the managed Retina canvas. Laya owns its backing
  // dimensions, native CSS transform and corresponding input transform.
  shell.style.width = `${width}px`;
  shell.style.height = `${height}px`;
  shell.style.left = `${free.left + (free.width - width) / 2 - 1 + view.panX}px`;
  shell.style.top = `${free.top + (free.height - height) / 2 - 1 + view.panY}px`;
  $('zoom-value').textContent = `${Math.round(scale * 100)}%`;
  $('zoom-fit').setAttribute('aria-pressed', String(!view.zoom && !view.panX && !view.panY));
  state.context?.resize();
  updateSelectionBox();
}

function setZoom(next: number) {
  const before = currentScale();
  const limit = Math.min(MAX_ZOOM, 8192 / Math.max(state.designWidth, state.designHeight));
  const scale = Math.max(0.02, Math.min(limit, next));
  // what was at the middle of the free area stays there
  view.panX *= scale / before;
  view.panY *= scale / before;
  view.zoom = scale;
  fitStage();
}

function installView() {
  $('zoom-in').addEventListener('click', () => setZoom(currentScale() * 1.25));
  $('zoom-out').addEventListener('click', () => setZoom(currentScale() / 1.25));
  $('zoom-fit').addEventListener('click', () => {
    view.zoom = 0;
    view.panX = 0;
    view.panY = 0;
    fitStage();
  });
  const panel = $('stage-panel');
  panel.addEventListener(
    'wheel',
    (event) => {
      if (document.body.classList.contains('no-asset')) return;
      event.preventDefault();
      if (event.ctrlKey || event.metaKey)
        setZoom(currentScale() * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
      else {
        view.panX -= event.shiftKey ? event.deltaY : event.deltaX;
        view.panY -= event.shiftKey ? 0 : event.deltaY;
        fitStage();
      }
    },
    { passive: false },
  );
  // Drag the empty background (or hold the middle button anywhere on the canvas) to move the view.
  let pan: { id: number; x: number; y: number; panX: number; panY: number } | undefined;
  panel.addEventListener('pointerdown', (event) => {
    if (document.body.classList.contains('no-asset')) return;
    const background = event.target === panel;
    if (!(event.button === 1 || (event.button === 0 && background))) return;
    pan = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX: view.panX,
      panY: view.panY,
    };
    panel.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  panel.addEventListener('pointermove', (event) => {
    if (!pan || event.pointerId !== pan.id) return;
    view.panX = pan.panX + event.clientX - pan.x;
    view.panY = pan.panY + event.clientY - pan.y;
    fitStage();
  });
  const end = (event: PointerEvent) => {
    if (pan && event.pointerId === pan.id) pan = undefined;
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);
}

// ---- Floating panels: fold to an edge tab, unfold again; sections inside fold on their heading
const PANELS_KEY = 'zhuda-prefab-editor:panels';
function readStored<T>(key: string, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value ?? fallback;
  } catch {
    return fallback;
  }
}
function writeStored(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode: the choice lasts for this page only
  }
}

/** Narrower than this, a page has room for the canvas and one panel at most. */
const NARROW_PAGE = 720;
const narrowPage = () => document.body.clientWidth < NARROW_PAGE;

function installPanels() {
  // A remembered choice holds where both panels fit. On a narrow page both start folded, and opening
  // one folds the other, so the canvas is never buried under two panels.
  const stored = narrowPage() ? {} : readStored<Record<string, boolean>>(PANELS_KEY, {});
  const sections = readStored<Record<string, boolean>>(PANELS_KEY, {});
  const folded: Record<string, boolean> = {
    left: stored.left ?? narrowPage(),
    right: stored.right ?? document.body.clientWidth < 1100,
    'sec-hierarchy': sections['sec-hierarchy'] ?? false,
    'sec-assets': sections['sec-assets'] ?? false,
  };
  const apply = () => {
    document.body.classList.toggle('left-folded', folded.left);
    document.body.classList.toggle('right-folded', folded.right);
    for (const id of ['sec-hierarchy', 'sec-assets']) $(id).classList.toggle('folded', folded[id]);
    $('left-unfold').setAttribute('aria-expanded', String(!folded.left));
    $('right-unfold').setAttribute('aria-expanded', String(!folded.right));
    scheduleFitStage();
  };
  const set = (name: string, value: boolean) => {
    folded[name] = value;
    if (!value && narrowPage()) {
      if (name === 'left') folded.right = true;
      if (name === 'right') folded.left = true;
    }
    // what a narrow page forced is not what the artist chose for a wide one
    if (!narrowPage()) writeStored(PANELS_KEY, folded);
    else
      writeStored(PANELS_KEY, {
        ...readStored<Record<string, boolean>>(PANELS_KEY, {}),
        'sec-hierarchy': folded['sec-hierarchy'],
        'sec-assets': folded['sec-assets'],
      });
    apply();
  };
  $('left-fold').addEventListener('click', () => set('left', true));
  $('left-unfold').addEventListener('click', () => set('left', false));
  $('right-fold').addEventListener('click', () => set('right', true));
  $('right-unfold').addEventListener('click', () => set('right', false));
  for (const head of Array.from(document.querySelectorAll<HTMLElement>('.sec-head[data-fold]')))
    head.addEventListener('click', () => set(head.dataset.fold!, !folded[head.dataset.fold!]));
  // a window dragged narrow keeps one panel, not two
  window.addEventListener('resize', () => {
    if (!narrowPage() || folded.left || folded.right) return;
    folded.right = true;
    apply();
  });
  apply();
}

function stageToOverlay(point: Laya.Point) {
  const canvas = state.context.canvas.getBoundingClientRect();
  const shell = $('stage-shell');
  const origin = shell.getBoundingClientRect();
  return {
    x:
      canvas.left -
      origin.left -
      shell.clientLeft +
      (point.x * canvas.width) / state.context.stage.width,
    y:
      canvas.top -
      origin.top -
      shell.clientTop +
      (point.y * canvas.height) / state.context.stage.height,
  };
}

function updateSelectionBox() {
  const box = $('selection-box');
  const anchor = $('anchor-marker');
  const live = runtimeNode(state.selectedId);
  if (state.preview || !live || !state.context) {
    box.style.display = 'none';
    anchor.style.display = 'none';
    return;
  }
  const project = (x: number, y: number) =>
    stageToOverlay(live.localToGlobal(new Laya.Point(x, y)));
  const origin = project(0, 0),
    xAxis = project(1, 0),
    yAxis = project(0, 1);
  // Three transformed points retain rotation, reflection, pivots and every
  // ancestor transform. A local x/y rectangle cannot represent nested bounds.
  box.style.display = 'block';
  box.style.left = '0px';
  box.style.top = '0px';
  box.style.width = `${Math.max(0, live.width)}px`;
  box.style.height = `${Math.max(0, live.height)}px`;
  box.style.transformOrigin = '0 0';
  box.style.transform = `matrix(${xAxis.x - origin.x},${xAxis.y - origin.y},${yAxis.x - origin.x},${yAxis.y - origin.y},${origin.x},${origin.y})`;
  const pivot = project(live.pivotX, live.pivotY);
  anchor.style.display = 'block';
  anchor.style.left = `${pivot.x}px`;
  anchor.style.top = `${pivot.y}px`;
}

function pointerInParent(event: PointerEvent, node: any): Laya.Point | undefined {
  const rect = state.context.canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const point = new Laya.Point(
    ((event.clientX - rect.left) * state.context.stage.width) / rect.width,
    ((event.clientY - rect.top) * state.context.stage.height) / rect.height,
  );
  const local = node.parent.globalToLocal(point);
  // A zero-scale ancestor has no inverse; ignore the gesture without writing NaN.
  if (Number.isFinite(local.x) && Number.isFinite(local.y)) return local;
}

function finishDrag(commit: boolean) {
  const drag = state.drag;
  if (!drag) return;
  state.drag = undefined;
  if (!commit) {
    const data = findData(drag.id),
      live = runtimeNode(drag.id);
    if (data && live) {
      for (const key of ['x', 'y']) {
        if (Object.hasOwn(drag.before, key)) data[key] = drag.before[key];
        else delete data[key];
      }
      live.x = drag.x;
      live.y = drag.y;
    }
  } else recordHistory();
  if (drag.canvas.hasPointerCapture(drag.pointerId))
    drag.canvas.releasePointerCapture(drag.pointerId);
  updateDirtyFromSource();
  renderInspector();
  updateSelectionBox();
}

/** Take out of the preview tree every picture that did not load, so one bad file cannot stop the rest. */
function dropFailedTextures(node: JsonObject, failed: Set<string>) {
  if (typeof node.skin === 'string' && failed.has(node.skin)) delete node.skin;
  if (Array.isArray(node._gcmds))
    node._gcmds = node._gcmds.filter(
      (command: any) => !(command?._$type === 'DrawTextureCmd' && failed.has(command.textureId)),
    );
  for (const child of node._$child || []) dropFailedTextures(child, failed);
}

async function rebuild() {
  finishDrag(false);
  if (!state.data || !state.context) return;
  const serial = ++state.loadSerial;
  if (state.root) {
    state.root.destroy?.(true);
    state.root = null;
  }
  const built = buildPreview(state.data);
  const failed = await preloadTextures(built.urls);
  if (serial !== state.loadSerial) return;
  if (failed.length) dropFailedTextures(built.data, new Set(failed));
  state.warnings = [
    ...built.warnings,
    ...failed.map(
      (url) => `圖片讀不進來：${decodeURIComponent(url.replace(/^\/__project\//, ''))}`,
    ),
  ];
  state.root = ZhudaPrefab.instantiate(built.data, state.context.rootScene);
  indexRuntime(state.root, state.data);
  ZhudaEngine.flushRenderFrames(4);
  renderTree();
  renderInspector();
  renderFileInfo();
  fitStage();
}

/** The .lh / .ls this page shows: workspace-relative, forward slashes. */
let requestedAsset = '';
let loadRequest = 0;

async function loadFromServer(resetHistory = true) {
  if (state.preview) return false;
  state.ready = false;
  updatePreviewUI();
  finishDrag(false);
  clearError();
  const query = new URLSearchParams();
  if (requestedAsset) query.set('prefab', requestedAsset);
  if (workspace.root) query.set('root', workspace.root);
  const request = ++loadRequest;
  const payload = await api(`/api/prefab?${query}`);
  // a later click asked for another file while this one was on its way: the later one is shown
  if (request !== loadRequest) return false;
  const data = payload.prefab as JsonObject;
  state.data = data;
  state.revision = payload.revision;
  state.assetPath = payload.path;
  state.file = payload.file || '';
  state.editable = payload.editable !== false;
  state.issues = Array.isArray(payload.issues) ? payload.issues : [];
  state.assets = payload.assets || {};
  state.linked = payload.linked || {};
  state.warnings = [];
  state.selectedId = data._$id;
  state.savedData = clone(data);
  document.body.classList.toggle('read-only', !state.editable);
  const meta = data._zhudaMeta;
  const canvas = meta?.designCanvas;
  const width = Number(canvas?.width ?? data.width ?? 800);
  const height = Number(canvas?.height ?? data.height ?? 600);
  state.designWidth = Number.isFinite(width) && width > 0 ? width : 800;
  state.designHeight = Number.isFinite(height) && height > 0 ? height : 600;
  stageDesign.width = state.designWidth;
  stageDesign.height = state.designHeight;
  const metaLabel = meta?.assetId && meta.assetId !== payload.path ? ` · ${meta.assetId}` : '';
  const pathLabel = $('path');
  pathLabel.textContent = `${payload.path}${metaLabel} · ${canvas?.width || data.width || 800}×${canvas?.height || data.height || 600}`;
  pathLabel.title = state.file;
  document.title = `${baseName(payload.path)} · Zhuda ${/\.ls$/i.test(payload.path) ? 'Scene' : 'Prefab'} Editor`;
  if (resetHistory) {
    state.history = [clone(data)];
    state.historyIndex = 0;
    setDirty(false);
  }
  renderFileInfo();
  if (state.context) {
    await rebuild();
    revealTreeRow(state.selectedId);
    state.ready = true;
    updatePreviewUI();
  }
  updateHistoryButtons();
  if (!state.editable) setStatus('唯讀預覽');
  return true;
}

async function saveToServer() {
  if (state.preview) return;
  if (!state.editable) throw Error('這個檔案是唯讀預覽，不能存檔。');
  finishDrag(true);
  if (!state.data) return;
  clearError();
  setStatus('Saving…');
  let payload;
  try {
    payload = await api('/api/save', {
      root: workspace.root,
      path: state.assetPath,
      baseRevision: state.revision,
      prefab: state.data,
    });
  } catch (error: any) {
    if (error?.status === 409)
      throw Error(`${error.message}\nReload first to avoid overwriting another artist's changes.`);
    throw error;
  }
  state.revision = payload.revision;
  state.savedData = clone(state.data);
  state.history[state.historyIndex] = clone(state.data);
  setDirty(false);
  setStatus(payload.saved ? `Saved · backup ${payload.backup}` : 'Saved');
}

async function moveHistory(delta: number) {
  if (state.preview) return;
  finishDrag(false);
  const next = state.historyIndex + delta;
  if (next < 0 || next >= state.history.length) return;
  state.historyIndex = next;
  state.data = clone(state.history[next]);
  state.selectedId = state.data._$id;
  await rebuild();
  revealTreeRow(state.selectedId);
  updateDirtyFromSource();
  updateHistoryButtons();
}

function installDrag() {
  document.addEventListener('pointerdown', (event) => {
    const canvas = state.context?.canvas as HTMLCanvasElement | undefined;
    const node = runtimeNode(state.selectedId),
      before = findData(state.selectedId);
    if (
      !canEdit() ||
      state.drag ||
      event.button !== 0 ||
      !canvas ||
      event.target !== canvas ||
      !node?.parent ||
      !before
    )
      return;
    const start = pointerInParent(event, node);
    if (!start) return;
    state.drag = {
      id: state.selectedId,
      pointerId: event.pointerId,
      canvas,
      start,
      before: clone(before),
      x: node.x,
      y: node.y,
    };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  document.addEventListener('pointermove', (event) => {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const data = findData(drag.id),
      node = runtimeNode(drag.id);
    if (!data || !node?.parent) return;
    const point = pointerInParent(event, node);
    if (!point) return;
    data.x = drag.x + point.x - drag.start.x;
    data.y = drag.y + point.y - drag.start.y;
    node.x = data.x;
    node.y = data.y;
    updateSelectionBox();
    renderInspector();
    updateDirtyFromSource();
  });
  document.addEventListener('pointerup', (event) => {
    if (event.pointerId === state.drag?.pointerId) finishDrag(true);
  });
  document.addEventListener('pointercancel', (event) => {
    if (event.pointerId === state.drag?.pointerId) finishDrag(false);
  });
  document.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === state.drag?.pointerId) finishDrag(false);
  });
  window.addEventListener('blur', () => finishDrag(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) finishDrag(false);
  });
}

function updatePreviewUI() {
  const playing = Boolean(state.preview);
  document.body.classList.toggle('play-mode', playing);
  const button = $('play') as HTMLButtonElement;
  button.disabled = !state.ready || !state.context || !state.previewConfig;
  button.textContent = playing ? '■ Stop' : '▶ Play';
  button.title = playing
    ? 'Stop：還原編輯狀態，互動變更不會寫入原始資產'
    : state.previewConfig
      ? 'Run interactive preview; Stop restores your edits'
      : 'No interactive preview controller configured for this project';
  button.setAttribute('aria-pressed', String(playing));
  updateHistoryButtons();
  updateNodeBar();
  renderInspector();
  updateSelectionBox();
}

async function loadPreviewConfig() {
  const config = await api('/api/editor');
  state.previewConfig = config.previewController
    ? { url: config.previewController.url, timeoutMs: config.previewTimeoutMs }
    : undefined;
  if (config.previewControllerError)
    state.issues = [...state.issues, `互動預覽控制器無法建置：${config.previewControllerError}`];
  updatePreviewUI();
}

async function stopPreview(rebuildRoot = true) {
  const session = state.preview;
  if (!session) return;
  state.preview = undefined;
  session.dispose();
  ++state.loadSerial;
  if (rebuildRoot) await rebuild();
  if (!state.preview) {
    updatePreviewUI();
    updateDirtyFromSource();
  }
  if (session.errors.length)
    showError(Error(`Preview cleanup failed: ${session.errors.map(String).join('; ')}`));
}

async function startPreview() {
  if (!state.ready || state.preview || !state.previewConfig || !state.context || !state.data)
    return;
  finishDrag(false);
  clearError();
  const session = new PrefabEditorPreviewSession();
  const config = state.previewConfig,
    assetPath = state.assetPath;
  state.preview = session;
  updatePreviewUI();
  setStatus('Starting preview…');
  try {
    await rebuild();
    const root = state.root;
    await session.mount(async () => {
      const module: ZhudaPrefabEditorPreviewModule = await import(config.url);
      if (session.signal.aborted) throw session.signal.reason;
      if (typeof module.mount !== 'function')
        throw Error('Preview controller must export mount(context)');
      const context = session.context({
        root,
        assetPath,
        canvas: state.context.canvas,
        stage: state.context.stage,
        runtime: state.context.runtime,
        assetUrl: encodedProjectUrl,
      });
      return module.mount(context);
    }, config.timeoutMs);
    if (state.preview === session) setStatus('Play · interactive preview');
  } catch (error) {
    if (state.preview !== session) return;
    await stopPreview();
    showError(error);
  }
}

function applyAgentView() {
  const params = new URLSearchParams(location.search);
  const agent = params.get('view') === 'agent';
  document.body.classList.toggle('agent-view', agent);
  const button = $('agent-view') as HTMLButtonElement;
  button.textContent = agent ? 'Editor View' : 'Agent View';
  button.setAttribute('aria-pressed', String(agent));
  button.onclick = () => {
    const next = new URLSearchParams(location.search);
    if (agent) next.delete('view');
    else next.set('view', 'agent');
    history.replaceState(null, '', `${location.pathname}${next.toString() ? `?${next}` : ''}`);
    applyAgentView();
    scheduleFitStage();
  };
}

// ---- Workspaces: any directory of this machine, opened where it is. Nothing is copied or uploaded.
const RECENTS_KEY = 'zhuda-prefab-editor:recents';
type Recent = { root: string; prefab: string | null };
const samePath = (a: string | null, b: string | null) =>
  Boolean(a) &&
  Boolean(b) &&
  (a === b || (workspace.separator === '\\' && a!.toLowerCase() === b!.toLowerCase()));

function pageUrl(root: string | null, prefab: string | null, keepOthers = false) {
  const current = new URLSearchParams(location.search);
  // The address of this same page keeps whatever else it carries (a preview controller may read it);
  // the address of another asset starts clean and keeps only the view.
  const next = keepOthers ? new URLSearchParams(current) : new URLSearchParams();
  for (const key of ['root', 'prefab', 'asset']) next.delete(key);
  if (root) next.set('root', root);
  if (prefab) next.set('prefab', prefab);
  if (current.get('view') === 'agent') next.set('view', 'agent');
  return `${location.pathname}${next.toString() ? `?${next}` : ''}`;
}

function remember(root: string, prefab: string | null) {
  const list = readStored<Recent[]>(RECENTS_KEY, []).filter(
    (item) =>
      item && typeof item.root === 'string' && !(item.root === root && item.prefab === prefab),
  );
  list.unshift({ root, prefab });
  writeStored(RECENTS_KEY, list.slice(0, 8));
}

const mayLeave = () =>
  !state.dirty || window.confirm('目前的修改還沒存檔，要放棄並開啟別的檔案嗎？');

/** The Laya runtime of this page: started once, by the first file that is shown. */
let engine: Promise<void> | null = null;
async function startEngine() {
  fitStage();
  state.context = await ZhudaEngine.boot({
    container: '#stage',
    width: state.designWidth,
    height: state.designHeight,
    designSize: stageDesign,
    dprCap: Math.min(window.devicePixelRatio || 1, 2),
    features: [...PREFAB_EDITOR_FEATURES],
    renderer: 'webgl',
    bgColor: '#0b1220',
    onResize: () => updateSelectionBox(),
  });
  installView();
  installDrag();
  await loadPreviewConfig();
  await rebuild();
  state.ready = true;
  updatePreviewUI();
  scheduleFitStage();
  setStatus(state.editable ? 'Saved' : '唯讀預覽');
}

/**
 * Show another file of this workspace in the same page. The canvas, the Hierarchy and the Inspector
 * take the new file; the Assets panel keeps its open folders and its scroll position.
 */
let opening = 0;
async function openAsset(path: string, record = true) {
  if (state.preview || !workspace.root) return;
  if (path === state.assetPath && state.data) return;
  clearError();
  const before = requestedAsset;
  requestedAsset = path;
  setStatus('開啟中…');
  // the canvas says it is busy until the new file is drawn
  opening += 1;
  $('stage-panel').setAttribute('aria-busy', 'true');
  try {
    let loaded = false;
    try {
      loaded = await loadFromServer(true);
    } catch (error) {
      // the file that was open stays open
      if (requestedAsset === path) requestedAsset = before;
      state.ready = Boolean(state.context && state.data);
      updatePreviewUI();
      setStatus('無法開啟', 'error');
      throw error;
    }
    if (!loaded) return;
    shownAsset = '';
    view.zoom = 0;
    view.panX = 0;
    view.panY = 0;
    remember(workspace.root, state.assetPath);
    document.body.classList.remove('no-asset');
    const address = pageUrl(workspace.root, state.assetPath);
    if (record && address !== `${location.pathname}${location.search}`)
      history.pushState(null, '', address);
    renderAssets();
    renderFileInfo();
    if (state.context) fitStage();
    else await (engine ??= startEngine());
  } finally {
    opening -= 1;
    if (!opening) $('stage-panel').removeAttribute('aria-busy');
  }
}

/** Show another asset: in place when it is in this workspace, as a new page when the workspace changes. */
function navigate(root: string | null, prefab: string | null) {
  if (state.preview) return;
  const here = Boolean(prefab) && Boolean(workspace.root) && samePath(root, workspace.root);
  if (here && prefab === state.assetPath && state.data) return;
  if (!mayLeave()) return;
  if (here) {
    void openAsset(prefab!).catch(showError);
    return;
  }
  state.dirty = false;
  location.assign(pageUrl(root, prefab));
}

// Back / Forward step through the files opened in this page.
window.addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search);
  const root = params.get('root');
  const prefab = params.get('prefab') || params.get('asset');
  applyAgentView();
  if (samePath(root, workspace.root) && (prefab || '') === state.assetPath) return;
  if (state.preview || !mayLeave()) {
    history.pushState(null, '', pageUrl(workspace.root, state.assetPath || null, true));
    return;
  }
  if (prefab && samePath(root, workspace.root)) void openAsset(prefab, false).catch(showError);
  else {
    state.dirty = false;
    location.reload();
  }
});

/** Open what the artist typed, pasted or picked: a directory, a .lh or a .ls — at its real place. */
async function openPath(entered: string) {
  if (!workspace.canSwitch) throw Error('遠端連線的工作階段不能切換工作區。');
  if (!entered.trim()) throw Error('請輸入目錄、.lh 或 .ls 的完整路徑。');
  if (state.preview || !mayLeave()) return;
  clearError();
  setStatus('開啟中…');
  const opened = await api<Workspace>('/api/workspace/open', { path: entered });
  if (opened.root) remember(opened.root, opened.prefab);
  state.dirty = false;
  location.assign(pageUrl(opened.root, opened.prefab));
}

async function pickNative(kind: 'directory' | 'file') {
  if (!workspace.canSwitch) throw Error('遠端連線的工作階段不能切換工作區。');
  clearError();
  setStatus(kind === 'file' ? '請在系統視窗選 .lh / .ls…' : '請在系統視窗選資料夾…');
  const picked = await api<{ path: string | null }>('/api/workspace/pick', { kind });
  if (!picked.path) {
    setStatus('已取消');
    return;
  }
  await openPath(picked.path);
}

function showLocateDialog(title: string, message: string, choices: string[]) {
  const dialog = $('locate-dialog') as HTMLDialogElement;
  $('locate-title').textContent = title;
  $('locate-text').textContent = message;
  const host = $('locate-choices');
  host.textContent = '';
  const choose = (label: string, action: () => Promise<unknown>) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      dialog.close();
      void action().catch(showError);
    });
    host.appendChild(button);
  };
  for (const found of choices) choose(found, () => openPath(found));
  choose('用系統視窗選資料夾…', () => pickNative('directory'));
  choose('用系統視窗選 .lh / .ls…', () => pickNative('file'));
  ($('locate-path') as HTMLInputElement).value = '';
  if (!dialog.open) dialog.showModal();
}

const LOOKS_LIKE_PATH = /^(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/)/;

/**
 * A drop. A browser hands a page the dropped content but never its location, so the page describes what it
 * was given (a file: name, size, SHA-256; a directory: name and first-level content) and the editor's own
 * server finds where that really is on disk. The dropped bytes themselves are not sent or kept.
 */
async function openDropped(transfer: DataTransfer) {
  // Everything that reads the transfer happens before the first await; it is dead afterwards.
  const texts = ['text/uri-list', 'text/plain'].map((type) => transfer.getData(type).trim());
  const item = Array.from(transfer.items).find((candidate) => candidate.kind === 'file');
  const entry: any = item && (item as any).webkitGetAsEntry?.();
  const file = item?.getAsFile() || transfer.files[0] || null;

  const written = texts
    .flatMap((value) => value.split(/\r?\n/))
    .map((line) => line.trim())
    .find((line) => LOOKS_LIKE_PATH.test(line));
  if (!entry && !file && written) return openPath(written);
  if (!entry && !file) throw Error('拖進來的不是目錄或檔案。');

  let descriptor: Record<string, unknown>;
  const name: string = entry?.name || file?.name || '';
  if (entry?.isDirectory) {
    const children = await new Promise<any[]>((resolve, reject) => {
      const reader = entry.createReader();
      const all: any[] = [];
      const next = () =>
        reader.readEntries((batch: any[]) => {
          if (!batch.length || all.length >= 64) resolve(all.slice(0, 64));
          else {
            all.push(...batch);
            next();
          }
        }, reject);
      next();
    });
    descriptor = {
      kind: 'directory',
      name,
      children: await Promise.all(
        children.map(async (child) => ({
          name: child.name,
          kind: child.isDirectory ? 'directory' : 'file',
          size: child.isDirectory
            ? undefined
            : await new Promise<number | undefined>((resolve) =>
                child.file(
                  (inner: File) => resolve(inner.size),
                  () => resolve(undefined),
                ),
              ),
        })),
      ),
    };
  } else {
    if (!file) throw Error('讀不到拖進來的檔案。');
    if (!/\.(?:lh|ls)$/i.test(name))
      throw Error(`只能開啟目錄、.lh Prefab 或 .ls Scene（拖進來的是 ${name}）。`);
    const bytes = await file.arrayBuffer();
    const digest = crypto.subtle ? await crypto.subtle.digest('SHA-256', bytes) : null;
    descriptor = {
      kind: 'file',
      name,
      size: file.size,
      sha256: digest
        ? [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
        : undefined,
    };
  }
  setStatus(`在磁碟上尋找 ${name} 的位置…`);
  const hints = readStored<Recent[]>(RECENTS_KEY, []).map((item) => item.root);
  const found = await api<{ matches: string[]; complete: boolean }>('/api/workspace/locate', {
    ...descriptor,
    hints,
  });
  if (found.matches.length === 1) return openPath(found.matches[0]);
  if (found.matches.length > 1) {
    setStatus('找到多個位置');
    showLocateDialog(
      `磁碟上有 ${found.matches.length} 個內容相同的「${name}」`,
      '瀏覽器不會告訴網頁拖進來的東西在哪裡，請選要開啟的那一個（開啟的是原始位置，不是副本）。',
      found.matches,
    );
    return;
  }
  setStatus('找不到位置');
  showLocateDialog(
    `找不到「${name}」在磁碟上的位置`,
    `瀏覽器不會告訴網頁拖進來的東西在哪裡${found.complete ? '' : '，而且這次沒有搜尋完整台電腦'}。請貼上完整路徑，或用系統視窗選取。`,
    [],
  );
}

function installWorkspace() {
  const enter = (prefix: string) => {
    const input = $(`${prefix}-path`) as HTMLInputElement;
    const open = () => void openPath(input.value).catch(showError);
    $(`${prefix}-open`).addEventListener('click', open);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        open();
      }
    });
    $(`${prefix}-folder`).addEventListener(
      'click',
      () => void pickNative('directory').catch(showError),
    );
    $(`${prefix}-file`).addEventListener('click', () => void pickNative('file').catch(showError));
    input.value = workspace.root || '';
    if (workspace.root) input.title = `工作區：${workspace.root}`;
    if (!workspace.canSwitch)
      for (const id of [`${prefix}-path`, `${prefix}-open`, `${prefix}-folder`, `${prefix}-file`]) {
        ($(id) as HTMLInputElement | HTMLButtonElement).disabled = true;
        $(id).title = '遠端連線的工作階段不能切換工作區';
      }
  };
  enter('workspace');
  enter('empty');
  const up = $('workspace-up') as HTMLButtonElement;
  up.disabled = !workspace.root || !workspace.canSwitch;
  up.addEventListener('click', () => {
    if (state.preview || !mayLeave()) return;
    void api<Workspace>('/api/workspace/up', {})
      .then((opened) => {
        if (opened.root) remember(opened.root, opened.prefab);
        state.dirty = false;
        location.assign(pageUrl(opened.root, opened.prefab));
      })
      .catch(showError);
  });

  const dialog = $('locate-dialog') as HTMLDialogElement;
  $('locate-cancel').addEventListener('click', () => dialog.close());
  const openTyped = () => {
    const value = ($('locate-path') as HTMLInputElement).value;
    dialog.close();
    void openPath(value).catch(showError);
  };
  $('locate-open').addEventListener('click', openTyped);
  $('locate-path').addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter') {
      event.preventDefault();
      openTyped();
    }
  });

  const recents = $('recents');
  recents.textContent = '';
  for (const item of readStored<Recent[]>(RECENTS_KEY, []).slice(0, 8)) {
    if (!item || typeof item.root !== 'string') continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.prefab ? `${item.root}  ›  ${item.prefab}` : item.root;
    button.disabled = !workspace.canSwitch;
    button.addEventListener('click', () => navigate(item.root, item.prefab));
    recents.appendChild(button);
  }

  // Drops: the whole window is the target.
  let depth = 0;
  const carriesFiles = (event: DragEvent) =>
    [...(event.dataTransfer?.types || [])].some((type) =>
      ['Files', 'text/uri-list', 'text/plain'].includes(type),
    );
  window.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth += 1;
    document.body.classList.add('dropping');
  });
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    // a link, not a copy: the editor works on the original
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'link';
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) document.body.classList.remove('dropping');
  });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth = 0;
    document.body.classList.remove('dropping');
    if (!event.dataTransfer) return;
    clearError();
    void openDropped(event.dataTransfer).catch(showError);
  });
}

async function boot() {
  try {
    workspace = await api<Workspace>('/api/workspace');
    const params = new URLSearchParams(location.search);
    const wantedRoot = params.get('root');
    let wanted = params.get('prefab') || params.get('asset');
    if (wantedRoot && !samePath(wantedRoot, workspace.root)) {
      // The address names its workspace, so a bookmark or a reload after another window moved on still
      // opens the same real directory.
      workspace = await api<Workspace>('/api/workspace/open', { root: wantedRoot, prefab: wanted });
    }
    if (!wanted && !wantedRoot) wanted = workspace.prefab;
    requestedAsset = wanted || '';
    state.assetPath = requestedAsset;
    document.body.classList.toggle('no-workspace', !workspace.root);
    installPanels();
    installWorkspace();
    applyAgentView();
    installResponsiveLayout();
    if (
      workspace.root &&
      pageUrl(workspace.root, wanted, true) !== `${location.pathname}${location.search}`
    )
      history.replaceState(null, '', pageUrl(workspace.root, wanted, true));
    if (!workspace.root) {
      installAssets();
      setStatus('尚未開啟工作區');
      return;
    }
    if (!requestedAsset) {
      remember(workspace.root, null);
      $('empty-lead').textContent =
        `工作區：${workspace.root}。從左側「Assets」選一個 Prefab / Scene，或把另一個目錄、.lh、.ls 拖進來。`;
      installAssets();
      void showAllStatics();
      setStatus('選一個 Prefab');
      return;
    }
    // Read the static asset first so .ls Scenes boot at their authored design
    // size instead of being clipped into the Prefab editor's old 800×600 box.
    await loadFromServer(true);
    remember(workspace.root, state.assetPath);
    document.body.classList.remove('no-asset');
    installAssets();
    await (engine ??= startEngine());
  } catch (error) {
    showError(error);
  }
}

$('play').addEventListener(
  'click',
  () => void (state.preview ? stopPreview() : startPreview()).catch(showError),
);
let restoreAfterPageShow = false;
window.addEventListener('pagehide', () => {
  if (state.preview) {
    restoreAfterPageShow = true;
    void stopPreview(false);
  }
});
window.addEventListener('pageshow', () => {
  if (restoreAfterPageShow) {
    restoreAfterPageShow = false;
    void rebuild()
      .then(() => {
        updatePreviewUI();
        updateDirtyFromSource();
      })
      .catch(showError);
  }
});
$('save').addEventListener('click', () => void saveToServer().catch(showError));
$('reload').addEventListener('click', () => {
  if (!state.data) return;
  void loadFromServer(true).catch(showError);
});
installStructure();
installMenu();
$('undo').addEventListener('click', () => void moveHistory(-1).catch(showError));
$('redo').addEventListener('click', () => void moveHistory(1).catch(showError));
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.preview) {
    event.preventDefault();
    void stopPreview().catch(showError);
    return;
  }
  if (state.preview) {
    if ((event.ctrlKey || event.metaKey) && ['s', 'z', 'y'].includes(event.key.toLowerCase()))
      event.preventDefault();
    return;
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase() === 's') {
    event.preventDefault();
    void saveToServer().catch(showError);
    return;
  }
  // a path or a search being typed keeps the browser's own undo
  const target = event.target as HTMLElement | null;
  if (target instanceof HTMLInputElement && !target.closest('#inspector')) return;
  if (event.key.toLowerCase() === 'z') {
    event.preventDefault();
    void moveHistory(event.shiftKey ? 1 : -1).catch(showError);
  }
  if (event.key.toLowerCase() === 'y') {
    event.preventDefault();
    void moveHistory(1).catch(showError);
  }
});
applyAgentView();
void boot();
