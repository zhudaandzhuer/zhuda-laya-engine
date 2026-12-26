# Verification record: prefab-workbench

Task document: `docs/plans/records/prefab-workbench/task.md`  
Commit: the commit on `main` that adds this record, based on `a4afc1a`  
Date: 2026-12-23; checked again on 2026-12-27 before the push (see "Before the push")

## Environment

- OS / browser / device: Windows 11 Pro 10.0.26300, desktop; Chrome 159.0.8154.112, headless,
  started by the repository's `chrome-host.mjs`. No phone, no other browser engine.
- Node and package manager: Node 23.9.0 (the repository asks for 24 or newer), npm 10.9.2.
- Engine and consumer commits: engine `a4afc1a` plus this change. Consumer data for the manual
  trial was read from a private checkout and not modified.
- DPR, viewport and network mode: DPR 1 / 1.5 / 2, viewports 320x480 to 1920x1080, loopback only.

## Checks

| Check                         | Exact command or procedure                                                                                                                 | Result                                                                                                                                     | Artifact                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| Build                         | `npm run build` (first step of `npm run verify`)                                                                                           | PASS                                                                                                                                       | verify log                    |
| Types                         | `npm run typecheck` (in `npm run verify`); `npx tsc --noEmit -p tsconfig.json`                                                             | PASS                                                                                                                                       | verify log                    |
| Doctor                        | `npm run doctor` (in `npm run verify`)                                                                                                     | PASS                                                                                                                                       | verify log                    |
| Workspace and structure rules | `node --test tests/prefab-editor-workspace.test.mjs`                                                                                       | PASS, 13 of 13                                                                                                                             | console                       |
| Existing editor tests         | `node --test tests/prefab-editor.test.mjs tests/editor-security.test.mjs tests/prefab-editor-preview.test.mjs tests/model-editor.test.mjs` | PASS, 15 pass, 2 skipped (file links need a privilege this machine lacks, as before the change)                                            | console                       |
| Regression                    | `npm test` (in `npm run verify`), 1,108 tests                                                                                              | See "Full test run" below                                                                                                                  | verify log                    |
| Workbench in a browser        | `EDITOR_WORKBENCH_EVIDENCE_DIR=<dir> npm run verify:prefab-editor-workbench`                                                               | PASS, 39 checks (8 of them structure editing, 2 the right-click menu, 1 opening another file in the same page)                             | `report.json`, 11 screenshots |
| One screen and panels         | `EDITOR_RESPONSIVE_EVIDENCE_DIR=<dir> npm run verify:prefab-editor-responsive`                                                             | PASS, 56 checks                                                                                                                            | `report.json`, screenshots    |
| Coordinates, drag, save       | `EDITOR_EVIDENCE_DIR=<dir> npm run verify:prefab-editor`                                                                                   | PASS, 174 checks                                                                                                                           | `report.json`                 |
| Play lifecycle                | `EDITOR_PLAY_EVIDENCE_DIR=<dir> npm run verify:prefab-editor-play`                                                                         | PASS                                                                                                                                       | `report.json`                 |
| Lint                          | `npm run lint`                                                                                                                             | PASS                                                                                                                                       | console                       |
| Format                        | `npm run format:check`                                                                                                                     | PASS                                                                                                                                       | console                       |
| Whitespace                    | `git diff --check`                                                                                                                         | PASS                                                                                                                                       | console                       |
| Reference games               | `npm run verify:games`                                                                                                                     | PASS, 9 of 9 games, with a shim (see limits): the script starts `npm` without a shell, which Windows cannot do                             | console                       |
| Prefab library                | `npm run verify:library`                                                                                                                   | UNAVAILABLE on this machine: `npm install` of the library stops at `symlink` `EPERM` (creating links needs a privilege this account lacks) | console                       |
| Real WebGL/device             | Desktop Chrome only, as above                                                                                                              | PASS on desktop; phone UNAVAILABLE                                                                                                         | —                             |
| Fly-through (3D, optional)    | not applicable                                                                                                                             | —                                                                                                                                          | —                             |
| Blind critic (3D, optional)   | not applicable                                                                                                                             | —                                                                                                                                          | —                             |

### Before the push (2026-12-27)

The working tree had not changed since 2026-12-23. Run again on it, same machine and browser:
`node --test` on the editor's test files with `tests/showcase.test.mjs` and
`tests/docs-index.test.mjs` (33 tests, 31 passed, 2 skipped as before), `npm run typecheck`,
`npm run lint`, `npm run format:check`, `git diff --check`, and the four browser checks
(workbench 39, responsive 56, coordinates 174, Play): all PASS. The full `npm run verify` and
`npm run verify:games` were not run again; their results below are those of 2026-12-23.
`npm run verify:library` is still UNAVAILABLE on this machine. The workflow runs on the push.

