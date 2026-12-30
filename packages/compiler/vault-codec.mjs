/**
 * Zero-dependency ESM binary vault codec & glTF-2.0 forensic watermark helper
 * for `zhuda-laya-engine` compiler CLI (`packages/compiler/zhuda-protect.mjs`).
 *
 * Kept strictly bit-for-bit identical to `packages/core/security/AssetVaultCodec.ts`
 * (enforced by `tests/asset-vault.test.mjs`).
 */

export const DEFAULT_VAULT_MAGIC = Object.freeze([0x5a, 0x44, 0x4d, 0x33]); // "ZDM3"
export const VAULT_HEADER_BYTES = 12;
export const DEFAULT_VAULT_SECRET_KEY = 0x7a3d9c51;
export const DEFAULT_VAULT_OWNER_MARK = 0x5a485544; // "ZHUD"
export const DEFAULT_WM_NODE_NAME = 'zhuda_wm_1912';
export const DEFAULT_WM_TRANSLATION = Object.freeze([0.1912, -0.2026, 0.7788]);

export const DEFAULT_EXTENSION_MAP = Object.freeze({
  '.glb': '.zmesh',
  '.mp3': '.zfx',
});

function nextKeystreamWord(state) {
  let x = state | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

function rotl8(v, r) {
  const s = r & 7;
  return ((v << s) | (v >>> (8 - s))) & 0xff;
}

function rotr8(v, r) {
  const s = r & 7;
  return ((v >>> s) | (v << (8 - s))) & 0xff;
}

export function parseUint32(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback >>> 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value >>> 0;
  const s = String(value).trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return Number.parseInt(s, 16) >>> 0;
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10) >>> 0;
  if (s.length === 4) {
    return (
      ((s.charCodeAt(0) << 24) |
        (s.charCodeAt(1) << 16) |
        (s.charCodeAt(2) << 8) |
        s.charCodeAt(3)) >>>
      0
    );
  }
  throw new Error(`Invalid uint32 vault parameter: ${value}`);
}

export function isEncryptedAssetBytes(bytes, magic = DEFAULT_VAULT_MAGIC) {
  return (
    bytes.byteLength >= VAULT_HEADER_BYTES &&
    bytes[0] === magic[0] &&
    bytes[1] === magic[1] &&
    bytes[2] === magic[2] &&
    bytes[3] === magic[3]
  );
}

export function encryptAssetBytes(plain, salt = 0x19120415, opts = {}) {
  const magic = opts.magic ?? DEFAULT_VAULT_MAGIC;
  const secretKey = (opts.secretKey ?? DEFAULT_VAULT_SECRET_KEY) >>> 0;
  const ownerMark = (opts.ownerMark ?? DEFAULT_VAULT_OWNER_MARK) >>> 0;
  const s = salt >>> 0 || 0x19120415;

  const out = new Uint8Array(VAULT_HEADER_BYTES + plain.byteLength);
  out[0] = magic[0];
  out[1] = magic[1];
  out[2] = magic[2];
  out[3] = magic[3];
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(4, s, true);
  dv.setUint32(8, (ownerMark ^ s) >>> 0, true);

  let ks = (s ^ secretKey) >>> 0 || 0x9e3779b9;
  let word = 0;
  for (let i = 0; i < plain.byteLength; i++) {
    const lane = i & 3;
    if (lane === 0) {
      ks = nextKeystreamWord(ks);
      word = ks;
    }
    const mask = (word >>> (lane * 8)) & 0xff;
    const rot = (i + s) & 7;
    out[VAULT_HEADER_BYTES + i] = rotl8(plain[i] ^ mask, rot);
  }
  return out;
}

