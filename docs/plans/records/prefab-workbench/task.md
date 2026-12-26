# Agent task: prefab-workbench

Status: In progress  
Owner: engine maintainers  
Last reviewed: 2026-12-23

## Source requirement

Owner request of 2026-12-23 (translated from Traditional Chinese, the original
is kept in the session that produced this branch):

> Make a whole-project Prefab overview tool in the engine repository: a
> complete update of the existing preview tool. A directory can be typed in or
> dragged in, or a Prefab dropped in to preview it. Use only `100vh` /
> `100vw`; `html` and `body` must not scroll; the whole editor and preview fit
> in one screen. Hierarchy and assets are a floating panel on the left that
> can be shrunk, hidden or expanded; the Inspector is a floating panel on the
> right, the same. It is a preview and editing tool that is not limited to any
> directory: any directory dragged in becomes the workspace, and a dropped
> Prefab finds its own directory as the workspace. Mind the paths: a drop must
> not become a copy; it must point at the real location and edit there.

Follow-up of the same day, after the owner tried editing a real page in the
workbench and was asked whether it should also add and delete nodes: "Yes, add
it."

Second follow-up of the same day, after the owner changed the workspace by
accident with a double click on a folder: "A double click must not take me into
a new directory; a right click can have a menu, to avoid mis-touches."

## Goal

`zhuda-prefab-editor` opens any directory of the machine, or any `.lh` / `.ls`
with its project found automatically, by typed path, by drop or by the system
window, shows it on a page that is exactly one screen with folding floating
panels, and saves into the real file with no copy made anywhere. The tree of
the open file can be changed there too: nodes are added, nested by reference,
copied, reordered and deleted.

## Invariants

- The file that is saved is the file that was opened, at its real location.
  The only other file a save creates is `<file>.bak` beside it.
- Locating a drop reads; it never writes, copies or keeps the dropped bytes.
- `html` and `body` never scroll, at any size and in any state.
- The existing command line (`--project` with `--prefab`), the existing
  `?prefab=` / `?asset=` / `?view=agent` addresses, the save contract
  (`baseRevision`, atomic rename, `.bak`), the capability token and the
  loopback default keep working unchanged.
- The source keeps logical picture ids; preview addresses never reach the
  saved file.
- A remote (`--allow-remote`) session cannot leave the workspace it was
  started on.
- A structure edit changes the copy in memory only and is one Undo step. What
  a save writes still passes the existing hierarchy validation (unique `_$id`,
  unique non-empty child names, supported types); the root is never removed.
- The workspace changes only by an action that names it: the path field, the
  folder / file window, a drop, `↑`, a recent entry, or `設為工作區目錄` in a
  folder's right-click menu. A click or a double click on a row never does.
- Adding a picture or nesting a Prefab writes a reference (a logical id, a
  uuid) into the open file and never writes, moves or copies the picture or
  the nested Prefab.
- The 2D editor profile stays `core + 2d + ui`; no FairyGUI and no consumer
  asset enters the engine repository.

## Dependencies

- Existing API, fixture, package or external consumer: `ZhudaPrefab.instantiate`
  (unchanged), `editor-http.mjs` access checks, `chrome-host.mjs` for the
  browser checks. No new package.

## Scope

### Engine

- Files/packages allowed to change:
  - `packages/compiler/editor-workspace.mjs` (new): workspace detection, lazy
    tree, static asset list, picture id and nested Prefab resolution, locating
    a drop, the system folder / file window.
  - `packages/compiler/prefab-editor-page.mjs` (new): the page.
  - `packages/compiler/prefab-editor-server.mjs`, `prefab-editor.mjs`,
    `editor-http.mjs`, `prefab-editor-client.ts`.
  - `tests/prefab-editor-workspace.test.mjs` (new),
    `scripts/verify-prefab-editor-workbench.mjs` (new),
    `scripts/verify-prefab-editor-responsive.mjs`, `package.json` (one script),
    `docs/prefab-editor.md`, `CHANGELOG.md`.

### Consumer or adapter

- External repository or integration point: none. Consumer projects are opened
  read-only for the manual trial and are not modified.

## Non-goals

- Editing the content of a nested Prefab in the file that references it (it is
  edited in its own file, one click away).
- New node types in the editor's write contract. A file outside it opens
  read-only, with no structure tools.
- Moving a node to another parent by dragging in the tree, multiple selection,
  copy and paste between files.
- Creating a `.meta` uuid for a Prefab that has none, or creating new Prefab
  files.
- Several workspaces served at once by one process.
- A browser-only build without the local server: a page cannot learn real
  paths, which is the requirement.
- The 3D model editor.

## Acceptance checks

1. `node --test tests/prefab-editor-workspace.test.mjs` — 13 tests pass:
   detection, tree privacy, the static list, id resolution, uuid lookup,
   locating by content with identical and same-name-different files, command
   line, the page contract, the whole open / save / switch / stale / pick /
   token flow against a hash of every file on the test disk, read-only files,
   the id suggested for a picture (including a nearer file of the same short
   id), and the resolve route with a save of an edited structure and the
   refusals of duplicate names, duplicate ids and a reference as the root.
2. `npm run verify:prefab-editor-workbench` — PASS in a real Chrome: every way
   of opening, nested Prefabs and two picture conventions by screenshot pixels,
   the chooser, not-found, refusal, unsaved question, folding and its memory,
   zoom, one screen at seven sizes, and "only the edited file and its `.bak`
   changed" after a save. Structure: add a node, add a picture as an `Image`
   (pixels), type and choose a skin, nest a Prefab, refuse one without a uuid,
   copy by button and key, reorder, delete with undo and redo, keys typed into
   a field, the saved file node by node, and no structure tools on a read-only
   file.
3. `npm run verify:prefab-editor-responsive` — PASS: no `html` / `body` scroll,
   panels inside the viewport, fold and unfold, canvas between open panels,
   painted corners, at 8 sizes, 3 DPRs, 3 Chrome zooms and an embedded width.
4. `npm run verify:prefab-editor` and `npm run verify:prefab-editor-play` —
   PASS unchanged (coordinates, drag, save, Play lifecycle).
5. `npm run verify`, `npm run verify:games`, `npm run verify:library`,
   `npm run lint`, `npm run format:check`, `git diff --check` — PASS.
6. Manual: open real consumer data without saving — a project directory, a
   repository root with thousands of Prefabs, a Prefab with nested references,
   a FairyGUI-converted page — and look at the result.

## Evidence to attach

- Test/build output: in `verification.md`.
- Browser/WebGL or device report: `report.json` and screenshots of checks 2
  and 3 (paths in `verification.md`).
- Resource/lifecycle report: not applicable (no runtime change).
- Screenshots/video/logs (external consumer only): manual trial screenshots,
  kept outside the repository.

## Unverified limits

- Listed in `verification.md`.

## Rollback

Last known good commit: `a4afc1a` (`main`). The change is confined to the
editor tool; reverting the branch restores the previous editor. Nothing in the
runtime, the SDK bundle or a consumer contract depends on it.
