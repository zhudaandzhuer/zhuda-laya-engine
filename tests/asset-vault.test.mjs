import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_VAULT_MAGIC,
  decodeHostSuffix,
  deriveAssetSalt,
  encodeHostSuffix,
  encryptAssetBytes as tsEncrypt,
  decryptAssetBytes as tsDecrypt,
  extractGlbForensicWatermark,
  injectGlbForensicWatermark,
  isEncryptedAssetBytes,
  matchesOfficialHost,
} from '../packages/core/security/AssetVaultCodec.ts';
import { VaultAssetProvider, createReleaseGuard } from '../packages/core/security/AssetVault.ts';
import { AssetProviderError } from '../packages/core/runtime3d/AssetProvider.ts';
import {
  decryptAssetBytes as mjsDecrypt,
  encryptAssetBytes as mjsEncrypt,
  minifyHtmlSafely,
  parseUint32,
} from '../packages/compiler/vault-codec.mjs';
import { protectRelease } from '../packages/compiler/zhuda-protect.mjs';

function makeMinimalGlb(jsonObj, binBytes = new Uint8Array([1, 2, 3, 4])) {
  const jsonBuf = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const paddedJsonLen = (jsonBuf.byteLength + 3) & ~3;
  const paddedBinLen = (binBytes.byteLength + 3) & ~3;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, paddedJsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonBuf, 20);
  for (let i = jsonBuf.byteLength; i < paddedJsonLen; i++) out[20 + i] = 0x20;
  const binHdrOff = 20 + paddedJsonLen;
  dv.setUint32(binHdrOff, paddedBinLen, true);
  dv.setUint32(binHdrOff + 4, 0x004e4942, true); // BIN
  out.set(binBytes, binHdrOff + 8);
  return out;
}

test('1. TS and MJS codecs produce bit-for-bit identical ciphertext and roundtrip cleanly', () => {
  const payload = new Uint8Array(257);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 13) & 0xff;
  const opts = {
    magic: [0x5a, 0x47, 0x4d, 0x39], // "ZGM9"
    secretKey: 0x1234abcd,
    ownerMark: parseUint32('TEST', 0),
  };
  const salt = deriveAssetSalt('models/hero.glb');
  const encTs = tsEncrypt(payload, salt, opts);
  const encMjs = mjsEncrypt(payload, salt, opts);
  assert.equal(Buffer.compare(Buffer.from(encTs), Buffer.from(encMjs)), 0);
  assert.equal(isEncryptedAssetBytes(encTs, opts.magic), true);
  assert.equal(isEncryptedAssetBytes(encTs, DEFAULT_VAULT_MAGIC), false);
  assert.equal(Buffer.compare(Buffer.from(tsDecrypt(encMjs, opts)), Buffer.from(payload)), 0);
  assert.equal(Buffer.compare(Buffer.from(mjsDecrypt(encTs, opts)), Buffer.from(payload)), 0);
});

test('2. Tampered ownerMark, wrong key, and rejectPlaintext policy throw cleanly', () => {
  const raw = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const enc = tsEncrypt(raw, 0x42424242, { secretKey: 0xaabbccdd, ownerMark: 0x11223344 });
  assert.throws(
    () => tsDecrypt(enc, { secretKey: 0xaabbccdd, ownerMark: 0x99999999 }),
    /Corrupted asset container/,
  );
  const bad = new Uint8Array(enc);
  bad[8] ^= 0x01;
  assert.throws(
    () => tsDecrypt(bad, { secretKey: 0xaabbccdd, ownerMark: 0x11223344 }),
    /Corrupted asset container/,
  );
  assert.throws(() => tsDecrypt(raw, { rejectPlaintext: true }), /Unencrypted asset rejected/);
});

