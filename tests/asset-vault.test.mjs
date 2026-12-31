import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_VAULT_MAGIC,
  DEFAULT_VAULT_V4_KEYS,
  SPLIT_PAGE_BYTES,
  computeOpaqueAssetRelPath as tsOpaquePath,
  decodeHostSuffix,
  decryptAssetBytes as tsDecrypt,
  decryptRawAssetV4 as tsDecryptV4,
  deriveAssetSalt,
  encodeHostSuffix,
  encryptAssetBytes as tsEncrypt,
  encryptRawAssetV4 as tsEncryptV4,
  extractDocForensicWatermark,
  extractGlbForensicWatermark,
  extractRootDomain,
  fnv1a32 as tsFnv1a32,
  hasVaultMagic,
  injectGlbForensicWatermark,
  isEncryptedAssetBytes,
  matchesOfficialHost,
  packSplitGltfV4 as tsPackSplit,
  unpackSplitGltfV4 as tsUnpackSplit,
} from '../packages/core/security/AssetVaultCodec.ts';
import {
  VaultAssetProvider,
  createReleaseGuard,
  resolveVaultKeyTokens,
} from '../packages/core/security/AssetVault.ts';
import { AssetProviderError } from '../packages/core/runtime3d/AssetProvider.ts';
import {
  computeOpaqueAssetRelPath as mjsOpaquePath,
  decryptAssetBytes as mjsDecrypt,
  decryptRawAssetV4 as mjsDecryptV4,
  encryptAssetBytes as mjsEncrypt,
  encryptRawAssetV4 as mjsEncryptV4,
  fnv1a32 as mjsFnv1a32,
  minifyHtmlSafely,
  packSplitGltfV4 as mjsPackSplit,
  parseUint32,
  unpackSplitGltfV4 as mjsUnpackSplit,
} from '../packages/compiler/vault-codec.mjs';
import {
  generatePerBuildSecrets,
  protectRelease,
  stripJpegMetadataLossless,
} from '../packages/compiler/zhuda-protect.mjs';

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

function hasBinary(name) {
  const dirs =
    process.platform === 'win32'
      ? (process.env.PATH || '').split(path.delimiter)
      : ['/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(path.delimiter)];
  const exts =
    process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      if (fs.existsSync(path.join(dir, name.endsWith(ext) ? name : `${name}${ext}`))) return true;
    }
  }
  return false;
}

function makeFakeJpegWithApp1AndCom() {
  const soi = [0xff, 0xd8];
  // APP0 JFIF (must be kept)
  const app0 = [0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46];
  // APP1 EXIF containing "Blender" (must be stripped)
  const app1Payload = Buffer.from('Exif\0\0Blender 5.0', 'ascii');
  const app1Len = app1Payload.length + 2;
  const app1 = [0xff, 0xe1, (app1Len >>> 8) & 0xff, app1Len & 0xff, ...app1Payload];
  // COM containing "secret comment" (must be stripped)
  const comPayload = Buffer.from('secret comment', 'ascii');
  const comLen = comPayload.length + 2;
  const com = [0xff, 0xfe, (comLen >>> 8) & 0xff, comLen & 0xff, ...comPayload];
  // SOS + scan data + EOI (must be kept)
  const sos = [0xff, 0xda, 0x00, 0x04, 0xaa, 0xbb, 0x11, 0x22, 0xff, 0xd9];
  return new Uint8Array([...soi, ...app0, ...app1, ...com, ...sos]);
}

