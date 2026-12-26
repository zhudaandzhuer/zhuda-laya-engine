# Zhuda Web Static Asset Editor

`zhuda-prefab-editor` is the engine-provided local editor for a consumer's
2D `.lh` Prefab or `.ls` Scene. It uses the same public `ZhudaPrefab` hydrator
as an isolated preview and the runtime, so an artist can adjust the source that
the game will actually instantiate.

## Start it

The editor is a workbench for any directory of the machine it runs on. Start it
with nothing, with a directory, or with one `.lh` / `.ls`:

```sh
npx zhuda-prefab-editor                              # empty: open something from the page
npx zhuda-prefab-editor /absolute/path/to/game       # that directory is the workspace
npx zhuda-prefab-editor /absolute/path/to/rocket.lh  # its project is found and it is opened
```

The earlier form still works and means the same as before:

```sh
npx zhuda-prefab-editor \
  --project /absolute/path/to/game \
  --prefab assets/prefabs/rocket.lh \
  --host 127.0.0.1 \
  --port 8891
```

Open `http://127.0.0.1:8891/`. The page loads the pinned LayaAir 3.4.2
libraries from the engine, boots a real WebGL canvas at the asset's authored
`designCanvas` size, and displays the selected `.lh` or `.ls` hierarchy.

## Workspaces: any directory, opened where it is

A workspace is a real directory. Nothing is imported, uploaded or copied: the
tree lists the directory itself, the preview reads its files, and Save writes
the file that was opened. There are four ways to open one, from the bar at the
top or from the card an empty workbench shows:

- **Type or paste a full path** of a directory, a `.lh` or a `.ls`, and press
  Enter. Quotes and a `file://` address are accepted.
- **Drop a directory** on the window: it becomes the workspace.
- **Drop a `.lh` or `.ls`** on the window: its project is found and it opens.
- **`資料夾…` / `檔案…`** open the operating system's own folder or file window
  (Windows, macOS, and Linux with `zenity` or `kdialog`).

The workspace of a single file is the nearest directory above it that looks
like a project: the parent of an `assets/` folder on the way down, or a
directory holding `zhuda.config.json`, `zhuda.editor.*`, `package.json` or
`.git`. A file in no project uses its own folder. A home directory or a drive
is never taken for a project. `↑` in the bar makes the parent directory the
workspace (the open file stays open). A folder of the tree becomes the
workspace from its right-click menu (`設為工作區目錄`); a click only opens or
folds it, and a double click does nothing more than two clicks, so the
workspace is never changed by accident.

A browser never tells a page where a dropped file or folder came from. So the
page describes what it was given — a file by name, size and SHA-256; a
directory by name and its first-level content — and the editor's own server
finds the real location on disk. The dropped bytes are not sent and not
stored. The search goes outwards for a few seconds — around the current
workspace and the recent ones, then the usual project places of the machine,
then the drives — and ends at the first of those levels that has a match, so a
build output or a backup elsewhere on the disk does not turn every drop into a
question. One match opens at once. Byte-identical files within that level are
all matches, and then the page lists their full paths and asks which to open.
When nothing is found it says so and takes a typed path or the system window
instead. Because identical copies cannot be told apart by content, a file
dragged from a far copy opens the one nearest the workspace; the Inspector
always shows the real path that is open, and a typed path or the system window
is exact.

The address of the page names what it shows
(`/?root=<directory>&prefab=<workspace-relative path>`), so a reload or a
bookmark opens the same real file. One editor process serves one workspace at
a time: a page left open on an earlier workspace is refused when it tries to
load or save (`409`, "The workspace is now …"), never redirected to a file of
the same relative name elsewhere. A session started with `--allow-remote` keeps
the workspace it was started on and cannot open another.

## The page: one screen

The page is exactly the viewport (`100vw` x `100vh`); `html` and `body` never
scroll. The canvas is the page. Everything else floats over it:

- the **bar** at the top (workspace path, open / pick / up, Play, Agent View,
  Undo, Redo, Reload, Save, status); on a narrow page it wraps onto a second
  row;
- the **left panel** with two sections, **Hierarchy** and **Assets**; each
  section folds on its heading and gives its room to the other;
- the **right panel**, the **Inspector**: the real location of the open file
  (with a copy button), what could not be drawn, and the fields of the
  selected node;
- the **zoom** control at the bottom.

`⟨` and `⟩` fold a panel to a tab on its edge; the tab unfolds it. The choice
is remembered. The canvas is fitted into whatever the open panels leave free
and refitted when a panel folds, the window changes or the bar wraps. Only the
inside of a panel scrolls. On a page narrower than 720 px there is room for the
canvas and one panel, so opening one folds the other.