test('3. glTF forensic watermark preserves 4-byte alignment and survives encrypt/decrypt', () => {
  const glb = makeMinimalGlb({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Root' }],
  });
  const wm = injectGlbForensicWatermark(glb, 'cafebabe01020304', {
    nodeName: 'studio_wm_node',
    translation: [0.1111, -0.2222, 0.3333],
    copyright: '© 2026 Example Studio',
  });
  assert.equal(wm.byteLength % 4, 0);
  const enc = tsEncrypt(wm, 0x55aa55aa);
  const dec = tsDecrypt(enc);
  const info = extractGlbForensicWatermark(dec, {
    nodeName: 'studio_wm_node',
    translation: [0.1111, -0.2222, 0.3333],
  });
  assert.equal(info.nodeFound, true);
  assert.equal(info.sig, 'cafebabe01020304');
  assert.equal(info.copyright, '© 2026 Example Studio');
});

test('4. XOR host encoding & strict subdomain matching reject lookalikes and localhost', () => {
  const encoded = encodeHostSuffix('ExampleGame.com');
  assert.equal(decodeHostSuffix(encoded), 'examplegame.com');
  assert.equal(matchesOfficialHost('play.examplegame.com', ['examplegame.com']), true);
  assert.equal(matchesOfficialHost('examplegame.com', ['examplegame.com']), true);
  assert.equal(matchesOfficialHost('evil-examplegame.com', ['examplegame.com']), false);
  assert.equal(matchesOfficialHost('localhost', ['examplegame.com']), false);
  assert.equal(matchesOfficialHost('127.0.0.1', ['examplegame.com']), false);
});

test('5. minifyHtmlSafely compresses CSS/HTML while preserving inline <script> verbatim', () => {
  const src = `<!doctype html>
  <html><head><title>Old</title><style>
    /* comment */
    .a > .b { color: red; }
  </style></head>
  <body><!-- html comment -->
    <div id="x">  <span>hi</span>  </div>
    <script>
      // preserve inline JS comment!
      const s = "<span> > < </span>";
      window.ok = s.length > 0;
    </script>
  </body></html>`;
  const out = minifyHtmlSafely(src, 'New Title');
  assert.ok(out.includes('<title>New Title</title>'));
  assert.equal(out.includes('/* comment */'), false);
  assert.equal(out.includes('<!-- html comment -->'), false);
  assert.ok(out.includes('.a>.b{color:red}'));
  assert.ok(out.includes('// preserve inline JS comment!'));
  assert.ok(out.includes('const s = "<span> > < </span>";'));
});

