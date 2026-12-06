#!/usr/bin/env node
/**
 * Puts the reference games on one static site: a gallery page and every game's web build beside it.
 * The Pages workflow publishes the folder; nothing in it is committed.
 *   node scripts/build-showcase.mjs [--build] [--out dist/showcase]
 * --build installs and builds each game first (`npm install`, `npm run build` in its folder).
 * Without it a game that has no `dist/web` stops the run: a gallery with a dead card is not made.
 * The card texts are in games/showcase.json; a game without an entry there stops the run too.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY = 'https://github.com/zhudaandzhuer/zhuda-laya-engine';

const escape = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

/** The games to show, in the order of games/showcase.json, each with what its own files say. */
export function readShowcase(root = repo) {
  const games = path.join(root, 'games');
  const cards = JSON.parse(fs.readFileSync(path.join(games, 'showcase.json'), 'utf8'));
  const present = fs
    .readdirSync(games)
    .filter((name) => fs.existsSync(path.join(games, name, 'zhuda.config.json')))
    .sort();
  const missing = present.filter((name) => !cards.games.some((card) => card.id === name));
  if (missing.length)
    throw new Error(`games/showcase.json has no entry for: ${missing.join(', ')}`);
  return cards.games.map((card) => {
    const dir = path.join(games, card.id);
    if (!present.includes(card.id))
      throw new Error(`games/showcase.json names ${card.id}, which is not a game here`);
    for (const key of ['kind', 'kindZh', 'play', 'playZh', 'route'])
      if (typeof card[key] !== 'string' || !card[key])
        throw new Error(`${card.id}: "${key}" is missing in games/showcase.json`);
    if (!fs.existsSync(path.join(root, 'docs', 'routes', `${card.route}.md`)))
      throw new Error(`${card.id}: route ${card.route} is not in docs/routes/`);
    const page = fs.readFileSync(path.join(dir, 'public', 'index.html'), 'utf8');
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'zhuda.config.json'), 'utf8'));
    const shot = path.join(root, 'games', 'showcase', `${card.id}.jpg`);
    if (!fs.existsSync(shot))
      throw new Error(`${card.id}: no picture at games/showcase/${card.id}.jpg`);
    return {
      ...card,
      dir,
      shot,
      title: /<title>([^<]+)<\/title>/.exec(page)?.[1] ?? card.id,
      portrait: config.viewport.height > config.viewport.width,
      threeD: config.features.includes('3d'),
    };
  });
}

