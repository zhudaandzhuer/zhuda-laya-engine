#!/usr/bin/env node
/**
 * zhuda-laya-engine — Release Asset Vault & Browser-Safe Obfuscation CLI (`zhuda-laya-protect`).
 *
 * Reads optional `protect` settings from `zhuda.config.json` (overridable via CLI flags):
 * 1. Watermarks & encrypts `.glb` -> `.zmesh` (customizable magic, key, ownerMark, copyright, nodeName)
 * 2. Losslessly strips MP3 recording metadata via ffmpeg (`-map_metadata -1 -c:a copy`) & encrypts `.mp3` -> `.zfx`
 * 3. Rewrites `payload-manifest.json` asset extensions to match the vault map
 * 4. Flips `__ZHUDA_RELEASE_PROTECT_OFF__` -> `__ZHUDA_RELEASE_PROTECT_ON__`, strips configured debug globals,
 *    and runs browser/extension/mobile-safe `javascript-obfuscator` (`safe` preset by default)
 * 5. Minifies `index.html` safely without touching `<script>` bodies
 * 6. Audits the output folder (0 hidden files, 0 `.map`, 0 plaintext `.glb`/`.mp3`, 0 plaintext domain leaks)
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cliMain } from './cli.mjs';
import {
  DEFAULT_EXTENSION_MAP,
  DEFAULT_VAULT_MAGIC,
  DEFAULT_VAULT_OWNER_MARK,
  DEFAULT_VAULT_SECRET_KEY,
  DEFAULT_WM_NODE_NAME,
  DEFAULT_WM_TRANSLATION,
  encryptAssetBytes,
  injectGlbForensicWatermark,
  minifyHtmlSafely,
  parseUint32,
} from './vault-codec.mjs';

export const DEFAULT_RESERVED_NAMES = Object.freeze([
  'Laya',
  'ZhudaBackendPrefer',
  '__applyGameViewportScale',
  '__zhudaBootStatus',
  '__zhudaBootError',
  '__zhudaBootDone',
]);

/**
 * Battle-tested obfuscation presets:
 * - `safe` (DEFAULT): zero black-screen risk on Chrome w/ extensions, Safari, and WeChat WebViews.
 *   NO `selfDefending`, NO `debugProtection`, NO `controlFlowFlattening`, NO RC4 bloat.
 * - `balanced`: stronger string encoding (RC4 + splitStrings) for desktop-heavy releases.
 */
export const OBFUSCATION_PRESETS = Object.freeze({
  safe: Object.freeze({
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false,
    disableConsoleOutput: false,
    identifierNamesGenerator: 'hexadecimal',
    log: false,
    numbersToExpressions: false,
    renameGlobals: false,
    renameProperties: false,
    selfDefending: false,
    simplify: true,
    splitStrings: false,
    stringArray: true,
    stringArrayCallsTransform: false,
    stringArrayEncoding: ['base64'],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayWrappersCount: 0,
    stringArrayWrappersChainedCalls: false,
    stringArrayThreshold: 0.35,
    transformObjectKeys: false,
    unicodeEscapeSequence: false,
  }),
  balanced: Object.freeze({
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false,
    disableConsoleOutput: false,
    identifierNamesGenerator: 'hexadecimal',
    log: false,
    numbersToExpressions: false,
    renameGlobals: false,
    renameProperties: false,
    selfDefending: false,
    simplify: true,
    splitStrings: true,
    splitStringsChunkLength: 10,
    stringArray: true,
    stringArrayCallsTransform: false,
    stringArrayEncoding: ['rc4'],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayWrappersCount: 1,
    stringArrayWrappersChainedCalls: false,
    stringArrayThreshold: 0.55,
    transformObjectKeys: false,
    unicodeEscapeSequence: false,
  }),
});

function resolveFfmpegBin() {
  for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg']) {
    if (candidate === 'ffmpeg' || fs.existsSync(candidate)) return candidate;
  }
  return 'ffmpeg';
}