### Full test run

`npm run verify` ran build, types, declarations and Doctor clean, then `npm test`. It was run four
times while the change was made; the last run, on the final state with structure editing, gave
1,108 tests, 1,101 passed, 5 skipped, 2 failed. Neither failing test is in a file this change
touches:

- `tests/cli-entry.test.mjs` "all npm bins respond through symbolic links…": fails the same way on
  the untouched `a4afc1a` on this machine. Node 23.9 prints an `ExperimentalWarning` to stderr that
  the test does not expect; the repository asks for Node 24.
- `tests/browser-process.test.mjs` "close asks the browser to quit…": failed in all four full runs
  (`taskkill` could not end a browser that had already gone) and passes when the file is run
  alone, with this change and on the untouched `a4afc1a`. The full suite was not run on the
  untouched commit, so whether it fails there too in a full run is not known.

Two failures of the earlier runs came from this change and are fixed: `tests/showcase.test.mjs`
(one more `verify:*` script exists, so "97 browser checks" became 98 in `README.md` and
`docs/zh-CN/README.md`) and `tests/docs-index.test.mjs` (`CHANGELOG.md` linked this file before it
was written). Two more appeared once, in the second run only, and pass alone and in the last run:
`tests/cli-entry.test.mjs` "build without a project configuration…" (exit code `0xC0000409`) and
`tests/consumer-publication.test.mjs` ("bad port").

## Lifecycle and failure cases

Covered by `tests/prefab-editor-workspace.test.mjs` and the workbench browser check:

- A path that is relative, missing, or not a directory / `.lh` / `.ls`: refused with a message.
- A tree request that climbs out (`../..`), names a private folder or uses backslashes: refused.
- A picture id that climbs out of the workspace: resolves to nothing.
- A drop with a name containing a separator, without a size, or of an unknown kind: refused.
- A dropped file that exists nowhere: the page says so and takes a typed path; a file that is not
  a Prefab or a Scene is refused by name.
- Two byte-identical files in the searched level: both returned, the artist chooses; a file of the
  same name with other content is not a match.
- A search root deeper than the walk goes does not stop the roots after it (this was a defect
  found in the manual trial on real data and fixed); a search out of time returns nothing and says
  it is incomplete.
- A page left on an earlier workspace: load and save answer `409`, and the file is untouched.
- A file outside the write contract (`_$type: "GButton"`): opens with `editable: false`; a save of
  it is refused and no `.bak` appears.
- A request without the capability token cannot change the workspace.
- Leaving a file with unsaved changes asks first; "no" stays on the file.
- After a save, a SHA-256 of every file on the test disk is compared with the state before: the
  edited file changed, its `.bak` is new and equals the previous content, nothing else changed,
  and no file of that name exists in the temporary folder.
- After locating drops (which only read), the same comparison shows no change at all.

Structure editing, in the same two places:

- The root: its copy, move and delete buttons are off and `Delete` on it removes nothing.
- A Prefab without a `.meta` uuid is refused by name and adds no node; the open file offers no `＋`
  for itself; a `.ls` and a path outside the workspace are refused by the resolve route.
- A picture outside the workspace, a private file (`.bak`, a dot folder) and a missing file get no
  id. A nearer file that would answer to the same short id makes the suggested id longer, and every
  suggested id is resolved back to the file it was asked for.
- A typed skin that leads nowhere is kept, named in the Inspector and not drawn; Undo removes it.
- `設為選取節點的圖` with a node that is not an `Image` selected is refused with a message.
- `Delete` and `Ctrl-D` typed into an Inspector field do not touch the tree.
- A save with two children of one name, with a repeated `_$id`, or with a reference as the root is
  refused, and the comparison of every file shows the disk as it was.
- Before the save, after all the structure edits of the check, the same comparison shows no change at all. After
  it, only the edited Prefab and its `.bak` differ: no picture and no nested Prefab was written.
- The resolve route answers `409` to a page of another workspace and refuses a request without the
  token.
- A read-only file shows no structure bar and no `＋`, and the two keys do nothing.

The right-click menu, in the workbench browser check:

- Two clicks and a `dblclick` event on a folder leave the page and the workspace as they were.
- The row cancels the browser's own menu; the menu lists what that kind of row offers, with the
  items that cannot be done now switched off (nesting into a read-only file, opening the open file).
- Asked for at the bottom-right corner of the page, the whole menu is inside the screen and the page
  still does not scroll.
- Arrow keys move through it; Escape and a press elsewhere close it; `Delete` pressed while it is
  open does not reach the tree.
