# Contributing

Reports, questions, routes and code are all welcome, in English or Chinese. 中文也可以。

## The quickest useful things

- **Something broke.** Open [an issue](https://github.com/zhudaandzhuer/zhuda-laya-engine/issues/new/choose)
  with the version, the steps and what you saw. A report that can be run again is worth more
  than a fix that cannot be checked.
- **The engine lacked something** while you built a game. Say what you wanted, what you read
  and what you did instead: that is how a route's "Engine gaps" section gets written.
- **You built something with it.** Show it in
  [Discussions](https://github.com/zhudaandzhuer/zhuda-laya-engine/discussions); a game that is
  public can be listed in the README.
- **A question** goes to Discussions too.

## Changing the engine

```sh
git clone https://github.com/zhudaandzhuer/zhuda-laya-engine.git && cd zhuda-laya-engine
npm ci                  # Node.js 24 or newer; installs and builds
npm run verify          # build, types, declaration audit, Doctor, tests
npm run lint && npm run format:check
npm run verify:games    # the nine reference games against your change
```

All four must pass before a pull request; the workflow runs them again. Then:

1. Read [`AGENTS.md`](AGENTS.md). It is written for coding agents and it binds people as well:
   what belongs in the engine and what belongs in a game, and what evidence a change needs.
2. For anything larger than a fix, write the task first from
   [`docs/plans/TASK-TEMPLATE.md`](docs/plans/TASK-TEMPLATE.md) and open it as a draft pull
   request, so the scope is agreed before the work.
3. Keep public code, public declarations (`packages/types/`), the guide and
   [`CHANGELOG.md`](CHANGELOG.md) in step. A change to what a version promises follows the
   [release policy](docs/release-policy.md).
4. Say what you ran and what you did not. Tests, a browser run and a run on a device are three
   different claims; a pull request that says "not run on a phone" is fine, one that implies it
   was is not.

## Adding a route

A route is one page in [`docs/routes/`](docs/routes/README.md) in a fixed format, written after
the thing was built and checked. Start from the template the index names, give the values that
worked, and fill "What was not checked" honestly. A route that only describes a plan is not
accepted.

## What is not taken

- Game content: a game's rules, art, sound and server live in the game's repository. The
  reference games under `games/` are the one exception and stay small.
- Shared modules and assets: they go to
  [zhuda-engine-prefabs](https://github.com/zhudaandzhuer/zhuda-engine-prefabs) and
  [zhuda-engine-assets](https://github.com/zhudaandzhuer/zhuda-engine-assets).
- Patches to the LayaAir runtime under `vendor/`: it is byte-pinned. Report the fault
  [upstream](https://github.com/layabox/LayaAir) and add a guard here.
- Anything whose licence does not allow MIT redistribution.

## Licence

By contributing you agree that your contribution is released under the [MIT licence](LICENSE).