export function stripMp3MetadataLossless(srcPath, ffmpegBin = resolveFfmpegBin()) {
  const tmpFile = path.join(
    os.tmpdir(),
    `zhuda-zfx-${process.pid}-${Math.random().toString(36).slice(2)}.mp3`,
  );
  try {
    execFileSync(
      ffmpegBin,
      [
        '-y',
        '-v',
        'error',
        '-i',
        srcPath,
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-id3v2_version',
        '0',
        '-write_id3v1',
        '0',
        '-c:a',
        'copy',
        tmpFile,
      ],
      { stdio: 'pipe' },
    );
    const cleaned = new Uint8Array(fs.readFileSync(tmpFile));
    const buf = Buffer.from(cleaned);
    if (buf.includes('My Recording') || buf.includes(Buffer.from('My Recording', 'utf16le'))) {
      throw new Error(`Recording metadata leak survived stripping in ${srcPath}`);
    }
    return cleaned;
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

async function loadObfuscator(projectRoot) {
  const pkgJson = path.join(projectRoot, 'package.json');
  if (fs.existsSync(pkgJson)) {
    try {
      const req = createRequire(pkgJson);
      const resolved = req.resolve('javascript-obfuscator');
      const mod = await import(pathToFileURL(resolved).href);
      return mod.default ?? mod;
    } catch {
      // Fall through to ambient import
    }
  }
  const mod = await import('javascript-obfuscator');
  return mod.default ?? mod;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseMagicBytes(value) {
  if (!value) return DEFAULT_VAULT_MAGIC;
  if (Array.isArray(value) && value.length === 4) return value.map((b) => b & 0xff);
  const s = String(value);
  if (s.length !== 4) {
    throw new Error(`Vault magic must be exactly 4 ASCII characters (got "${s}")`);
  }
  return [
    s.charCodeAt(0) & 0xff,
    s.charCodeAt(1) & 0xff,
    s.charCodeAt(2) & 0xff,
    s.charCodeAt(3) & 0xff,
  ];
}

function normalizeDomainLockList(domains) {
  if (!domains) return [];
  const list = Array.isArray(domains) ? domains : String(domains).split(',');
  return list
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
    .map((d) => (d.startsWith('.') ? d : `.${d}`));
}

export async function protectRelease(rawOptions = {}) {
  const projectRoot = path.resolve(rawOptions.projectRoot ?? process.cwd());
  const configPath = path.join(projectRoot, 'zhuda.config.json');
  const fileCfg = fs.existsSync(configPath)
    ? (JSON.parse(fs.readFileSync(configPath, 'utf8')).protect ?? {})
    : {};

  const inDir = path.resolve(projectRoot, rawOptions.inDir ?? fileCfg.inDir ?? 'dist/web');
  const outDir = path.resolve(
    projectRoot,
    rawOptions.outDir ?? fileCfg.outDir ?? 'dist/release-obf',
  );
  const presetName = rawOptions.preset ?? fileCfg.preset ?? 'safe';
  if (!OBFUSCATION_PRESETS[presetName]) {
    throw new Error(`Unknown obfuscation preset "${presetName}" (expected: safe | balanced)`);
  }

  const magic = parseMagicBytes(rawOptions.magic ?? fileCfg.magic);
  const secretKey = parseUint32(
    rawOptions.secretKey ?? fileCfg.secretKey,
    DEFAULT_VAULT_SECRET_KEY,
  );
  const ownerMark = parseUint32(
    rawOptions.ownerMark ?? fileCfg.ownerMark,
    DEFAULT_VAULT_OWNER_MARK,
  );
  const extensionMap = {
    ...DEFAULT_EXTENSION_MAP,
    ...(fileCfg.extensionMap ?? {}),
    ...(rawOptions.extensionMap ?? {}),
  };
  const domainLocks = normalizeDomainLockList(rawOptions.domains ?? fileCfg.domains);
  const copyright =
    rawOptions.copyright ??
    fileCfg.copyright ??
    (domainLocks[0]
      ? `© ${new Date().getFullYear()} ${domainLocks[0].replace(/^\./, '')} — All Rights Reserved`
      : 'All Rights Reserved');
  const wmNodeName = rawOptions.wmNodeName ?? fileCfg.wmNodeName ?? DEFAULT_WM_NODE_NAME;
  const wmTranslation = rawOptions.wmTranslation ?? fileCfg.wmTranslation ?? DEFAULT_WM_TRANSLATION;
  const stripAudioMeta = rawOptions.stripAudioMeta ?? fileCfg.stripAudioMeta ?? true;
  const obfuscate = rawOptions.obfuscate ?? fileCfg.obfuscate ?? true;
  const title = rawOptions.title ?? fileCfg.title ?? '';
  const entryJs = rawOptions.entryJs ?? fileCfg.entryJs ?? 'app.js';
  const guardOffToken =
    rawOptions.guardOffToken ?? fileCfg.guardOffToken ?? '__ZHUDA_RELEASE_PROTECT_OFF__';
  const guardOnToken =
    rawOptions.guardOnToken ?? fileCfg.guardOnToken ?? '__ZHUDA_RELEASE_PROTECT_ON__';
  const requireGuardToken = rawOptions.requireGuardToken ?? fileCfg.requireGuardToken ?? true;
  const stripGlobals = rawOptions.stripGlobals ?? fileCfg.stripGlobals ?? {};
  const extraReserved = rawOptions.reservedNames ?? fileCfg.reservedNames ?? [];
  const dryRun = Boolean(rawOptions.dryRun);
  const ffmpegBin = rawOptions.ffmpegBin ?? resolveFfmpegBin();

  const srcEntryPath = path.join(inDir, entryJs);
  if (!fs.existsSync(srcEntryPath)) {
    throw new Error(`Missing ${srcEntryPath} — run \`npm run build\` first.`);
  }

  const cipherOpts = { magic, secretKey, ownerMark };
  const wmOpts = { nodeName: wmNodeName, translation: wmTranslation, copyright };

  if (dryRun) {
    let glbCount = 0;
    let audioCount = 0;
    let passCount = 0;
    const scan = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name.endsWith('.map')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) scan(p);
        else {
          const ext = path.extname(e.name).toLowerCase();
          if (ext === '.glb' && extensionMap[ext]) glbCount++;
          else if (ext === '.mp3' && extensionMap[ext]) audioCount++;
          else passCount++;
        }
      }
    };
    scan(inDir);
    return {
      dryRun: true,
      inDir,
      outDir,
      preset: presetName,
      obfuscate,
      domainLocks,
      stripAudioMeta,
      extensionMap,
      planned: { glbCount, audioCount, passCount },
    };
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const stats = { encryptedGlbs: 0, encryptedAudio: 0, encryptedOther: 0, copiedFiles: 0 };
  const copyAndVault = (src, dst, relPrefix = '') => {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.map')) continue;
      const sPath = path.join(src, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const dPath = path.join(dst, entry.name);
        fs.mkdirSync(dPath, { recursive: true });
        copyAndVault(sPath, dPath, rel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const dstExt = extensionMap[ext];
        if (dstExt) {
          const dstName = entry.name.slice(0, entry.name.length - ext.length) + dstExt;
          const hash = crypto.createHash('sha256').update(`ZVAULT:${secretKey}:${rel}`).digest();
          const salt = hash.readUInt32LE(0);
          let payload;
          if (ext === '.glb') {
            const plain = new Uint8Array(fs.readFileSync(sPath));
            const sigTag = hash.subarray(0, 8).toString('hex');
            payload = injectGlbForensicWatermark(plain, sigTag, wmOpts);
            stats.encryptedGlbs++;
          } else if (ext === '.mp3' && stripAudioMeta) {
            payload = stripMp3MetadataLossless(sPath, ffmpegBin);
            stats.encryptedAudio++;
          } else {
            payload = new Uint8Array(fs.readFileSync(sPath));
            if (ext === '.mp3') stats.encryptedAudio++;
            else stats.encryptedOther++;
          }
          const enc = encryptAssetBytes(payload, salt, cipherOpts);
          fs.writeFileSync(path.join(dst, dstName), enc);
        } else {
          fs.copyFileSync(sPath, path.join(dst, entry.name));
          stats.copiedFiles++;
        }
      }
    }
  };
  copyAndVault(inDir, outDir);

  // Rewrite `payload-manifest.json` references using the exact configured extensionMap
  const manifestPath = path.join(outDir, 'payload-manifest.json');
  if (fs.existsSync(manifestPath)) {
    let mText = fs.readFileSync(manifestPath, 'utf8');
    for (const [srcExt, dstExt] of Object.entries(extensionMap)) {
      mText = mText.replace(new RegExp(`${escapeRegExp(srcExt)}"`, 'gi'), `${dstExt}"`);
    }
    fs.writeFileSync(manifestPath, mText, 'utf8');
  }

  // Flip release protection token & optionally strip configured debug hooks
  const outEntryPath = path.join(outDir, entryJs);
  const rawCode = fs.readFileSync(outEntryPath, 'utf8');
  if (requireGuardToken && !rawCode.includes(guardOffToken)) {
    throw new Error(`Missing guard token "${guardOffToken}" in ${entryJs}`);
  }
  let armedCode = rawCode.replaceAll(guardOffToken, guardOnToken);
  for (const [fromGlobal, toGlobal] of Object.entries(stripGlobals)) {
    armedCode = armedCode.replaceAll(fromGlobal, toGlobal);
  }

  let finalJs = armedCode;
  let obfMs = 0;
  if (obfuscate) {
    const t0 = Date.now();
    const JavaScriptObfuscator = await loadObfuscator(projectRoot);
    const presetCfg = OBFUSCATION_PRESETS[presetName];
    const obfOpts = {
      ...presetCfg,
      reservedNames: [...DEFAULT_RESERVED_NAMES, ...extraReserved],
      ...(domainLocks.length > 0
        ? { domainLock: domainLocks, domainLockRedirectUrl: 'about:blank' }
        : {}),
    };
    finalJs = JavaScriptObfuscator.obfuscate(armedCode, obfOpts).getObfuscatedCode();
    obfMs = Date.now() - t0;
  }
  fs.writeFileSync(outEntryPath, finalJs, 'utf8');

  // Safely minify index.html without touching inline <script> blocks
  const htmlPath = path.join(outDir, 'index.html');
  if (fs.existsSync(htmlPath)) {
    const rawHtml = fs.readFileSync(htmlPath, 'utf8');
    fs.writeFileSync(htmlPath, minifyHtmlSafely(rawHtml, title), 'utf8');
  }

  // Final security & hygiene audit
  const encryptedExts = new Set(Object.keys(extensionMap).map((e) => e.toLowerCase()));
  let totalBytes = 0;
  let fileCount = 0;
  let hiddenFound = 0;
  let mapFound = 0;
  const plaintextLeaks = [];
  const audit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) hiddenFound++;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) audit(p);
      else {
        fileCount++;
        totalBytes += fs.statSync(p).size;
        const ext = path.extname(e.name).toLowerCase();
        if (ext === '.map') mapFound++;
        if (encryptedExts.has(ext)) plaintextLeaks.push(path.relative(outDir, p));
      }
    }
  };
  audit(outDir);

  const lowerJs = finalJs.toLowerCase();
  const domainLeaks = obfuscate
    ? domainLocks
        .map((d) => d.replace(/^\./, '').split('.')[0])
        .filter((stem) => stem.length >= 4 && lowerJs.includes(stem))
    : [];

  const auditSummary = {
    files: fileCount,
    totalBytes,
    hiddenFound,
    mapFound,
    plaintextAssetLeaks: plaintextLeaks,
    domainLeaks,
    obfMs,
    jsBytes: Buffer.byteLength(finalJs, 'utf8'),
    ...stats,
  };

  if (hiddenFound > 0 || mapFound > 0 || plaintextLeaks.length > 0 || domainLeaks.length > 0) {
    const err = new Error(
      `Release audit failed: hidden=${hiddenFound}, map=${mapFound}, plaintextAssets=[${plaintextLeaks.join(', ')}], domainLeaks=[${domainLeaks.join(', ')}]`,
    );
    err.audit = auditSummary;
    throw err;
  }

  return auditSummary;
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--in') out.inDir = argv[++i];
    else if (a === '--out') out.outDir = argv[++i];
    else if (a === '--domain' || a === '--domains') out.domains = argv[++i];
    else if (a === '--key') out.secretKey = argv[++i];
    else if (a === '--owner') out.ownerMark = argv[++i];
    else if (a === '--magic') out.magic = argv[++i];
    else if (a === '--preset') out.preset = argv[++i];
    else if (a === '--title') out.title = argv[++i];
    else if (a === '--entry') out.entryJs = argv[++i];
    else if (a === '--copyright') out.copyright = argv[++i];
    else if (a === '--no-obfuscate') out.obfuscate = false;
    else if (a === '--no-strip-audio-meta') out.stripAudioMeta = false;
    else if (a === '--no-require-guard-token') out.requireGuardToken = false;
    else if (a === '--dry-run') out.dryRun = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return out;
}

