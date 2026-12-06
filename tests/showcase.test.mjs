import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readShowcase, showcasePage } from '../scripts/build-showcase.mjs';

const repo = path.resolve(import.meta.dirname, '..');

test('the public gallery has a card, a picture and a route for every reference game', () => {
  const games = readShowcase(repo);
  const present = fs
    .readdirSync(path.join(repo, 'games'))
    .filter((name) => fs.existsSync(path.join(repo, 'games', name, 'zhuda.config.json')));
  assert.deepEqual(games.map((game) => game.id).sort(), present.sort());
  for (const game of games) {
    assert.ok(fs.statSync(game.shot).size < 200 * 1024, `${game.id}: its picture is over 200 KB`);
    assert.notEqual(game.title, game.id, `${game.id}: public/index.html has no <title>`);
    for (const query of [game.bot, game.demo].filter(Boolean))
      assert.match(
        query,
        /^[a-z0-9=&.-]+$/i,
        `${game.id}: "${query}" is not a plain address query`,
      );
  }
});

test('the gallery page links every game relatively and escapes what it prints', () => {
  const games = readShowcase(repo);
  const page = showcasePage(games, { version: '9.9.9', commit: 'abcdef0123456789' });
  for (const game of games) {
    assert.ok(page.includes(`href="play/${game.id}/"`), game.id);
    assert.ok(page.includes(`src="shots/${game.id}.jpg"`), game.id);
    assert.ok(page.includes(`/docs/routes/${game.route}.md"`), game.id);
  }
  // A project page is served from /<repository>/: an address that starts at the root would miss it.
  assert.doesNotMatch(page, /(?:href|src)="\//);
  assert.ok(page.includes('zhuda-laya-engine 9.9.9'));
  assert.ok(page.includes('/commit/abcdef0123456789'));
  const odd = showcasePage([{ ...games[0], title: '<b>"x"&', bot: 'a=1&b=2', demo: undefined }], {
    version: '1',
    commit: 'c',
  });
  assert.ok(odd.includes('&lt;b&gt;&quot;x&quot;&amp;'));
  assert.ok(odd.includes('?a=1&amp;b=2'));
  assert.doesNotMatch(odd, /Open a sample save<\/a>/);
});

test('a game without a card stops the gallery', () => {
  const tmp = fs.mkdtempSync(path.join(repo, 'dist', 'showcase-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'games', 'zhuda-new'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'games', 'zhuda-new', 'zhuda.config.json'), '{}');
    fs.writeFileSync(path.join(tmp, 'games', 'showcase.json'), '{"games":[]}');
    assert.throws(() => readShowcase(tmp), /no entry for: zhuda-new/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the numbers the README gives are the numbers in the repository', async () => {
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
  const chinese = fs.readFileSync(path.join(repo, 'docs', 'zh-CN', 'README.md'), 'utf8');
  const routes = fs
    .readdirSync(path.join(repo, 'docs', 'routes'))
    .filter((file) => file.endsWith('.md') && !['README.md', 'TEMPLATE.md'].includes(file)).length;
  const games = readShowcase(repo).length;
  const scripts = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).scripts;
  const checks = Object.keys(scripts).filter((name) => name.startsWith('verify:')).length;
  const { MCP_TOOLS_MANIFEST } = await import('../packages/mcp-server/index.mjs');
  const tools = (MCP_TOOLS_MANIFEST.tools ?? Object.keys(MCP_TOOLS_MANIFEST)).length;
  for (const [page, name] of [
    [readme, 'README.md'],
    [chinese, 'docs/zh-CN/README.md'],
  ]) {
    assert.match(
      page,
      new RegExp(`\\| ${routes} (pages|份)|里 ${routes} 份`),
      `${name}: routes are ${routes}`,
    );
    assert.match(
      page,
      new RegExp(`\\| ${games} (games|款)|里 ${games} 款`),
      `${name}: games are ${games}`,
    );
    assert.match(
      page,
      new RegExp(`${tools} (\\[MCP tools\\]|个 MCP 工具)`),
      `${name}: MCP tools are ${tools}`,
    );
    assert.match(
      page,
      new RegExp(`${checks} (browser checks|项浏览器检查)`),
      `${name}: verify scripts are ${checks}`,
    );
  }
});
