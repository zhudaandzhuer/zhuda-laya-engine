# Agent task: public-front-door

Status: In progress (the page and the documents are done; the npm package waits for the owner's login)  
Owner: the session on the owner's Mac  
Last reviewed: 2026-12-06

## Source requirement

The owner asked (2026-12-06) what the engine still lacks "so that nobody says it is a repository
that has only just started". An inventory of the public repository the same day: 375 commits
since 2026-10-28, 172 test files, 63 routes, nine reference games, a green workflow; and 4
stars, 0 issues, 7 unique visitors in 14 days, no page where anything can be played, no package
on npm, no contributing or security page, no issue templates, Discussions off, and a version
that went from 1.0 to 2.1 in a month with no statement of what a number promises. The owner's
word on the list: "可以，都上".

## Goal

A visitor can play the reference games from a link at the top of the README, sees which games
were shipped with the engine, knows how to report and contribute, and knows what a version
number promises.

## Invariants

- Nothing is added to the engine's runtime, its public declarations or the npm package's
  contents.
- Nothing built is committed: the page is made by the workflow from the commit.
- The reference games stay what their page says they are (test consumers, placeholder art); the
  public page says so too.
- No game is listed as shipped unless it is already public under the owner's own account.
- A check that was not run is said not to have been run.

## Dependencies

- `games/*/` as built by `zhuda-laya-build` (relative addresses, so a game runs from a
  sub-folder of a site).
- GitHub Pages with a workflow as its source; `actions/upload-pages-artifact` and
  `actions/deploy-pages`, pinned to commits.

## Scope

### Engine

- `scripts/build-showcase.mjs`, `games/showcase.json`, `games/showcase/*.jpg`,
  `tests/showcase.test.mjs`, `.github/workflows/pages.yml`.
- `README.md`, `docs/zh-CN/README.md`, `games/README.md`, `docs/release-policy.md`,
  `CHANGELOG.md`, `HANDOFF.md`, `docs/plans/README.md`.
- `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/`,
  `.github/PULL_REQUEST_TEMPLATE.md`.
- Repository settings: Pages on (workflow source), the home page address, Discussions on,
  private vulnerability reporting on.

### Consumer or adapter

- None. The three shipped games are linked where they already are (itch.io).

## Non-goals

- A documentation site. The guides stay Markdown in the repository.
- Changing any reference game, or making its art less of a placeholder.
- Promotion (posts, announcements): the owner's to do.
- Listing the WeChat mini games: whether to name them is the owner's decision.

## Acceptance checks

1. `npm run verify`, `npm run lint`, `npm run format:check`: pass.
2. `npm run verify:games`: nine of nine.
3. `node scripts/build-showcase.mjs` writes `dist/showcase/` with nine games; the page and one
   game opened from a sub-folder on loopback draw and report no error.
4. `node --test tests/showcase.test.mjs`: a game without a card, a picture or a route fails.
5. After the push: both workflows green; the public address answers 200 for the page and for
   each game's `index.html`, and one 2D and one 3D game reach `window.__GAME__.ready` there.
6. `npm pack --dry-run`: no file of this task is in the package but the documents (`README.md`, `CHANGELOG.md`, `docs/`).

## Evidence to attach

- Test/build output: in `verification.md`.
- Browser report: the loopback check and the check of the public address.

## Unverified limits

- No phone. The games were not played by a person for this task.
- Whether a visitor's phone runs the two heavier 3D games (16 MB and 28 MB) acceptably.

## Rollback

`b78efad` is the last commit before this task. Turning Pages off in the repository settings
takes the page down; the README link would then be dead, so revert the README with it.