test('6. protectRelease CLI pipeline encrypts GLB/MP3, rewrites manifest, skips .map/hidden, and passes audit', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhuda-protect-test-'));
  try {
    const inDir = path.join(tmp, 'dist', 'web');
    const outDir = path.join(tmp, 'dist', 'release-obf');
    fs.mkdirSync(path.join(inDir, 'assets', 'env'), { recursive: true });
    fs.mkdirSync(path.join(inDir, 'assets', 'sfx'), { recursive: true });
    fs.mkdirSync(path.join(inDir, 'assets', 'ui'), { recursive: true });

    const glb = makeMinimalGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Floor' }],
    });
    fs.writeFileSync(path.join(inDir, 'assets', 'env', 'stage.glb'), glb);
    fs.writeFileSync(
      path.join(inDir, 'assets', 'sfx', 'hit.mp3'),
      Buffer.from('FAKE_MP3_DATA_123456'),
    );
    fs.writeFileSync(
      path.join(inDir, 'assets', 'ui', 'thumb.jpg'),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    );
    fs.writeFileSync(path.join(inDir, 'app.js.map'), '{}');
    fs.writeFileSync(path.join(inDir, '.DS_Store'), 'junk');
    fs.writeFileSync(
      path.join(inDir, 'payload-manifest.json'),
      JSON.stringify({ models: ['env/stage.glb'], sfx: ['sfx/hit.mp3'] }),
    );
    fs.writeFileSync(
      path.join(inDir, 'app.js'),
      'const T = "__ZHUDA_RELEASE_PROTECT_OFF__"; window.__DBG__ = 1; console.log(T);',
    );
    fs.writeFileSync(
      path.join(inDir, 'index.html'),
      '<html><head><title>Dev</title></head><body><div>hi</div></body></html>',
    );

    const res = await protectRelease({
      projectRoot: tmp,
      inDir,
      outDir,
      obfuscate: false,
      stripAudioMeta: false,
      secretKey: '0x22334455',
      ownerMark: 'DEMO',
      title: 'Prod Game',
      stripGlobals: { 'window.__DBG__': 'window.__noop_dbg' },
    });

    assert.equal(res.encryptedGlbs, 1);
    assert.equal(res.encryptedAudio, 1);
    assert.equal(res.hiddenFound, 0);
    assert.equal(res.mapFound, 0);
    assert.equal(res.plaintextAssetLeaks.length, 0);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'env', 'stage.zmesh')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'env', 'stage.glb')), false);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'sfx', 'hit.zfx')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'ui', 'thumb.jpg')), true);

    const manifest = fs.readFileSync(path.join(outDir, 'payload-manifest.json'), 'utf8');
    assert.ok(manifest.includes('env/stage.zmesh'));
    assert.ok(manifest.includes('sfx/hit.zfx'));
    const js = fs.readFileSync(path.join(outDir, 'app.js'), 'utf8');
    assert.ok(js.includes('__ZHUDA_RELEASE_PROTECT_ON__'));
    assert.ok(js.includes('window.__noop_dbg'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('7. VaultAssetProvider rewrites extensions, decrypts, retries transient HTTP, enforces integrity/size/abort/dispose', async () => {
  const cipher = { secretKey: 0x33445566, ownerMark: parseUint32('TEST', 0) };
  const plainGlb = makeMinimalGlb({
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Hero' }],
  });
  const encGlb = tsEncrypt(plainGlb, deriveAssetSalt('models/hero.glb'), cipher);
  const plainSfx = Buffer.from('AUDIO_PAYLOAD_BYTES');
  const encSfx = tsEncrypt(plainSfx, deriveAssetSalt('sfx/punch.mp3'), cipher);

  const requestedUrls = [];
  const events = [];
  let glbAttempts = 0;

  const provider = new VaultAssetProvider({
    baseUrl: 'https://cdn.example.com/assets/',
    enabled: true,
    cipher,
    maxRetries: 2,
    retryDelayMs: 5,
    onAssetEvent: (ev) => events.push(ev),
    transport: async (url, id) => {
      requestedUrls.push(url);
      if (url.endsWith('/models/hero.zmesh')) {
        glbAttempts++;
        if (glbAttempts === 1) {
          throw new AssetProviderError('http', `Transient 503: ${id}`, { id, status: 503 });
        }
        return encGlb;
      }
      if (url.endsWith('/sfx/punch.zfx')) {
        return encSfx;
      }
      if (url.endsWith('/models/corrupt.zmesh')) {
        const bad = new Uint8Array(encGlb);
        bad[8] ^= 0xff;
        return bad;
      }
      if (url.endsWith('/models/huge.zmesh')) {
        return new Uint8Array(1024);
      }
      throw new AssetProviderError('http', `Not found: ${url}`, { id, status: 404 });
    },
  });

  // 7a. Retry transient HTTP error + rewrite .glb -> .zmesh + decrypt
  const progressPhases = [];
  const hero = await provider.load('models/hero.glb', {
    onProgress: (ev) => progressPhases.push(ev.phase),
  });
  assert.equal(hero.id, 'models/hero.glb');
  assert.equal(Buffer.compare(Buffer.from(hero.bytes), Buffer.from(plainGlb)), 0);
  assert.equal(glbAttempts, 2);
  assert.deepEqual(requestedUrls.slice(0, 2), [
    'https://cdn.example.com/assets/models/hero.zmesh',
    'https://cdn.example.com/assets/models/hero.zmesh',
  ]);
  assert.deepEqual(
    events.map((e) => e.phase),
    ['start', 'retry', 'done'],
  );
  assert.deepEqual(progressPhases, ['ready']);

  // 7b. Audio rewrite .mp3 -> .zfx + decrypt
  const sfx = await provider.load('sfx/punch.mp3');
  assert.equal(Buffer.compare(Buffer.from(sfx.bytes), plainSfx), 0);

  // 7c. Corrupted ciphertext fails immediately with 'integrity' (no retry)
  const beforeCorruptCalls = requestedUrls.length;
  await assert.rejects(
    () => provider.load('models/corrupt.glb'),
    (err) => err instanceof AssetProviderError && err.code === 'integrity',
  );
  assert.equal(requestedUrls.length, beforeCorruptCalls + 1);

  // 7d. Oversized response fails immediately with 'too-large' (no retry)
  const beforeHugeCalls = requestedUrls.length;
  await assert.rejects(
    () => provider.load('models/huge.glb', { maxBytes: 128 }),
    (err) => err instanceof AssetProviderError && err.code === 'too-large',
  );
  assert.equal(requestedUrls.length, beforeHugeCalls + 1);

  // 7e. Pre-aborted signal fails immediately with 'aborted'
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => provider.load('models/hero.glb', { signal: ac.signal }),
    (err) => err instanceof AssetProviderError && err.code === 'aborted',
  );

  // 7f. dispose() cancels in-flight retry backoff and rejects subsequent calls with 'disposed'
  let slowFailCount = 0;
  const disposableProvider = new VaultAssetProvider({
    baseUrl: 'https://cdn.example.com/assets/',
    enabled: true,
    cipher,
    maxRetries: 2,
    retryDelayMs: 500,
    transport: async (_url, id) => {
      slowFailCount++;
      throw new AssetProviderError('http', `Transient: ${id}`, { id, status: 503 });
    },
  });
  const pendingLoad = disposableProvider.load('models/hero.glb');
  await new Promise((r) => setTimeout(r, 20));
  disposableProvider.dispose();
  await assert.rejects(
    () => pendingLoad,
    (err) => err instanceof AssetProviderError && err.code === 'disposed',
  );
  assert.equal(slowFailCount, 1);
  await assert.rejects(
    () => disposableProvider.load('models/hero.glb'),
    (err) => err instanceof AssetProviderError && err.code === 'disposed',
  );
  await assert.rejects(
    () => disposableProvider.getManifest(),
    (err) => err instanceof AssetProviderError && err.code === 'disposed',
  );

  provider.dispose();
});

test('8. createReleaseGuard enforces token activation, strict host match, and test overrides', () => {
  const devGuard = createReleaseGuard({
    token: '__ZHUDA_RELEASE_PROTECT_OFF__',
    activeToken: '__ZHUDA_RELEASE_PROTECT_ON__',
    allowedSuffixes: ['examplegame.com'],
  });
  assert.equal(devGuard.isReleaseProtected(), false);
  assert.equal(devGuard.isUnauthorizedRuntime(), false);
  assert.equal(devGuard.isOfficialHost('play.examplegame.com'), true);
  assert.equal(devGuard.isOfficialHost('evil-examplegame.com'), false);

  const prodGuard = createReleaseGuard({
    token: '__ZHUDA_RELEASE_PROTECT_ON__',
    activeToken: '__ZHUDA_RELEASE_PROTECT_ON__',
    allowedSuffixes: ['examplegame.com'],
  });
  assert.equal(prodGuard.isReleaseProtected(), true);
  // In Node (no location.hostname), an active guard treats empty host as unauthorized
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
  prodGuard.setTestOverride(false);
  assert.equal(prodGuard.isUnauthorizedRuntime(), false);
  prodGuard.setTestOverride(true);
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
  prodGuard.setTestOverride(null);
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
});