test('1. TS and MJS codecs produce bit-for-bit identical ciphertext and roundtrip cleanly (v3)', () => {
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

test('2. Tampered ownerMark, wrong key, and rejectPlaintext policy throw cleanly (v3)', () => {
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
  assert.equal(extractRootDomain('game.examplegame.com'), 'examplegame.com');
  assert.equal(extractRootDomain('evil-examplegame.com'), 'evil-examplegame.com');
});

test('5. minifyHtmlSafely compresses CSS/HTML, inserts comment/meta, and preserves <script> verbatim', () => {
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

  const outBanner = minifyHtmlSafely(src, {
    title: 'Banner Title',
    headerComment: '  PROPRIETARY COPYRIGHT NOTICE',
    metaTags: '<meta name="copyright" content="Example Studio" />',
  });
  assert.ok(outBanner.startsWith('<!doctype html>\n<!--\n  PROPRIETARY COPYRIGHT NOTICE\n-->'));
  assert.ok(outBanner.includes('<head><meta name="copyright" content="Example Studio" /><title>'));
  assert.ok(outBanner.includes('// preserve inline JS comment!'));
});

test('6. protectRelease CLI pipeline (legacy v3) encrypts GLB/MP3, rewrites manifest, skips .map/hidden', async () => {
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

    assert.equal(res.vault, 'v3');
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

test('7. VaultAssetProvider (v3) rewrites extensions, decrypts, retries transient HTTP, enforces integrity/size/abort/dispose', async () => {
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

  const sfx = await provider.load('sfx/punch.mp3');
  assert.equal(Buffer.compare(Buffer.from(sfx.bytes), plainSfx), 0);

  const beforeCorruptCalls = requestedUrls.length;
  await assert.rejects(
    () => provider.load('models/corrupt.glb'),
    (err) => err instanceof AssetProviderError && err.code === 'integrity',
  );
  assert.equal(requestedUrls.length, beforeCorruptCalls + 1);

  const beforeHugeCalls = requestedUrls.length;
  await assert.rejects(
    () => provider.load('models/huge.glb', { maxBytes: 128 }),
    (err) => err instanceof AssetProviderError && err.code === 'too-large',
  );
  assert.equal(requestedUrls.length, beforeHugeCalls + 1);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => provider.load('models/hero.glb', { signal: ac.signal }),
    (err) => err instanceof AssetProviderError && err.code === 'aborted',
  );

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
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
  prodGuard.setTestOverride(false);
  assert.equal(prodGuard.isUnauthorizedRuntime(), false);
  prodGuard.setTestOverride(true);
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
  prodGuard.setTestOverride(null);
  assert.equal(prodGuard.isUnauthorizedRuntime(), true);
});

test('9. Vault v4 TS and MJS codecs match bit-for-bit across raw ARX, opaque paths, and 4KB-shuffled split GLB', () => {
  assert.equal(tsFnv1a32('models/hero.glb'), mjsFnv1a32('models/hero.glb'));
  const { keys } = generatePerBuildSecrets();
  assert.equal(
    tsOpaquePath('models/hero.glb', 'game.example.com', keys),
    mjsOpaquePath('models/hero.glb', 'example.com', keys),
  );
  assert.match(tsOpaquePath('models/hero.glb', 'example.com', keys), /^v\/[0-9a-f]{12}\.bin$/);
  assert.notEqual(
    tsOpaquePath('models/hero.glb', 'example.com', keys),
    tsOpaquePath('models/hero.glb', 'evil.com', keys),
  );

  // Raw ARX parity + binding + 1-bit MAC tamper check
  const rawPayload = new Uint8Array(513);
  for (let i = 0; i < rawPayload.length; i++) rawPayload[i] = (i * 73 + 5) & 0xff;
  const ctx = { keys, assetId: 'sfx/hit.mp3', hostRoot: 'game.example.com', salt: 0x0a0b0c0d };
  const encTs = tsEncryptV4(rawPayload, ctx);
  const encMjs = mjsEncryptV4(rawPayload, ctx);
  assert.equal(Buffer.compare(Buffer.from(encTs), Buffer.from(encMjs)), 0);
  assert.equal(hasVaultMagic(encTs, keys), true);
  assert.equal(hasVaultMagic(encTs, DEFAULT_VAULT_V4_KEYS), false);
  assert.equal(Buffer.compare(Buffer.from(tsDecryptV4(encMjs, ctx)), Buffer.from(rawPayload)), 0);
  assert.equal(Buffer.compare(Buffer.from(mjsDecryptV4(encTs, ctx)), Buffer.from(rawPayload)), 0);

  assert.throws(() => tsDecryptV4(encTs, { ...ctx, hostRoot: 'evil.com' }), /Corrupted/);
  assert.throws(() => tsDecryptV4(encTs, { ...ctx, assetId: 'sfx/other.mp3' }), /Corrupted/);
  const flipped = new Uint8Array(encTs);
  flipped[flipped.byteLength - 1] ^= 0x01;
  assert.throws(() => tsDecryptV4(flipped, ctx), /Corrupted/);

  // Split-chunk GLB with 5 full 4KB pages + partial trailing bytes
  const binBytes = new Uint8Array(SPLIT_PAGE_BYTES * 5 + 317);
  for (let i = 0; i < binBytes.length; i++) binBytes[i] = (i * 29 + (i >>> 12) * 97) & 0xff;
  const glb = injectGlbForensicWatermark(
    makeMinimalGlb(
      { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name: 'Arena' }] },
      binBytes,
    ),
    'deadbeef11223344',
    { copyright: '© 2026 Example Studio' },
  );
  const splitCtx = {
    keys,
    assetId: 'env/arena.glb',
    hostRoot: 'play.example.com',
    salt: 0xfeedface,
  };
  const packedTs = tsPackSplit(glb, splitCtx);
  const packedMjs = mjsPackSplit(glb, splitCtx);
  assert.equal(Buffer.compare(Buffer.from(packedTs), Buffer.from(packedMjs)), 0);
  assert.equal(Buffer.from(packedTs).includes('glTF'), false);

  const unpackedTs = tsUnpackSplit(packedMjs, splitCtx);
  const unpackedMjs = mjsUnpackSplit(packedTs, splitCtx);
  const expectedBinLen = (binBytes.byteLength + 3) & ~3;
  assert.equal(unpackedTs.binBuf.byteLength, expectedBinLen);
  assert.equal(
    Buffer.compare(
      Buffer.from(unpackedTs.binBuf).subarray(0, binBytes.byteLength),
      Buffer.from(binBytes),
    ),
    0,
  );
  assert.equal(Buffer.compare(Buffer.from(unpackedTs.binBuf), Buffer.from(unpackedMjs.binBuf)), 0);
  const wm = extractDocForensicWatermark(unpackedTs.doc);
  assert.equal(wm.nodeFound, true);
  assert.equal(wm.sig, 'deadbeef11223344');

  assert.throws(
    () => tsUnpackSplit(packedTs, { ...splitCtx, hostRoot: 'mirror.net' }),
    /Corrupted/,
  );
  assert.throws(
    () => tsUnpackSplit(packedTs, { ...splitCtx, keys: DEFAULT_VAULT_V4_KEYS }),
    /Corrupted/,
  );
});

test('10. VaultAssetProvider (v4) resolves key tokens, fetches opaque path, verifies host binding, and zeroes buffers', async () => {
  const { keys, tokenReplacements } = generatePerBuildSecrets();
  const lookup = Object.fromEntries(tokenReplacements);
  const reconstructed = resolveVaultKeyTokens({
    magicHex: lookup.__ZVK_MAGIC_DEV_5a444d34__,
    ownerHex: lookup.__ZVK_OWNER_DEV_5a485544__,
    k0aHex: lookup.__ZVK_K0A_DEV_31c7b845__,
    k0bHex: lookup.__ZVK_K0B_DEV_00000000__,
    k1aHex: lookup.__ZVK_K1A_DEV_2b9e41f7__,
    k1bHex: lookup.__ZVK_K1B_DEV_00000000__,
    k2aHex: lookup.__ZVK_K2A_DEV_c4816a29__,
    k2bHex: lookup.__ZVK_K2B_DEV_00000000__,
    k3aHex: lookup.__ZVK_K3A_DEV_91f05d63__,
    k3bHex: lookup.__ZVK_K3B_DEV_00000000__,
  });
  assert.deepEqual(reconstructed, keys);

  const plainAudio = Buffer.from('V4_SECRET_AUDIO_BYTES');
  const opaqueRel = tsOpaquePath('sfx/swing.mp3', 'example.com', keys);
  const rawBufferCopy = new Uint8Array(
    tsEncryptV4(plainAudio, {
      keys,
      assetId: 'sfx/swing.mp3',
      hostRoot: 'example.com',
      salt: 0x44556677,
    }),
  );

  let seenUrl = '';
  const provider = new VaultAssetProvider({
    baseUrl: 'https://game.example.com/assets/',
    enabled: true,
    vaultVersion: 'v4',
    keySet: keys,
    hostRoot: 'game.example.com',
    transport: async (url) => {
      seenUrl = url;
      return rawBufferCopy;
    },
  });

  const loaded = await provider.load('sfx/swing.mp3');
  assert.equal(seenUrl, `https://game.example.com/assets/${opaqueRel}`);
  assert.equal(Buffer.compare(Buffer.from(loaded.bytes), plainAudio), 0);
  // Raw XHR ciphertext buffer was zeroed immediately after decrypt
  assert.equal(
    rawBufferCopy.every((b) => b === 0),
    true,
  );
  assert.equal(typeof loaded.release, 'function');
  loaded.release?.();
  // Plaintext audio buffer was zeroed when caller invoked release()
  assert.equal(
    loaded.bytes.every((b) => b === 0),
    true,
  );
  provider.dispose();
});

test('11. protectRelease (v4, no-webp) emits 9 copyright notices, scrubs dev keys, strips JPEG metadata, and passes self-audit', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhuda-protect-v4-'));
  try {
    const inDir = path.join(tmp, 'dist', 'web');
    const outDir = path.join(tmp, 'dist', 'release-obf');
    fs.mkdirSync(path.join(inDir, 'assets', 'env'), { recursive: true });
    fs.mkdirSync(path.join(inDir, 'assets', 'sfx'), { recursive: true });
    fs.mkdirSync(path.join(inDir, 'assets', 'ui'), { recursive: true });

    const glb = makeMinimalGlb(
      { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ name: 'Stage' }] },
      new Uint8Array(SPLIT_PAGE_BYTES * 2 + 12),
    );
    fs.writeFileSync(path.join(inDir, 'assets', 'env', 'stage.glb'), glb);
    fs.writeFileSync(
      path.join(inDir, 'assets', 'sfx', 'hit.mp3'),
      Buffer.from('FAKE_MP3_PAYLOAD_DATA'),
    );
    fs.writeFileSync(path.join(inDir, 'assets', 'ui', 'map.jpg'), makeFakeJpegWithApp1AndCom());
    fs.writeFileSync(path.join(inDir, 'payload-manifest.json'), '{"models":["env/stage.glb"]}');
    fs.writeFileSync(
      path.join(inDir, 'app.js'),
      [
        'const T = "__ZHUDA_RELEASE_PROTECT_OFF__";',
        'const M = "__ZVK_MAGIC_DEV_5a444d34__";',
        'const O = "__ZVK_OWNER_DEV_5a485544__";',
        'const K = ["__ZVK_K0A_DEV_31c7b845__","__ZVK_K0B_DEV_00000000__","__ZVK_K1A_DEV_2b9e41f7__","__ZVK_K1B_DEV_00000000__","__ZVK_K2A_DEV_c4816a29__","__ZVK_K2B_DEV_00000000__","__ZVK_K3A_DEV_91f05d63__","__ZVK_K3B_DEV_00000000__"];',
        `const DEAD = ${DEFAULT_VAULT_V4_KEYS.masterKey[0]};`,
        'console.log(T, M, O, K, DEAD);',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(inDir, 'index.html'),
      '<!doctype html><html><head><title>Dev</title></head><body><div>hi</div></body></html>',
    );

    const res = await protectRelease({
      projectRoot: tmp,
      vault: 'v4',
      inDir,
      outDir,
      domains: ['example.com'],
      ownerName: 'Example Studio',
      productName: 'Sample Arena 3D',
      officialUrl: 'https://game.example.com/sample/',
      webp: false,
      notices: true,
      obfuscate: false,
      stripAudioMeta: false,
      requireKeyTokens: true,
      title: 'Sample Arena 3D',
    });

    assert.equal(res.vault, 'v4');
    assert.equal(res.v4TokensInjected, true);
    assert.equal(res.encryptedGlbs, 1);
    assert.equal(res.encryptedAudio, 1);
    assert.equal(res.noticesWritten, 9);
    assert.equal(fs.existsSync(path.join(outDir, 'payload-manifest.json')), false);
    assert.equal(fs.existsSync(path.join(outDir, 'COPYRIGHT.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'NOTICE.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'robots.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'zhuda-notices', 'PROPRIETARY-NOTICE.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'COPYRIGHT.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'v', 'COPYRIGHT.txt')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'ui', 'COPYRIGHT.txt')), true);

    const outJs = fs.readFileSync(path.join(outDir, 'app.js'), 'utf8');
    assert.ok(outJs.startsWith('/*!\n * Sample Arena 3D'));
    assert.equal(outJs.includes('__ZVK_'), false);
    assert.equal(outJs.includes(String(DEFAULT_VAULT_V4_KEYS.masterKey[0])), false);

    const strippedJpg = fs.readFileSync(path.join(outDir, 'assets', 'ui', 'map.jpg'));
    assert.equal(strippedJpg.includes('Blender'), false);
    assert.equal(strippedJpg.includes('secret comment'), false);
    assert.equal(strippedJpg.includes('JFIF'), true);

    // Direct helper check on JPEG metadata stripping
    const direct = stripJpegMetadataLossless(makeFakeJpegWithApp1AndCom());
    assert.equal(Buffer.from(direct).includes('Blender'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('12. protectRelease (v4 + WebP) converts UI JPEG to WebP and rewrites references (when cwebp available)', async (t) => {
  if (!hasBinary('cwebp')) {
    t.skip('cwebp is not installed in this environment');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhuda-protect-webp-'));
  try {
    const inDir = path.join(tmp, 'dist', 'web');
    const outDir = path.join(tmp, 'dist', 'release-obf');
    fs.mkdirSync(path.join(inDir, 'assets', 'ui'), { recursive: true });
    // Build a compressible JPEG using ffmpeg if available; otherwise skip gracefully.
    if (!hasBinary('ffmpeg')) {
      t.skip('ffmpeg is not installed to synthesize sample JPEG');
      return;
    }
    const jpgPath = path.join(inDir, 'assets', 'ui', 'thumb.jpg');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=navy:s=256x256',
        '-frames:v',
        '1',
        jpgPath,
      ],
      { stdio: 'pipe' },
    );
    fs.writeFileSync(
      path.join(inDir, 'app.js'),
      'const T = "__ZHUDA_RELEASE_PROTECT_OFF__"; const IMG = "./assets/ui/thumb.jpg"; console.log(T, IMG);',
    );
    fs.writeFileSync(
      path.join(inDir, 'index.html'),
      '<!doctype html><html><head><title>WebP</title></head><body><img src="./assets/ui/thumb.jpg"></body></html>',
    );

    const res = await protectRelease({
      projectRoot: tmp,
      vault: 'v4',
      inDir,
      outDir,
      domains: ['example.com'],
      webp: true,
      notices: true,
      obfuscate: false,
      stripAudioMeta: false,
    });
    assert.equal(res.webpUiImages, 1);
    assert.equal(fs.existsSync(path.join(outDir, 'assets', 'ui', 'thumb.webp')), true);
    assert.equal(
      fs.readFileSync(path.join(outDir, 'app.js'), 'utf8').includes('./assets/ui/thumb.webp'),
      true,
    );
    assert.equal(
      fs.readFileSync(path.join(outDir, 'index.html'), 'utf8').includes('./assets/ui/thumb.webp'),
      true,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