const USAGE = `Usage: zhuda-laya-protect [options]

Options:
  --in <dir>               Source built directory (default: dist/web)
  --out <dir>              Protected release output (default: dist/release-obf)
  --domain <a.com,b.com>   Production domainLock suffixes (enforced in release JS)
  --key <uint32|0xhex>     Per-project vault cipher key
  --owner <4char|0xhex>    Per-project 4-byte creator ownership mark
  --magic <4char>          4-byte binary header magic (default: ZDM3)
  --preset <safe|balanced> JS obfuscation preset (default: safe)
  --title <text>           Override HTML <title>
  --entry <file>           Entry JS bundle filename (default: app.js)
  --copyright <text>       glTF asset.copyright string
  --no-strip-audio-meta    Skip lossless ffmpeg MP3 metadata stripping
  --no-obfuscate           Encrypt assets only (skip JS obfuscation)
  --no-require-guard-token Allow bundles without __ZHUDA_RELEASE_PROTECT_OFF__
  --dry-run                Report planned file counts without writing output
  -h, --help               Show this help message`;

if (cliMain(import.meta.url, USAGE)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const res = await protectRelease(args);
    if (res.dryRun) {
      console.log(
        `[zhuda-laya-protect] DRY RUN: glb=${res.planned.glbCount}, audio=${res.planned.audioCount}, copied=${res.planned.passCount}, preset=${res.preset}, obfuscate=${res.obfuscate}`,
      );
    } else {
      console.log(
        `[zhuda-laya-protect] OK: files=${res.files}, glb->zmesh=${res.encryptedGlbs}, audio->zfx=${res.encryptedAudio}, copied=${res.copiedFiles}, js=${(res.jsBytes / 1024).toFixed(1)} KB (${(res.obfMs / 1000).toFixed(2)}s), total=${(res.totalBytes / 1024 / 1024).toFixed(2)} MB`,
      );
    }
  } catch (err) {
    console.error(
      `[zhuda-laya-protect] ERROR: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