/** The gallery page as one string: no script it cannot do without, no outside file. */
export function showcasePage(games, { version, commit }) {
  const card = (game) => `
      <article class="card${game.portrait ? ' portrait' : ''}">
        <a class="shot" href="play/${game.id}/" aria-label="Play ${escape(game.title)}">
          <img src="shots/${game.id}.jpg" alt="${escape(game.title)}: ${escape(game.kind)}" loading="lazy">
          <span class="go">▶ Play · 開始玩</span>
        </a>
        <h2>${escape(game.title)} <small>${game.threeD ? '3D' : '2D'}</small></h2>
        <p class="kind">${escape(game.kind)} · ${escape(game.kindZh)}</p>
        <p>${escape(game.play)}<br><span lang="zh-Hant">${escape(game.playZh)}</span></p>
        <p class="links">
          <a href="play/${game.id}/">Play</a>
${game.bot ? `          <a href="play/${game.id}/?${escape(game.bot)}">Watch the bot play</a>\n` : ''}${game.demo ? `          <a href="play/${game.id}/?${escape(game.demo)}">Open a sample save</a>\n` : ''}          <a href="${REPOSITORY}/blob/main/docs/routes/${game.route}.md">How it was built</a>
          <a href="${REPOSITORY}/tree/main/games/${game.id}">Source</a>
        </p>
      </article>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>zhuda-laya-engine: play the reference games</title>
    <meta name="description" content="Nine small games built on zhuda-laya-engine ${escape(version)}, playable in the browser. Each is the worked example of one route and is rebuilt and tested with every engine change.">
    <link rel="icon" href="data:,">
    <style>
      :root { color-scheme: dark; --ink: #f4efe6; --dim: #a9b4c4; --card: #171d29; --line: #2a3345; --hot: #ffb347; }
      * { box-sizing: border-box; }
      body { margin: 0; background: #0d111a; color: var(--ink); font: 16px/1.55 system-ui, -apple-system, "PingFang TC", "Noto Sans TC", sans-serif; }
      header, main, footer { max-width: 1180px; margin: 0 auto; padding: 0 20px; }
      header { padding-top: 44px; padding-bottom: 8px; }
      h1 { font-size: clamp(28px, 5vw, 44px); line-height: 1.15; margin: 0 0 12px; }
      h1 em { font-style: normal; color: var(--hot); }
      header p { color: var(--dim); max-width: 760px; margin: 0 0 10px; }
      .top { display: flex; flex-wrap: wrap; gap: 10px; margin: 18px 0 6px; }
      .top a { padding: 9px 16px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink); text-decoration: none; }
      .top a.main { background: var(--hot); border-color: var(--hot); color: #1b1408; font-weight: 700; }
      main { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 20px; padding-top: 24px; padding-bottom: 40px; }
      .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; }
      .shot { position: relative; display: block; aspect-ratio: 16 / 9; background: #05070b; }
      .shot img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .card.portrait .shot img { object-fit: contain; }
      .go { position: absolute; inset: auto 12px 12px auto; background: var(--hot); color: #1b1408; font-weight: 700; padding: 6px 12px; border-radius: 999px; font-size: 14px; }
      .card h2 { font-size: 20px; margin: 14px 16px 2px; }
      .card h2 small { font-size: 12px; color: var(--hot); border: 1px solid var(--hot); border-radius: 6px; padding: 1px 6px; vertical-align: middle; }
      .card p { margin: 6px 16px; color: var(--dim); font-size: 14px; }
      .card p.kind { color: var(--ink); }
      .links { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: auto !important; padding: 8px 0 14px; }
      a { color: var(--hot); }
      footer { color: var(--dim); font-size: 14px; padding-bottom: 48px; border-top: 1px solid var(--line); padding-top: 20px; }
      a:focus-visible { outline: 3px solid var(--hot); outline-offset: 2px; }
    </style>
  </head>
  <body>
    <header>
      <h1>Nine games, <em>one engine</em>, built by coding agents</h1>
      <p><strong>zhuda-laya-engine ${escape(version)}</strong> is an agent-friendly 2D and 3D game SDK on LayaAir 3.4.2. Every game on this page was written from a route in the engine's repository and is rebuilt and tested against the engine on every change.</p>
      <p lang="zh-Hant">豬大引擎 ${escape(version)}：給寫程式的 AI 用的 2D／3D 遊戲 SDK。這一頁的每款遊戲都照引擎倉庫裡的一條路線做出來，引擎每次改動都會把它們重建、重測。</p>
      <p class="top">
        <a class="main" href="${REPOSITORY}">GitHub</a>
        <a href="${REPOSITORY}#start-a-game">Start a game</a>
        <a href="${REPOSITORY}/blob/main/docs/routes/README.md">All routes</a>
        <a href="${REPOSITORY}#built-with-this-engine">Shipped games</a>
      </p>
    </header>
    <main>${games.map(card).join('')}
    </main>
    <footer>
      <p>These are reference games, not finished products: their rules are covered by tests and by bots that play them through, and their art is placeholder. Keys and mouse on a computer, touch on a phone. “Watch the bot play” opens the same game with its own bot at the controls; “Open a sample save” opens it some days in.</p>
      <p>Built from <a href="${REPOSITORY}/commit/${escape(commit)}">${escape(commit.slice(0, 7))}</a> · MIT · rendering by <a href="https://layaair.com/">LayaAir</a> (Layabox) · maintained by <a href="https://github.com/zhudaandzhuer">Zhuda</a></p>
    </footer>
  </body>
</html>
`;
}

function run(command, args, cwd) {
  const done = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (done.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed in ${path.relative(repo, cwd)}`);
}

function main(argv) {
  const build = argv.includes('--build');
  const at = argv.indexOf('--out');
  const out = path.resolve(repo, at >= 0 ? argv[at + 1] : 'dist/showcase');
  if (out === repo || !out.startsWith(repo + path.sep))
    throw new Error('--out must be a folder inside the repository');
  const games = readShowcase();
  for (const game of games) {
    if (build) {
      if (!fs.existsSync(path.join(game.dir, 'node_modules')))
        run('npm', ['install', '--no-audit', '--no-fund'], game.dir);
      run('npm', ['run', 'build'], game.dir);
    }
    if (!fs.existsSync(path.join(game.dir, 'dist', 'web', 'index.html')))
      throw new Error(`${game.id} has no dist/web/index.html: build it, or pass --build`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'shots'), { recursive: true });
  let bytes = 0;
  for (const game of games) {
    fs.cpSync(path.join(game.dir, 'dist', 'web'), path.join(out, 'play', game.id), {
      recursive: true,
    });
    fs.copyFileSync(game.shot, path.join(out, 'shots', `${game.id}.jpg`));
  }
  const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  const commit = process.env.GITHUB_SHA || head.stdout.trim() || 'main';
  fs.writeFileSync(path.join(out, 'index.html'), showcasePage(games, { version, commit }));
  // Pages runs Jekyll on a branch source and would drop folders that start with an underscore.
  fs.writeFileSync(path.join(out, '.nojekyll'), '');
  for (const file of fs.readdirSync(out, { recursive: true })) {
    const stat = fs.statSync(path.join(out, file));
    if (stat.isFile()) bytes += stat.size;
  }
  console.log(
    JSON.stringify({
      out: path.relative(repo, out),
      games: games.map((g) => g.id),
      megabytes: +(bytes / 1048576).toFixed(1),
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`build-showcase: ${error.message}`);
    process.exit(1);
  }
}
