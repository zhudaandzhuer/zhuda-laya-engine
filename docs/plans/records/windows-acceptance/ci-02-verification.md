# Verification record: windows-acceptance CI-02

Task document: `docs/plans/records/windows-acceptance/ci-02-task.md`\
Date: 2026-12-27\
Host: Windows 11, Node 23.9 (the repository asks for Node 24), Git Bash

## What failed

Run 51982616162 on `ee01628`: `verify`, `library`, `browser` and `games`
green; `windows` failed in the unit tests, one test of 1,108:

```
tests\consumer-build.test.mjs:87
Error: spawnSync unzip ENOENT
```

Runner image `windows-2025-vs2026`, 20261213.340.1. The log of the last
green Windows run (2026-12-06) could no longer be read, so that its image
had an `unzip` is inferred from the test passing there, not seen.

`macos` of the same run was cancelled by the host after about 15 minutes
in the queue, with no step started.

## What was done

`scripts/lib/zip-check.mjs`, `testZip(pathOrBytes)`: finds the end record
(a comment after it is allowed), walks the central directory, checks each
local header against its directory entry, inflates the entry
(`zlib.inflateRawSync`, or takes a stored one as it is) and compares the
size and the CRC-32. ZIP64, more than one disk, encryption, a data
descriptor or another compression method stops it with an error.

The two callers of the command use it: `tests/consumer-build.test.mjs`
(which now also asserts that `index.html` is in the archive) and
`scripts/verify-minigame.mjs`.

## Acceptance checks

| Check                             | Command or evidence                                                                                              | Result                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The failure, reproduced        | PATH holding only Node and `System32` (`spawnSync('unzip')` gives `ENOENT`), `node --test` on the untouched test | 1 test, 0 passed, 1 failed                                                                                                                                      |
| 1. The same PATH after the change | `node --test tests/consumer-build.test.mjs tests/zip-check.test.mjs`                                             | 4 tests, 4 passed                                                                                                                                               |
| 2. Agrees with other readers      | an archive from `archiveConsumer` over `games/showcase` (10 entries, 3,925,531 bytes unpacked)                   | `testZip`: 10 entries, 3,925,531 bytes; `unzip -t`: no errors; Python `testzip()`: `None`                                                                       |
| 2. Reads another writer's archive | an archive from Python `zipfile`: a Deflate entry, a stored entry, a CJK name                                    | `testZip`: 3 entries, 9,900 bytes; `unzip -t`: no errors                                                                                                        |
| A damaged archive fails           | `tests/zip-check.test.mjs`, "damage is an error that names what is wrong"                                        | pass: a changed data byte, an overwritten stream, a wrong CRC, headers that differ, a truncated file, no archive at all, a wrong entry count, a data descriptor |
| Regression                        | `npm test`                                                                                                       | 1,111 tests, 1,104 passed, 5 skipped, 2 failed (see below)                                                                                                      |
| Static                            | `npm run lint`, `npm run typecheck`, `npm run format:check`, `git diff --check`                                  | all clean                                                                                                                                                       |
| `scripts/verify-minigame.mjs`     | `node --check`                                                                                                   | parses; not run: it needs the official mini-game CLI, which this host does not have                                                                             |
| 3. The Windows job on the push    | the run of this commit in the repository's Actions                                                               | not known when this record was written                                                                                                                          |

The two failing tests of the full run are the two that fail on this
machine without the change
([prefab-workbench](../prefab-workbench/verification.md), "Full test
run"): `tests/cli-entry.test.mjs` "all npm bins respond through symbolic
links…" (Node 23.9's `ExperimentalWarning`) and
`tests/browser-process.test.mjs` "close asks the browser to quit…" (only
in a full run). Both were green in the hosted jobs of run 51982616162.
The three tests over 1,108 are the new file.

## Not covered

- `verify:minigame` end to end (no CLI on this host); the line that changed
  calls the function the unit test covers, on an archive from the same
  writer.
- Archives the checker refuses by design (ZIP64, data descriptors): the
  engine writes neither.

Decision: **Implemented within scope**; acceptance check 3 is the hosted
run of the commit.
