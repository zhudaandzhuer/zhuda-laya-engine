# Verification record: public-front-door

Task document: [`task.md`](task.md)  
Commit: the commit that adds this file, on `main` after `b78efad`; the public address was checked on the commit after it  
Date: 2026-12-06

## Environment

- OS / browser / device: macOS 27.2.1, Apple M4; Google Chrome 158.0.8127.108 (headless on the
  graphics card for the pictures, the desktop app's browser pane for the look of the page). No
  phone.
- Node and package manager: Node 26.13.1, npm.
- Engine and consumer commits: zhuda-laya-engine 2.1.0, `main` after `b78efad`; the nine games
  under `games/` built from this checkout.
- Network mode: loopback for the local checks; the public address over the internet for the last
  rows.

## Checks

| Check | Exact command or procedure | Result |
| --- | --- | --- |
| Build, types, declarations, Doctor, tests | `npm run verify` | See "Results after the push" below |
| Lint | `npm run lint` | PASS |
| Format | `npm run format:check` | PASS |
| Reference games | `npm run verify:games` | PASS: nine of nine (65 tests) |
| The gallery's own tests | `node --test tests/showcase.test.mjs` | PASS: 3 tests. A game without a card stops `readShowcase`; the page has no address that starts at the root |
| The folder | `node scripts/build-showcase.mjs` | PASS: `dist/showcase/` with `index.html`, `play/<game>/` for nine games, `shots/`; 63.3 MB |
| The page on loopback | `node scripts/serve.mjs dist/showcase 8893`, opened in a browser | PASS: nine cards drawn, no console error |
| A game from a sub-folder on loopback | `http://127.0.0.1:8893/play/zhuda-jump/?level=1&auto=1` | PASS: `window.__GAME__.ready` is true, the level is drawn and the bot moves, no console error |
| The pictures | `node games/tools/shot.mjs games/<game> --gpu --size <1280x720 or 540x960> --query <the card's bot or demo query> --wait <5 to 20 s>`, then `ffmpeg` to JPEG 800 px wide (640 px high for a portrait game) | Nine pictures, each of the game being played, each run with no page error; 524 KB together |
| The package | `npm pack --dry-run --ignore-scripts` | No file under `games/`, `scripts/`, `tests/` or `.github/` is in it; of this task it carries the documents only |
| Real device | none | UNAVAILABLE |

## Results after the push

On `a49db3b`, the commit that added this file:

| Check | Exact command or procedure | Result |
| --- | --- | --- |
| Build, types, declarations, Doctor, tests | `npm run verify` with this file in place | PASS: 1094 tests, 0 fail (the run before this file existed failed one, the changelog's link to this page) |
| The verify workflow | run 47620988513 | PASS: `verify`, `games`, `library`, `browser`, `macos`, `windows` |
| The Pages workflow | run 47620988534 | PASS: `build`, `deploy` |
| The public address answers | `curl` of `https://zhudaandzhuer.github.io/zhuda-laya-engine/`, of `play/<game>/` for the nine games and of one picture | PASS: 200 for all eleven |
| The page and every game at the public address | Playwright driving Google Chrome 158 headless on the graphics card, 1280×720: the page, then each game with its card's bot or sample-save query, waiting for `window.__GAME__.ready` | PASS: nine cards and nine pictures drawn; nine of nine games ready in 1.1 to 6.3 s (the two largest: zhuda-hunt 4.5 s, zhuda-guard 6.3 s), no page error, no console error, no failed request; a picture of zhuda-hunt six seconds in shows the hunt under way |

On the npm package (2026-12-06, after the owner's approval of the staged release):

| Check | Exact command or procedure | Result |
| --- | --- | --- |
| The registry's record | `curl https://registry.npmjs.org/zhuda-laya-engine` | PASS: `latest` is 2.1.0, shasum `ef3778e02a4d18d9cad281b533456cde47385856` (the tarball's), 17 `bin` entries |
| An empty project | `npm init -y && npm i zhuda-laya-engine@2.1.0` | PASS: 17 commands in `node_modules/.bin`, `zhuda-laya-doctor --help` answers, `import('zhuda-laya-engine')` gives 755 exports |
| A game from npm alone | `npx -y -p zhuda-laya-engine@2.1.0 zhuda-laya-init "$PWD/my-game" --engine 2.1.0`, then `npm install && npm run verify` in it | PASS: build, types and Doctor (HEALTHY); the starter has no tests of its own |
| Without `--engine` | `npx zhuda-laya-init <dir>` from the installed package | Refused, as documented: "Cannot determine an engine commit; pass --engine" |

## Lifecycle and failure cases

- A game folder with no entry in `games/showcase.json`, an entry that names no game, a card
  without one of its texts, a route that is not in `docs/routes/`, a missing picture, or a game
  with no `dist/web/index.html` (without `--build`): the script stops with exit code 1 and names
  it. No folder is written with a card that leads nowhere.
- `--out` outside the repository is refused: the script deletes the folder it writes to.
- The workflow publishes only from `main` and cancels a run that a newer push made stale.

## Prefab evidence (visual work)

None: no visual content of the engine or of a game was added or changed. The gallery page is a
static page outside the engine's runtime.

## Not checked

- No phone and no tablet, for the page or for any game on it.
- No person played the games for this task; the pictures are of each game's bot or sample save.
- The page in Safari and Firefox.
- How long the two larger games (16 MB and 28 MB) take on a slow connection.
