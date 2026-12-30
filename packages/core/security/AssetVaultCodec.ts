/**
 * Pure Web/Node binary vault codec, glTF-2.0 forensic watermark helpers, and
 * XOR host-suffix encoding utilities for `zhuda-laya-engine`.
 *
 * Design notes:
 * - Zero DOM, zero Node-only APIs, zero Laya imports -> runs identically in
 *   browser bundles, WebWorkers, Node CLI tools, and unit tests.
 * - Intentionally does NOT inspect `[native code]` or freeze browser prototypes,
 *   avoiding false-positive black screens caused by Chrome extensions, audio
 *   boosters, ad blockers, or mobile WebViews.
 * - Threat model: blocks casual asset scraping, hotlinking, and site-cloning
 *   while embedding a forensic ownership watermark for takedown/DMCA evidence.
 */

export const DEFAULT_VAULT_MAGIC = [0x5a, 0x44, 0x4d, 0x33] as const; // "ZDM3"
export const VAULT_HEADER_BYTES = 12;
export const DEFAULT_VAULT_SECRET_KEY = 0x7a3d9c51;
export const DEFAULT_VAULT_OWNER_MARK = 0x5a485544; // "ZHUD"
export const DEFAULT_WM_NODE_NAME = 'zhuda_wm_1912';
export const DEFAULT_WM_TRANSLATION = [0.1912, -0.2026, 0.7788] as const;
export const DEFAULT_HOST_XOR_KEY = 0x2b;

export const DEFAULT_EXTENSION_MAP: Readonly<Record<string, string>> = {
  '.glb': '.zmesh',
  '.mp3': '.zfx',
};

export interface VaultCipherOptions {
  /** 4-byte container magic header (default: `ZDM3`). */
  readonly magic?: readonly [number, number, number, number];
  /** Per-project 32-bit unsigned cipher key (override in production!). */
  readonly secretKey?: number;
  /** Per-project 32-bit unsigned creator ownership fingerprint. */
  readonly ownerMark?: number;
}

export interface VaultDecryptOptions extends VaultCipherOptions {
  /** If true, reject plaintext (unencrypted) buffers instead of passing through. */
  readonly rejectPlaintext?: boolean;
}

export interface GlbWatermarkOptions {
  /** Hidden zero-scale node name injected into the glTF-2.0 scene graph. */
  readonly nodeName?: string;
  /** Signature coordinates surviving glTF export/re-import. */
  readonly translation?: readonly [number, number, number];
  /** Legal copyright string written to `asset.copyright`. */
  readonly copyright?: string;
}

export interface GlbWatermarkInfo {
  readonly copyright: string | null;
  readonly nodeFound: boolean;
  readonly sig: string | null;
}

function nextKeystreamWord(state: number): number {
  let x = state | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

function rotl8(v: number, r: number): number {
  const s = r & 7;
  return ((v << s) | (v >>> (8 - s))) & 0xff;
}

function rotr8(v: number, r: number): number {
  const s = r & 7;
  return ((v >>> s) | (v << (8 - s))) & 0xff;
}

/** Deterministic 32-bit FNV-1a salt helper usable in both browser and Node. */
export function deriveAssetSalt(label: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h || 0x19120415;
}

/** Encode a lowercase hostname suffix into an XOR byte list (prevents casual plaintext grep). */
export function encodeHostSuffix(
  hostname: string,
  xorKey = DEFAULT_HOST_XOR_KEY,
): readonly number[] {
  const normalized = hostname.trim().toLowerCase();
  const out: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    out.push((normalized.charCodeAt(i) ^ xorKey) & 0xff);
  }
  return out;
}

/** Decode an XOR-encoded hostname suffix produced by `encodeHostSuffix`. */
export function decodeHostSuffix(bytes: readonly number[], xorKey = DEFAULT_HOST_XOR_KEY): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ^ xorKey);
  }
  return out;
}