- `設為工作區目錄` is what changes the workspace, to that very directory.

## Prefab evidence (visual work)

The change is to the editing tool, not to a Prefab a scene consumes. Its own fixtures:

| Prefab ID / child path / state                                                                                                                     | Source and dependency revisions | Isolated replay command / environment                                 | Reference / actual / diff                                                                                                                                                     | Result |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `Board.lh` with two resolved `Card.lh` references and one unresolved; `Card/Face` (package-relative picture), `Card/Badge` (assets-rooted picture) | generated by the check          | `npm run verify:prefab-editor-workbench`, Chrome 159, 1440x900, DPR 1 | screenshot pixels at both nested faces and a badge equal the fixture colours within 10 of 255                                                                                 | PASS   |
| `ResponsiveFixture` four corners                                                                                                                   | generated by the check          | `npm run verify:prefab-editor-responsive`                             | all four painted corners visible at every size                                                                                                                                | PASS   |
| `Board.lh` after structure edits: `Board/face` added from Assets, its skin typed and chosen                                                        | generated by the check          | `npm run verify:prefab-editor-workbench`, Chrome 159, 1440x900, DPR 1 | screenshot pixel inside the added `Image` equals the colour of the picture its skin names, for three skins in turn, within 10 of 255; the saved file is compared node by node | PASS   |

Manual trial, read-only, on a private consumer checkout (screenshots kept outside this
repository): a repository root as the workspace listed 4,258 `.lh` / `.ls` files; a game directory
dropped by name and first-level content was located at its real path in about a second, with three
byte-identical build copies elsewhere on the disk correctly left out; a Prefab with 25 nested
references, a 57-node scene Prefab and a FairyGUI-converted loading page were drawn with their
pictures; at every size `html` and `body` were exactly the viewport and did not scroll. No file of
that checkout was changed or added.

Structure editing was tried the same way on the FairyGUI-converted loading page of that checkout: a
picture of its own package added as an `Image` (the suggested id equals the form of the ids the
file already uses; for the four pictures the file references, the suggestion reproduces each
existing id), renamed and placed, a `Text` child added and set, the pair deleted with `Delete` and
brought back with one Undo. Nothing was saved: the file's SHA-256 was the same before and after,
no `.bak` appeared and the folder listing was unchanged.

## Limits and decision

- Drops are delivered to the page as the DOM events a real drag ends with. A drag performed by a
  person from the operating system's file manager was not exercised by a check.
- The system folder / file window is a stub in the checks. On Windows its PowerShell script was
  parsed without errors but the window itself was not operated by a check; macOS (`osascript`) and
  Linux (`zenity`, `kdialog`) were not run at all.
- Windows only. The workbench check and the workspace tests were not run on Linux or macOS; the CI
  workflow line that runs the workbench check there has never executed.
- `npm run verify:library` could not run here; `npm run verify:games` ran through a shim that
  starts `npm` through the shell, with the repository's script unchanged.
- Node 23.9 instead of 24.
- No phone, no touch input, no browser other than Chrome.
- Identical copies of a file cannot be told apart by content: a file dragged from a copy outside
  the searched level opens the one nearest the workspace. The Inspector shows the real path.
- One process serves one workspace at a time; a second page on another workspace is refused, not
  served.
- A remote (`--allow-remote`) session's refusal to change workspace is implemented but has no test:
  a test would have to bind a non-loopback address.
- Selecting another asset of the same workspace no longer starts the page again: the canvas, the
  Hierarchy and the Inspector take the new file, the Assets panel keeps its open folders and its
  scroll position, and Back / Forward step through the files (checked: same page, same rows, same
  scroll position part-way down; at the very end of the list the position still follows the height
  of the box). Changing the workspace still starts a new page. Textures of files opened earlier stay
  in the runtime until the page is left; memory over a long session was not measured.
- Structure editing has no drag to another parent, no multiple selection and no paste between
  files. A new node's `_$id` is made from its name and is unique in the file; a project that keeps
  its own id scheme (a generator's, for example) has to rename ids by hand or regenerate.
- A file that a generator writes (a converted page, for example) is overwritten when the generator
  runs again, and a project may hold a hash of it; the editor does not know either. That belongs to
  the consumer's own gates, which still have to be run after a save.
- Keyboard shortcuts were driven as DOM key events, not as keys pressed by a person.
- The right-click menu was opened by a DOM `contextmenu` event, not by a mouse. A touch screen
  opens it only where the browser turns a long press into that event; elsewhere the path field,
  the folder window and `↑` remain the ways to change the workspace.

Decision: **In progress**. The checks above pass on this machine; the missing device, other
operating systems and the library gate keep it from Accepted.