export function decryptAssetBytes(input, opts = {}) {
  const magic = opts.magic ?? DEFAULT_VAULT_MAGIC;
  const secretKey = (opts.secretKey ?? DEFAULT_VAULT_SECRET_KEY) >>> 0;
  const ownerMark = (opts.ownerMark ?? DEFAULT_VAULT_OWNER_MARK) >>> 0;

  if (!isEncryptedAssetBytes(input, magic)) {
    if (opts.rejectPlaintext) {
      throw new Error('Unencrypted asset rejected by vault policy');
    }
    return input;
  }
  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const s = dv.getUint32(4, true);
  const mark = (dv.getUint32(8, true) ^ s) >>> 0;
  if (mark !== ownerMark) {
    throw new Error('Corrupted asset container');
  }

  const len = input.byteLength - VAULT_HEADER_BYTES;
  const out = new Uint8Array(len);
  let ks = (s ^ secretKey) >>> 0 || 0x9e3779b9;
  let word = 0;
  for (let i = 0; i < len; i++) {
    const lane = i & 3;
    if (lane === 0) {
      ks = nextKeystreamWord(ks);
      word = ks;
    }
    const mask = (word >>> (lane * 8)) & 0xff;
    const rot = (i + s) & 7;
    out[i] = rotr8(input[VAULT_HEADER_BYTES + i], rot) ^ mask;
  }
  return out;
}

export function injectGlbForensicWatermark(plainGlb, signatureTag, opts = {}) {
  if (plainGlb.byteLength < 20) return plainGlb;
  const dv = new DataView(plainGlb.buffer, plainGlb.byteOffset, plainGlb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return plainGlb;
  const jsonChunkLen = dv.getUint32(12, true);
  const jsonChunkType = dv.getUint32(16, true);
  if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > plainGlb.byteLength) return plainGlb;

  const nodeName = opts.nodeName ?? DEFAULT_WM_NODE_NAME;
  const translation = opts.translation ?? DEFAULT_WM_TRANSLATION;
  const copyright = opts.copyright ?? 'All Rights Reserved';

  const doc = JSON.parse(Buffer.from(plainGlb.subarray(20, 20 + jsonChunkLen)).toString('utf8'));
  doc.asset = {
    ...(doc.asset ?? { version: '2.0' }),
    copyright,
  };
  if (!Array.isArray(doc.nodes)) doc.nodes = [];
  const wmIdx = doc.nodes.length;
  doc.nodes.push({
    name: nodeName,
    translation: [...translation],
    scale: [0, 0, 0],
    extras: { zhuda_sig: signatureTag },
  });
  if (Array.isArray(doc.scenes) && doc.scenes.length > 0) {
    const sIdx = typeof doc.scene === 'number' && doc.scenes[doc.scene] ? doc.scene : 0;
    const sc = doc.scenes[sIdx];
    if (!Array.isArray(sc.nodes)) sc.nodes = [];
    sc.nodes.push(wmIdx);
  }

  const rawJson = Buffer.from(JSON.stringify(doc), 'utf8');
  const paddedJsonLen = (rawJson.byteLength + 3) & ~3;
  const binTail = plainGlb.subarray(20 + jsonChunkLen);
  const totalLen = 20 + paddedJsonLen + binTail.byteLength;

  const out = new Uint8Array(totalLen);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, 0x46546c67, true);
  outDv.setUint32(4, dv.getUint32(4, true), true);
  outDv.setUint32(8, totalLen, true);
  outDv.setUint32(12, paddedJsonLen, true);
  outDv.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  for (let i = rawJson.byteLength; i < paddedJsonLen; i++) out[20 + i] = 0x20;
  out.set(binTail, 20 + paddedJsonLen);
  return out;
}

/**
 * Safely minify HTML without touching inline `<script>` bodies (prevents corrupting
 * regex literals, strings containing `> <`, or single-line `//` JS comments).
 */
export function minifyHtmlSafely(rawHtml, title) {
  const preserved = [];
  let html = rawHtml.replace(/<(script|pre|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
    const token = `__ZHUDA_HTML_KEEP_${preserved.length}__`;
    preserved.push(m);
    return token;
  });

  if (title) {
    html = html.replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`);
  }
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style>([\s\S]*?)<\/style>/gi, (_, css) => {
      const minCss = css
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s*([{}:;,>])\s*/g, '$1')
        .replace(/;}/g, '}')
        .trim();
      return `<style>${minCss}</style>`;
    })
    .replace(/>\s+</g, '><')
    .trim();

  for (let i = 0; i < preserved.length; i++) {
    html = html.replace(`__ZHUDA_HTML_KEEP_${i}__`, preserved[i]);
  }
  return html;
}