/** Strict hostname matcher: accepts exact domain or true subdomain (`sub.domain`), rejects lookalikes. */
export function matchesOfficialHost(hostname: string, allowedSuffixes: readonly string[]): boolean {
  const h = (hostname || '').trim().toLowerCase();
  if (!h) return false;
  for (const raw of allowedSuffixes) {
    const suffix = raw.trim().toLowerCase().replace(/^\.+/, '');
    if (!suffix) continue;
    if (h === suffix || h.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/** Returns true if `bytes` starts with the configured 4-byte vault magic header. */
export function isEncryptedAssetBytes(
  bytes: Uint8Array,
  magic: readonly [number, number, number, number] = DEFAULT_VAULT_MAGIC,
): boolean {
  return (
    bytes.byteLength >= VAULT_HEADER_BYTES &&
    bytes[0] === magic[0] &&
    bytes[1] === magic[1] &&
    bytes[2] === magic[2] &&
    bytes[3] === magic[3]
  );
}

/** Encrypt raw asset bytes (`.glb`, `.mp3`, `.wav`, `.json`, etc.) into a binary vault container. */
export function encryptAssetBytes(
  plain: Uint8Array,
  salt = 0x19120415,
  opts: VaultCipherOptions = {},
): Uint8Array {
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

/** Decrypt a binary vault container purely in memory back into exact original bytes. */
export function decryptAssetBytes(input: Uint8Array, opts: VaultDecryptOptions = {}): Uint8Array {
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

/**
 * Injects a glTF-2.0-compliant invisible forensic ownership watermark into a `.glb` binary:
 * - Writes copyright notice into `asset.copyright`
 * - Adds a hidden zero-scale node (0 triangles, 0 draw calls) carrying exact signature
 *   coordinates and `extras.zhuda_sig` that survives Blender re-export.
 */
export function injectGlbForensicWatermark(
  plainGlb: Uint8Array,
  signatureTag: string,
  opts: GlbWatermarkOptions = {},
): Uint8Array {
  if (plainGlb.byteLength < 20) return plainGlb;
  const dv = new DataView(plainGlb.buffer, plainGlb.byteOffset, plainGlb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return plainGlb; // "glTF"
  const jsonChunkLen = dv.getUint32(12, true);
  const jsonChunkType = dv.getUint32(16, true);
  if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > plainGlb.byteLength) return plainGlb;

  const nodeName = opts.nodeName ?? DEFAULT_WM_NODE_NAME;
  const translation = opts.translation ?? DEFAULT_WM_TRANSLATION;
  const copyright = opts.copyright ?? 'All Rights Reserved';

  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();
  const doc = JSON.parse(decoder.decode(plainGlb.subarray(20, 20 + jsonChunkLen))) as {
    asset?: Record<string, unknown>;
    nodes?: Record<string, unknown>[];
    scenes?: { nodes?: number[] }[];
    scene?: number;
  };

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

  const rawJson = encoder.encode(JSON.stringify(doc));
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

/** Extract forensic ownership watermark details from any GLB binary. */
export function extractGlbForensicWatermark(
  glbBytes: Uint8Array,
  opts: Pick<GlbWatermarkOptions, 'nodeName' | 'translation'> = {},
): GlbWatermarkInfo {
  if (glbBytes.byteLength < 20) return { copyright: null, nodeFound: false, sig: null };
  const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return { copyright: null, nodeFound: false, sig: null };
  const jsonLen = dv.getUint32(12, true);
  if (20 + jsonLen > glbBytes.byteLength) return { copyright: null, nodeFound: false, sig: null };

  const nodeName = opts.nodeName ?? DEFAULT_WM_NODE_NAME;
  const translation = opts.translation ?? DEFAULT_WM_TRANSLATION;

  const doc = JSON.parse(new TextDecoder('utf-8').decode(glbBytes.subarray(20, 20 + jsonLen))) as {
    asset?: { copyright?: string };
    nodes?: { name?: string; translation?: number[]; extras?: { zhuda_sig?: string } }[];
  };
  const wmNode = (doc.nodes ?? []).find(
    (n) =>
      n.name === nodeName ||
      (Array.isArray(n.translation) &&
        Math.abs((n.translation[0] ?? 0) - translation[0]) < 1e-4 &&
        Math.abs((n.translation[1] ?? 0) - translation[1]) < 1e-4 &&
        Math.abs((n.translation[2] ?? 0) - translation[2]) < 1e-4),
  );
  return {
    copyright: doc.asset?.copyright ?? null,
    nodeFound: Boolean(wmNode),
    sig: wmNode?.extras?.zhuda_sig ?? null,
  };
}