Zoom with the buttons or Ctrl/Cmd + wheel; the wheel alone moves the view, as
does dragging the empty background or the middle mouse button. `符合畫面`
brings the whole asset back. Fit never enlarges past 100%.

**Assets** is the workspace tree, read one folder at a time, so a directory
with thousands of files opens at once. `全部 Prefab` (or typing in the search
field) lists every `.lh` and `.ls` of the workspace grouped by folder;
`node_modules` and dot folders are skipped. Selecting a Prefab or a Scene opens
it (the page starts again on the new file, since one Laya runtime lives in a
page; unsaved changes are asked about first). An image shows its picture and
size in the Inspector. A `.meta` sidecar, a `.bak` backup and dot files are
not listed. The `＋` on a picture or a Prefab puts it into the open file; see
[Structure](#structure-add-nest-copy-reorder-delete).

A right click on a row (or the keyboard's menu key on a focused row) opens its
menu: a folder offers open / fold, `設為工作區目錄` and `複製路徑`; a Prefab
or a Scene offers `開啟`, nesting it and its path; a picture offers the two
ways of using it and its path. What cannot be done now is shown switched off
with the reason. The menu stays inside the screen wherever it was asked for,
and Escape, a press elsewhere, the wheel or a resize closes it.

The left panel selects named nodes, the right panel edits common 2D
properties, and dragging a node changes its design/CSS-pixel position.
`Ctrl/Cmd-S` saves; `Undo`, `Redo` and `Reload` are in the bar. Use
`Agent View` (or open `/?view=agent`) to hide the panels and fit the complete
Prefab into one screenshot for visual review. The selected-node outline
follows the node's local rectangle through every ancestor's translation,
scale, rotation and pivot, including mirrored parents. The editor fits the
container while the runtime owns Retina backing pixels; canvas artwork and DOM
overlays share the actual displayed canvas rectangle. The yellow cross marks
that node's anchor/pivot and the Inspector repeats `Size`, `Anchor`
(normalized 0–1) and `Pivot` (design pixels). Dragging converts the cursor
into the selected node's parent coordinates, so a nested object stays attached
to the grabbed point. Pointer cancellation, lost capture or focus loss restores
the position from before the gesture; other pointers do not take over an
active drag.

## Pictures and nested Prefabs

Projects keep pictures in different places, and a Prefab only stores a logical
id. The editor resolves each `skin` and `DrawTextureCmd.textureId` to the
nearest existing file, looking from the Prefab's own folder outwards and then
in `<workspace>/assets`. So `images/bg.png` beside a package's `prefabs/`
folder, `art/bg.webp` under an `assets/` root and a workspace-relative id all
work, from a project directory or from a directory several levels above it. An
id that resolves to nothing is listed in the Inspector and left out of the
preview; the rest is still drawn.

A node that is a reference to another Prefab (`_$prefab: "<uuid>"`, no
`_$type`) is drawn with that Prefab's content at the reference's place. The
uuid is looked up in the `<name>.lh.meta` files of the workspace. In the
hierarchy such a node carries a `↗ <file>` button that opens the referenced
file; its content is edited there, and here the node is moved and placed as one
piece. A reference whose Prefab is not in the workspace is listed in the
Inspector.

A file that holds something the editor cannot write back safely (a node type
outside the supported set, for example) still opens, as a **read-only
preview**: the Inspector says why, Save is not offered, and the server refuses
a save of it.

## Structure: add, nest, copy, reorder, delete

The bar at the top of **Hierarchy** changes the tree of the open file. Like
every other edit it changes the copy in memory; the file is written by Save,
and each step is one Undo.

- **`＋ 子節點`** adds a node of the type chosen beside it (`Sprite`, `Image`,
  `Text` or `Box`) as the last child of the selected node and selects it. With
  a nested Prefab selected, which has no children of its own here, the new node
  goes right after it.
- **`複製`** (`Ctrl/Cmd-D`) copies the selected node with everything under it,
  right after the original.
- **`↑` / `↓`** move the selected node one place among its siblings. Earlier
  in the list is drawn earlier, so a later sibling covers it.
- **`刪除`** (`Delete`) removes the selected node with everything under it and
  selects the next sibling. Undo brings it back.

The root is the file itself: it takes children and cannot be copied, moved or
removed. A new or copied node gets an `_$id` that nothing else in the file
uses and a name that no sibling uses, because the save contract requires both;
renaming is done in the Inspector. `Delete` and `Ctrl/Cmd-D` typed into a
field belong to that field. During Play, and on a read-only file, the bar is
off.

**Assets** puts things of the workspace into the open file by reference, never
by copy:

- `＋` on a picture adds an `Image` node with that picture, at the picture's
  own size. The node's `skin` is the logical id that leads back to that file
  from this Prefab: the shortest path from the Prefab's own folders or from
  `assets/` that resolves to that very file (if a nearer file would answer to
  the same short id, the id is made longer). Selecting a picture also offers
  the same in the Inspector, next to `設為選取節點的圖`, which gives the picture
  to the selected `Image`.
- `＋` on a `.lh` nests that Prefab: the node that is written holds the uuid of
  the Prefab's `.meta` file, a name and a position, and its content stays in
  its own file. A Prefab without a `.meta` uuid cannot be referred to and is
  refused with that reason; so is the open file itself and a Prefab that
  already contains the open file.

An `Image` has a **Skin** field in the Inspector. It takes an id typed by hand
and shows the file it resolves to; an id that leads nowhere is kept as typed,
named in the Inspector and left out of the preview. Emptying the field removes
the picture.

No picture and no nested Prefab is ever written, moved or copied by any of
this: after a save the only files that differ are the edited Prefab and its
`.bak`.

## Interactive Play preview

**Agent View** controls the layout. **Play / Stop** controls interaction in both
Agent and Editor View. Play creates a disposable instance from your current edit
snapshot, hides the selection/pivot overlays and disables Inspector edits,
editing drag, Save, Reload and Undo/Redo. Clicks and drags then reach the consumer
controller. Stop (or Escape) disposes the controller and restores your existing
unsaved edits and history. Runtime changes made during Play are never serialized
back into the authored Prefab.

To enable Play, put a consumer-owned `zhuda.editor.ts`, `zhuda.editor.mjs` or
`zhuda.editor.js` at the selected project root. Alternatively pass an explicit
project-relative module:

```sh
npx zhuda-prefab-editor --project /absolute/game \
  --prefab assets/prefabs/panel.lh \
  --preview-controller src/editor-preview.ts
```

Export `mount(context)` from that module:

```ts
import type { ZhudaPrefabEditorPreviewContext } from 'zhuda-laya-engine';

export function mount(ctx: ZhudaPrefabEditorPreviewContext) {
  const button = ctx.find('Button');
  const label = ctx.find<Laya.Text>('Label');
  ctx.root.mouseEnabled = true;
  button.mouseEnabled = true;
  ctx.listen(button, 'click', () => { label.text = 'Clicked'; });
}
```

The context exposes the live `root`, `stage`, `canvas`, existing managed
`runtime`, source `assetPath`, `signal`, named `find`, logical `assetUrl`, scoped
`listen` and `onDispose`. A mount may return a `{ dispose() }` controller or a
Promise of one. Register every resource with `onDispose` immediately, before
awaiting work; honor `signal`. Stop, mount failure, the 15-second mount deadline,
page hide and late asynchronous completion all retire owned resources. Page
restoration returns to Edit. Restart the editor after changing controller code.

The controller and editor import the same public SDK module and use one engine
session; a controller must not call `ZhudaEngine.boot` or import engine internals.
Use the existing `IframeSoundAdapter` for audio, with one mixer/playback authority
and explicit disposal. The module is trusted consumer project code; its resources
and external side effects belong to that consumer. Keep startup side effects
inside `mount`, and do not save source files from a preview controller.

Play stays disabled when no controller is configured. The engine supplies the
interaction host; the consumer supplies the behavior for each supported asset.
It does not automatically launch the game's Main, wallet/RGS or other scenes.
The sound-panel adapter of a game, for example, belongs in that game project,
with its sound assets and rules outside this engine repository.

## Save and safety behavior

A save goes to the file that was opened, at its real location: the bytes are
validated, written to a temporary sibling, synced, and atomically renamed over
it. The previous valid bytes are kept at `<prefab>.bak` beside it. Nothing
else on the disk changes, and no copy of the asset exists anywhere else. A
failed save leaves the source untouched.

The server serves and lists only the current workspace. It rejects traversal,
symlink escapes, dot files and backups, malformed JSON, unsupported static
node types, duplicate node ids, duplicate or empty child names, non-finite
values and stale `baseRevision` writes. Opening another workspace, locating a drop and the system window are
requests of the page and need its capability token, like every other request.

The source file keeps logical `skin` and `textureId` values. The editor maps
those IDs to local preview URLs only in an in-memory clone, so browser URLs are
never written into the consumer Prefab. The preview uses design coordinates;
the canvas backing resolution may scale with DPR without changing the saved
layout values.

The editor uses the minimal `core + 2d + ui` runtime profile and loads only
`laya.core.js`, `laya.webgl_2D.js` and `laya.ui.js`. It must run in its own page
or an iframe. If a page already initialized another Laya runtime, boot fails
with `ZHUDA_FOREIGN_LAYA_REALM` and points to `ZhudaRuntimeHost`; a second
renderer is never silently attached to the existing stage.

## Supported scope

The editor currently edits generic 2D `Sprite`, `Text`, `Label`, `Image`,
`Box` and `Scene` hierarchies in both `.lh` and `.ls` files: properties,
position, and the structure of the tree. A new node can be a `Sprite`, an
`Image`, a `Text`, a `Box` or a nested Prefab reference. For a real 3D asset
workspace use [`zhuda-model-editor`](model-editor.md): it accepts self-contained
`.glb`/`.gltf`, uses the public model library and shows the live Sprite3D
hierarchy, importer inventory, materials, animation and Raw/Gameplay/Cinematic
presentation modes. It intentionally does not write arbitrary 3D transforms
back to a DCC scene; model authoring remains in the consumer/DCC pipeline.

The 2D editor does not claim to edit Spine timelines or particle graphs. Those
assets continue to use their isolated preview and evidence workflow.

After saving, run the consumer's normal `zhuda-prefab-check` and Scene evidence
checks. The editor is a development tool and does not replace those gates.


## Browser coordinate regression

From the engine checkout, run:

```sh
EDITOR_EVIDENCE_DIR=/tmp/zhuda-prefab-editor npm run verify:prefab-editor
```

The test launches disposable Chrome profiles and a temporary project containing
neutral image Prefabs and Scenes. It compares actual screenshot pixel bounds,
all four selection corners and the pivot against independently composed source
transforms. It checks DPR 1 / 1.5 / 2, resize, Editor / Agent View, actual desktop
page zoom at 80% / 125% / 150%, translated/rotated/scaled/reflected parents,
cursor tracking throughout dragging, undo/redo, backup/save/reload and cancelled
or competing pointers. The same command runs in CI and uploads its JSON report
and screenshots. Loading successfully or having no runtime exceptions does not
satisfy these position assertions. Physical devices and other browser engines
still require separate acceptance.


Run `npm run verify:prefab-editor-play` for the independent Play regression. It
checks real native clicks and drags at DPR 1 / 1.5 / 2, Agent View/resize, edit
isolation, history restoration, 30 start/stop cycles, page hide/restore, failing
and timed-out mounts, and non-cooperative late completion. Unit tests also check
scoped listener cleanup and the strict public consumer controller types.


Run `npm run verify:prefab-editor-responsive` for the full editor layout gate.
It checks that `html` and `body` cannot scroll in either direction and stay at
zero when told to, that toolbar actions are visible and reachable, that every
floating panel stays inside the viewport, that both panels fold to their edge
tab and unfold (one at a time on a narrow page), that the canvas sits between
open panels, that Assets is reached inside the left panel, and that actual
image pixels at all four canvas corners remain visible. Coverage includes
widths 320–1440, a 240px-high window, DPR 1 / 1.5 / 2, actual Chrome zoom
125% / 150% / 200%, host/container width changes without an outer window
resize, dynamic toolbar height and native Play clicks after fitting.

Run `npm run verify:prefab-editor-workbench` for the workspace gate. On a
temporary disk with two projects of different shapes it starts the editor
empty and then opens by typed path, by a dropped directory, by a dropped
`.lh`, through the (stubbed) system window and one level up; it checks nested
Prefabs and pictures of two id conventions by screenshot pixels, the chooser
for two identical files, the not-found path, the refusal of a wrong file, the
unsaved-changes question, panel and section folding with its memory, zoom, and
one screen at seven sizes. After a save it compares a hash of every file of
that disk with the state before: the edited file changed, its `.bak` is new,
and nothing else is. `tests/prefab-editor-workspace.test.mjs` holds the same
rules without a browser, with the failing cases (a path that climbs out, a
stale workspace, a file that cannot be saved, a request without the token).

## Network access

The editors bind to `127.0.0.1` and refuse any other `--host` unless
`--allow-remote` is passed. In that mode the start URL printed in the terminal
carries a one-time key; the first visit exchanges it for a session cookie and
every request without that session is refused. Anyone holding the URL can edit
project files, so use it only on a network you trust. Such a session stays on
the workspace it was started with: it cannot open another directory, locate a
drop or open the system window.
