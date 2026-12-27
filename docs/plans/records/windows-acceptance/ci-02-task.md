# Agent task: windows-acceptance CI-02, the archive check without `unzip`

Status: Implemented within scope ([verification](ci-02-verification.md))\
Owner: Engine/toolchain\
Last reviewed: 2026-12-27

## Source requirement

The Windows job of run 51982616162 (commit `ee01628`) failed on one unit
test: `tests/consumer-build.test.mjs` ran `unzip -t` on the archive the
consumer build writes, and the hosted runner (image `windows-2025-vs2026`,
20261213.340.1) has no `unzip` on PATH: `spawnSync unzip ENOENT`. The test
had not changed since 2026-11-14 and the job was green on 2026-12-06; the
commit under test did not touch the archive.

[Batch 1](batch-1-task.md) had left `unzip` in the scripts as a non-goal,
because the unit test found one on the runner of that time.

## Goal

The checks that test an archive do it in Node, on every platform, with
nothing to install: every entry is read through the central directory,
inflated, and compared with its recorded size and CRC-32, which is what
`unzip -t` did.

## Invariants

- The assertion is not loosened: a damaged archive still fails the check,
  and that is itself under test.
- The archive writer (`archiveConsumer`) is not changed.
- A feature the checker does not read (ZIP64, encryption, a data
  descriptor, another compression method) is an error, never a pass.

## Scope

- `scripts/lib/zip-check.mjs` (new): `testZip(pathOrBytes)`.
- `tests/consumer-build.test.mjs`, `scripts/verify-minigame.mjs`: the two
  callers of the `unzip` command.
- `tests/zip-check.test.mjs` (new).

## Non-goals

- `tar` in `scripts/verify-minigame.mjs` and the other scripts: present on
  the Windows runner and on Windows 10 and later.
- The macOS job of the same run, cancelled by the host before any step
  started; nothing in the repository to fix.

## Acceptance checks

1. With no `unzip` on PATH, `tests/consumer-build.test.mjs` fails before
   the change and passes after it.
2. `testZip` agrees with `unzip -t` and with Python's `zipfile` on an
   archive the engine wrote, and reads one Python wrote.
3. The Windows job is green on the push.

## Rollback

Revert the commit; the checks need `unzip` on PATH again.
