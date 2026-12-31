/**
 * Pure Web/Node binary vault codec (v3 legacy `ZDM3` + v4 hardened split-chunk ARX),
 * glTF-2.0 forensic watermark helpers, and XOR host-suffix encoding utilities for
 * `zhuda-laya-engine`.
 *
 * Design notes:
 * - Zero DOM, zero Node-only APIs, zero Laya imports -> runs identically in
 *   browser bundles, WebWorkers, Node CLI tools, and unit tests.
 * - Intentionally does NOT inspect `[native code]` or freeze browser prototypes,
 *   avoiding false-positive black screens caused by Chrome extensions, audio
 *   boosters, ad blockers, or mobile WebViews.
 * - Vault v4 layers:
 *   1. Per-build random 128-bit master key (`K0..K3`), random 4-byte container magic,
 *      and random 4-byte owner mark (`zhuda-laya-protect --vault v4`).
 *   2. Nonlinear 4-word ChaCha-style ARX quarter-round stream cipher.
 *   3. 3-factor key derivation binding every file to
 *      `(buildMasterKey, perFileSalt, canonicalAssetPathHash, liveRootDomainHash)`.
 *   4. Keyed 32-bit integrity MAC authenticating header, metadata, and ciphertext.
 *   5. Split-chunk glTF container (`packSplitGltfV4`/`unpackSplitGltfV4`) stripping
 *      the 20-byte `glTF` header & chunk headers and shuffling 4KB BIN pages.
 *   6. Opaque hashed filenames (`v/<12hex>.bin`) with zero manifest table in `app.js`.
 * - Threat model: blocks casual scraping, hotlinking, site-cloning, and simple
 *   runtime `.glb` buffer interception while embedding forensic ownership metadata
 *   for takedown/DMCA evidence. No client-only browser scheme is 100% unbreakable.
 */

export const DEFAULT_VAULT_MAGIC = [0x5a, 0x44, 0x4d, 0x33] as const; // "ZDM3"
export const VAULT_HEADER_BYTES = 12;
export const DEFAULT_VAULT_SECRET_KEY = 0x7a3d9c51;
export const DEFAULT_VAULT_OWNER_MARK = 0x5a485544; // "ZHUD"
export const DEFAULT_WM_NODE_NAME = 'zhuda_wm_1912';
export const DEFAULT_WM_TRANSLATION = [0.1912, -0.2026, 0.7788] as const;
export const DEFAULT_HOST_XOR_KEY = 0x2b;

export const VAULT_RAW_HEADER_BYTES = 16;
export const VAULT_SPLIT_HEADER_BYTES = 24;
export const SPLIT_PAGE_BYTES = 4096;

export interface VaultKeySet {
  readonly magic: readonly [number, number, number, number];
  readonly ownerMark: number;
  readonly masterKey: readonly [number, number, number, number];
}

export interface VaultBindContext {
  readonly keys?: VaultKeySet;
  readonly assetId?: string;
  readonly hostRoot?: string;
  readonly salt?: number;
}

export interface UnpackedSplitGltf {
  readonly doc: Record<string, unknown>;
  readonly binBuf: ArrayBuffer;
}

/**
 * Local dev/test default Vault v4 keys ONLY.
 * Production builds via `zhuda-laya-protect --vault v4` generate fresh random
 * 128-bit keys, magic bytes, and owner marks per build and scrub these literals.
 */
export const DEFAULT_VAULT_V4_KEYS: VaultKeySet = Object.freeze({
  magic: Object.freeze([0x5a, 0x44, 0x4d, 0x34]) as readonly [number, number, number, number],
  ownerMark: 0x5a485544,
  masterKey: Object.freeze([0x31c7b845, 0x2b9e41f7, 0xc4816a29, 0x91f05d63]) as readonly [
    number,
    number,
    number,
    number,
  ],
});

const KIND_RAW = 0x11a5c3e7;
const KIND_SPLIT = 0x22b6d4f8;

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

function rotl32(x: number, r: number): number {
  return ((x << r) | (x >>> (32 - r))) >>> 0;
}

/** Deterministic 32-bit FNV-1a hash (byte-masked) used for v4 path/host binding. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic 32-bit FNV-1a salt helper usable in both browser and Node (v3 compat). */
export function deriveAssetSalt(label: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h || 0x19120415;
}

/**
 * Extracts the registrable 2-label root domain for host-bound key derivation:
 * - `"game.example.com"` -> `"example.com"`
 * - `"example.com"` -> `"example.com"`
 * - `"localhost"` -> `"localhost"`
 * - `"evil-example.com"` -> `"evil-example.com"`
 */
export function extractRootDomain(hostname: string): string {
  const h = (hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h) return '';
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return h;
  return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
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

/** Returns true if `bytes` starts with the configured 4-byte v3 vault magic header. */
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

/** Encrypt raw asset bytes into a v3 (`ZDM3`) binary vault container. */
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

/** Decrypt a v3 (`ZDM3`) binary vault container purely in memory back into exact original bytes. */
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

/** Nonlinear 4-word ChaCha-style ARX quarter-round block generator (16 bytes/block). */
function arxMix4(
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  counter: number,
  out4: Uint32Array,
): void {
  let a = (s0 + counter) >>> 0;
  let b = (s1 ^ Math.imul(counter ^ 0x61707865, 0x9e3779b1)) >>> 0;
  let c = (s2 + 0x85ebca6b) >>> 0;
  let d = (s3 ^ 0xc2b2ae35) >>> 0;

  for (let r = 0; r < 4; r++) {
    a = (a + b) >>> 0;
    d = rotl32(d ^ a, 16);
    c = (c + d) >>> 0;
    b = rotl32(b ^ c, 12);
    a = (a + b) >>> 0;
    d = rotl32(d ^ a, 8);
    c = (c + d) >>> 0;
    b = rotl32(b ^ c, 7);
    const tmp = b;
    b = c;
    c = d;
    d = tmp;
  }

  out4[0] = (a + s0) >>> 0;
  out4[1] = (b + s1) >>> 0;
  out4[2] = (c + s2) >>> 0;
  out4[3] = (d + s3) >>> 0;
}

function deriveStreamState(
  keys: VaultKeySet,
  salt: number,
  pathHash: number,
  hostHash: number,
  domainSep: number,
): readonly [number, number, number, number] {
  const [k0, k1, k2, k3] = keys.masterKey;
  const seed = new Uint32Array(4);
  arxMix4(
    (k0 ^ salt) >>> 0,
    (k1 ^ pathHash) >>> 0,
    (k2 ^ hostHash) >>> 0,
    (k3 ^ domainSep ^ keys.ownerMark) >>> 0,
    (salt + domainSep) >>> 0,
    seed,
  );
  return [seed[0], seed[1], seed[2], seed[3]];
}

function arxXorInPlace(
  buf: Uint8Array,
  state: readonly [number, number, number, number],
  offset = 0,
  length = buf.byteLength - offset,
): void {
  const [s0, s1, s2, s3] = state;
  const block = new Uint32Array(4);
  let ctr = 1;
  let pos = offset;
  const end = offset + length;

  while (pos < end) {
    arxMix4(s0, s1, s2, s3, ctr++, block);
    const remain = end - pos;
    const take = remain < 16 ? remain : 16;
    for (let j = 0; j < take; j++) {
      const w = block[j >>> 2];
      const shift = (j & 3) << 3;
      buf[pos + j] ^= (w >>> shift) & 0xff;
    }
    pos += take;
  }
}

function computeVaultMac(
  keys: VaultKeySet,
  salt: number,
  pathHash: number,
  hostHash: number,
  kindTag: number,
  meta0: number,
  meta1: number,
  payload: Uint8Array,
  payloadOffset: number,
  payloadLen: number,
): number {
  const st = deriveStreamState(keys, salt, pathHash, hostHash, kindTag ^ 0x7f4a7c15);
  let h0 = (st[0] ^ meta0) >>> 0;
  let h1 = (st[1] ^ meta1) >>> 0;
  let h2 = (st[2] ^ payloadLen) >>> 0;
  let h3 = (st[3] ^ keys.ownerMark) >>> 0;

  const end = payloadOffset + payloadLen;
  let i = payloadOffset;
  while (i + 4 <= end) {
    const w =
      (payload[i] | (payload[i + 1] << 8) | (payload[i + 2] << 16) | (payload[i + 3] << 24)) >>> 0;
    h0 = (Math.imul(h0 ^ w, 0x9e3779b1) + h1) >>> 0;
    h1 = rotl32(h1 ^ h0, 13);
    h2 = (h2 + w) >>> 0;
    i += 4;
  }
  if (i < end) {
    let tail = 0;
    for (let k = 0; i + k < end; k++) {
      tail |= payload[i + k] << (k * 8);
    }
    h0 = (Math.imul(h0 ^ (tail >>> 0), 0x85ebca6b) + h2) >>> 0;
  }

  const fin = new Uint32Array(4);
  arxMix4(h0, h1, h2, h3, payloadLen ^ 0x243f6a88, fin);
  return (fin[0] ^ fin[1] ^ fin[2] ^ fin[3]) >>> 0;
}

/**
 * Computes a deterministic, opaque release filename (`<dirPrefix>/<12-hex>.bin`) from
 * `(masterKey, normalizedAssetId, hostRoot)` with zero lookup table in `app.js`.
 */
export function computeOpaqueAssetRelPath(
  normalizedId: string,
  hostRoot: string,
  keys: VaultKeySet = DEFAULT_VAULT_V4_KEYS,
  dirPrefix = 'v',
): string {
  const cleanId = normalizedId.replace(/^\/+/, '');
  const cleanDir = dirPrefix.replace(/^\/+|\/+$/g, '') || 'v';
  const pathHash = fnv1a32(cleanId);
  const pathHash2 = fnv1a32(`zhuda-p2:${cleanId}:${cleanId.length}`);
  const hostHash = fnv1a32(extractRootDomain(hostRoot));
  const out = new Uint32Array(4);
  arxMix4(
    (keys.masterKey[0] ^ pathHash) >>> 0,
    (keys.masterKey[1] ^ pathHash2) >>> 0,
    (keys.masterKey[2] ^ hostHash) >>> 0,
    (keys.masterKey[3] ^ keys.ownerMark) >>> 0,
    cleanId.length ^ 0x517cc1b7,
    out,
  );
  const hexA = ((out[0] ^ out[2]) >>> 0).toString(16).padStart(8, '0');
  const hexB = (((out[1] ^ out[3]) >>> 0) & 0xffff).toString(16).padStart(4, '0');
  return `${cleanDir}/${hexA}${hexB}.bin`;
}

/** Returns true if `bytes` starts with the configured 4-byte Vault v4 magic header. */
export function hasVaultMagic(
  bytes: Uint8Array,
  keys: VaultKeySet = DEFAULT_VAULT_V4_KEYS,
): boolean {
  const m = keys.magic;
  return (
    bytes.byteLength >= VAULT_RAW_HEADER_BYTES &&
    bytes[0] === m[0] &&
    bytes[1] === m[1] &&
    bytes[2] === m[2] &&
    bytes[3] === m[3]
  );
}

/** Encrypt a raw binary asset (e.g. stripped `.mp3` SFX) into a Vault v4 authenticated container. */
export function encryptRawAssetV4(plain: Uint8Array, ctx: VaultBindContext = {}): Uint8Array {
  const keys = ctx.keys ?? DEFAULT_VAULT_V4_KEYS;
  const s = (ctx.salt ?? 0x19120415) >>> 0 || 0x19120415;
  const pathHash = fnv1a32(ctx.assetId ?? '');
  const hostHash = fnv1a32(extractRootDomain(ctx.hostRoot ?? ''));

  const out = new Uint8Array(VAULT_RAW_HEADER_BYTES + plain.byteLength);
  out[0] = keys.magic[0];
  out[1] = keys.magic[1];
  out[2] = keys.magic[2];
  out[3] = keys.magic[3];
  out.set(plain, VAULT_RAW_HEADER_BYTES);

  const state = deriveStreamState(keys, s, pathHash, hostHash, KIND_RAW);
  arxXorInPlace(out, state, VAULT_RAW_HEADER_BYTES, plain.byteLength);

  const ownerTag = (keys.ownerMark ^ s ^ pathHash ^ hostHash ^ KIND_RAW) >>> 0;
  const mac = computeVaultMac(
    keys,
    s,
    pathHash,
    hostHash,
    KIND_RAW,
    ownerTag,
    plain.byteLength,
    out,
    VAULT_RAW_HEADER_BYTES,
    plain.byteLength,
  );

  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(4, s, true);
  dv.setUint32(8, ownerTag, true);
  dv.setUint32(12, mac, true);
  return out;
}

/** Decrypt & authenticate a Vault v4 raw binary container strictly bound to `(keys, assetId, hostRoot)`. */
export function decryptRawAssetV4(input: Uint8Array, ctx: VaultBindContext = {}): Uint8Array {
  const keys = ctx.keys ?? DEFAULT_VAULT_V4_KEYS;
  if (!hasVaultMagic(input, keys)) {
    throw new Error('Corrupted asset container');
  }
  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const s = dv.getUint32(4, true);
  const ownerTag = dv.getUint32(8, true);
  const storedMac = dv.getUint32(12, true);
  const pathHash = fnv1a32(ctx.assetId ?? '');
  const hostHash = fnv1a32(extractRootDomain(ctx.hostRoot ?? ''));

  const expectedOwnerTag = (keys.ownerMark ^ s ^ pathHash ^ hostHash ^ KIND_RAW) >>> 0;
  if (ownerTag !== expectedOwnerTag) {
    throw new Error('Corrupted asset container');
  }

  const len = input.byteLength - VAULT_RAW_HEADER_BYTES;
  const actualMac = computeVaultMac(
    keys,
    s,
    pathHash,
    hostHash,
    KIND_RAW,
    ownerTag,
    len,
    input,
    VAULT_RAW_HEADER_BYTES,
    len,
  );
  if (actualMac !== storedMac) {
    throw new Error('Corrupted asset container');
  }

  const out = new Uint8Array(len);
  out.set(input.subarray(VAULT_RAW_HEADER_BYTES));
  const state = deriveStreamState(keys, s, pathHash, hostHash, KIND_RAW);
  arxXorInPlace(out, state, 0, len);
  return out;
}

/** Deterministic Fisher-Yates permutation of `count` pages seeded by ARX(keys, salt, path, host). */
function buildPagePermutation(
  pageCount: number,
  keys: VaultKeySet,
  salt: number,
  pathHash: number,
  hostHash: number,
): Uint32Array {
  const perm = new Uint32Array(pageCount);
  for (let i = 0; i < pageCount; i++) perm[i] = i;
  if (pageCount <= 1) return perm;

  const st = deriveStreamState(keys, salt, pathHash, hostHash, 0x55aa33cc);
  const block = new Uint32Array(4);
  let ctr = 1;
  let lane = 4;
  for (let i = pageCount - 1; i > 0; i--) {
    if (lane >= 4) {
      arxMix4(st[0], st[1], st[2], st[3], ctr++, block);
      lane = 0;
    }
    const j = block[lane++] % (i + 1);
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  return perm;
}

/**
 * Dismantles a `.glb` into a Split-Chunk Vault v4 container:
 * - Strips the 20-byte `glTF` header & `JSON`/`BIN` chunk headers completely.
 * - Shuffles full 4KB pages of the BIN buffer with a keyed Fisher-Yates permutation.
 * - Encrypts JSON and shuffled BIN under separate domain-separated 128-bit ARX streams.
 * - Authenticates header + masked lengths + both encrypted chunks with a keyed 32-bit MAC.
 */
export function packSplitGltfV4(plainGlb: Uint8Array, ctx: VaultBindContext = {}): Uint8Array {
  if (plainGlb.byteLength < 28) {
    throw new Error('Invalid GLB source');
  }
  const dvIn = new DataView(plainGlb.buffer, plainGlb.byteOffset, plainGlb.byteLength);
  if (dvIn.getUint32(0, true) !== 0x46546c67) {
    throw new Error('Source is not a binary glTF (.glb)');
  }
  const jsonChunkLen = dvIn.getUint32(12, true);
  const jsonChunkType = dvIn.getUint32(16, true);
  if (jsonChunkType !== 0x4e4f534a || 20 + jsonChunkLen > plainGlb.byteLength) {
    throw new Error('Malformed GLB JSON chunk');
  }

  let trimmedJsonLen = jsonChunkLen;
  while (trimmedJsonLen > 0 && plainGlb[20 + trimmedJsonLen - 1] === 0x20) {
    trimmedJsonLen--;
  }
  const jsonSlice = plainGlb.subarray(20, 20 + trimmedJsonLen);

  let binSlice: Uint8Array = new Uint8Array(0);
  const binHeaderPos = 20 + jsonChunkLen;
  if (binHeaderPos + 8 <= plainGlb.byteLength) {
    const binChunkLen = dvIn.getUint32(binHeaderPos, true);
    const binChunkType = dvIn.getUint32(binHeaderPos + 4, true);
    if (binChunkType !== 0x004e4942 || binHeaderPos + 8 + binChunkLen > plainGlb.byteLength) {
      throw new Error('Malformed GLB BIN chunk');
    }
    binSlice = plainGlb.subarray(binHeaderPos + 8, binHeaderPos + 8 + binChunkLen);
  }

  const keys = ctx.keys ?? DEFAULT_VAULT_V4_KEYS;
  const s = (ctx.salt ?? 0x19120415) >>> 0 || 0x19120415;
  const pathHash = fnv1a32(ctx.assetId ?? '');
  const hostHash = fnv1a32(extractRootDomain(ctx.hostRoot ?? ''));

  const jsonLen = jsonSlice.byteLength;
  const binLen = binSlice.byteLength;
  const out = new Uint8Array(VAULT_SPLIT_HEADER_BYTES + jsonLen + binLen);
  out[0] = keys.magic[0];
  out[1] = keys.magic[1];
  out[2] = keys.magic[2];
  out[3] = keys.magic[3];

  out.set(jsonSlice, VAULT_SPLIT_HEADER_BYTES);
  const jsonState = deriveStreamState(keys, s, pathHash, hostHash, KIND_SPLIT ^ 0x2a71);
  arxXorInPlace(out, jsonState, VAULT_SPLIT_HEADER_BYTES, jsonLen);

  const binOutStart = VAULT_SPLIT_HEADER_BYTES + jsonLen;
  const fullPages = Math.floor(binLen / SPLIT_PAGE_BYTES);
  const tailOffset = fullPages * SPLIT_PAGE_BYTES;
  if (fullPages > 0) {
    const perm = buildPagePermutation(fullPages, keys, s, pathHash, hostHash);
    for (let dstIdx = 0; dstIdx < fullPages; dstIdx++) {
      const srcIdx = perm[dstIdx];
      const srcOff = srcIdx * SPLIT_PAGE_BYTES;
      out.set(
        binSlice.subarray(srcOff, srcOff + SPLIT_PAGE_BYTES),
        binOutStart + dstIdx * SPLIT_PAGE_BYTES,
      );
    }
  }
  if (tailOffset < binLen) {
    out.set(binSlice.subarray(tailOffset), binOutStart + tailOffset);
  }
  const binState = deriveStreamState(keys, s, pathHash, hostHash, KIND_SPLIT ^ 0x3b82);
  arxXorInPlace(out, binState, binOutStart, binLen);

  const metaMask = new Uint32Array(4);
  arxMix4(
    (keys.masterKey[0] ^ s) >>> 0,
    (keys.masterKey[1] ^ pathHash) >>> 0,
    (keys.masterKey[2] ^ hostHash) >>> 0,
    (keys.masterKey[3] ^ KIND_SPLIT) >>> 0,
    0x6c8e9cf5,
    metaMask,
  );
  const maskedJsonLen = (jsonLen ^ metaMask[0]) >>> 0;
  const maskedBinLen = (binLen ^ metaMask[1]) >>> 0;
  const ownerTag = (keys.ownerMark ^ s ^ pathHash ^ hostHash ^ KIND_SPLIT) >>> 0;
  const mac = computeVaultMac(
    keys,
    s,
    pathHash,
    hostHash,
    KIND_SPLIT,
    maskedJsonLen,
    maskedBinLen,
    out,
    VAULT_SPLIT_HEADER_BYTES,
    jsonLen + binLen,
  );

  const dvOut = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dvOut.setUint32(4, s, true);
  dvOut.setUint32(8, ownerTag, true);
  dvOut.setUint32(12, mac, true);
  dvOut.setUint32(16, maskedJsonLen, true);
  dvOut.setUint32(20, maskedBinLen, true);
  return out;
}

/**
 * Authenticates and unpacks a Split-Chunk Vault v4 model container directly into
 * `{ doc, binBuf }` without constructing a contiguous `.glb` in memory.
 * Zeroes intermediate plaintext buffers before returning.
 */
export function unpackSplitGltfV4(
  input: Uint8Array,
  ctx: VaultBindContext = {},
): UnpackedSplitGltf {
  const keys = ctx.keys ?? DEFAULT_VAULT_V4_KEYS;
  if (input.byteLength < VAULT_SPLIT_HEADER_BYTES || !hasVaultMagic(input, keys)) {
    throw new Error('Corrupted split model container');
  }
  const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const s = dv.getUint32(4, true);
  const ownerTag = dv.getUint32(8, true);
  const storedMac = dv.getUint32(12, true);
  const maskedJsonLen = dv.getUint32(16, true);
  const maskedBinLen = dv.getUint32(20, true);

  const pathHash = fnv1a32(ctx.assetId ?? '');
  const hostHash = fnv1a32(extractRootDomain(ctx.hostRoot ?? ''));
  const expectedOwnerTag = (keys.ownerMark ^ s ^ pathHash ^ hostHash ^ KIND_SPLIT) >>> 0;
  if (ownerTag !== expectedOwnerTag) {
    throw new Error('Corrupted split model container');
  }

  const metaMask = new Uint32Array(4);
  arxMix4(
    (keys.masterKey[0] ^ s) >>> 0,
    (keys.masterKey[1] ^ pathHash) >>> 0,
    (keys.masterKey[2] ^ hostHash) >>> 0,
    (keys.masterKey[3] ^ KIND_SPLIT) >>> 0,
    0x6c8e9cf5,
    metaMask,
  );
  const jsonLen = (maskedJsonLen ^ metaMask[0]) >>> 0;
  const binLen = (maskedBinLen ^ metaMask[1]) >>> 0;
  if (VAULT_SPLIT_HEADER_BYTES + jsonLen + binLen !== input.byteLength) {
    throw new Error('Corrupted split model container');
  }

  const actualMac = computeVaultMac(
    keys,
    s,
    pathHash,
    hostHash,
    KIND_SPLIT,
    maskedJsonLen,
    maskedBinLen,
    input,
    VAULT_SPLIT_HEADER_BYTES,
    jsonLen + binLen,
  );
  if (actualMac !== storedMac) {
    throw new Error('Corrupted split model container');
  }

  const jsonBuf = new Uint8Array(jsonLen);
  jsonBuf.set(input.subarray(VAULT_SPLIT_HEADER_BYTES, VAULT_SPLIT_HEADER_BYTES + jsonLen));
  let doc: Record<string, unknown>;
  try {
    const jsonState = deriveStreamState(keys, s, pathHash, hostHash, KIND_SPLIT ^ 0x2a71);
    arxXorInPlace(jsonBuf, jsonState, 0, jsonLen);
    doc = JSON.parse(new TextDecoder('utf-8').decode(jsonBuf)) as Record<string, unknown>;
  } finally {
    jsonBuf.fill(0);
  }

  const binStart = VAULT_SPLIT_HEADER_BYTES + jsonLen;
  const binBuf = new ArrayBuffer(binLen);
  const binView = new Uint8Array(binBuf);
  if (binLen > 0) {
    const tmpBin = new Uint8Array(binLen);
    tmpBin.set(input.subarray(binStart, binStart + binLen));
    try {
      const binState = deriveStreamState(keys, s, pathHash, hostHash, KIND_SPLIT ^ 0x3b82);
      arxXorInPlace(tmpBin, binState, 0, binLen);
      const fullPages = Math.floor(binLen / SPLIT_PAGE_BYTES);
      const tailOffset = fullPages * SPLIT_PAGE_BYTES;
      if (fullPages > 0) {
        const perm = buildPagePermutation(fullPages, keys, s, pathHash, hostHash);
        for (let dstIdx = 0; dstIdx < fullPages; dstIdx++) {
          const origIdx = perm[dstIdx];
          const srcOff = dstIdx * SPLIT_PAGE_BYTES;
          binView.set(
            tmpBin.subarray(srcOff, srcOff + SPLIT_PAGE_BYTES),
            origIdx * SPLIT_PAGE_BYTES,
          );
        }
      }
      if (tailOffset < binLen) {
        binView.set(tmpBin.subarray(tailOffset), tailOffset);
      }
    } finally {
      tmpBin.fill(0);
    }
  }

  return { doc, binBuf };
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

/** Extract forensic ownership watermark details from a parsed glTF JSON document. */
export function extractDocForensicWatermark(
  doc: {
    asset?: { copyright?: string };
    nodes?: { name?: string; translation?: number[]; extras?: { zhuda_sig?: string } }[];
  },
  opts: Pick<GlbWatermarkOptions, 'nodeName' | 'translation'> = {},
): GlbWatermarkInfo {
  const nodeName = opts.nodeName ?? DEFAULT_WM_NODE_NAME;
  const translation = opts.translation ?? DEFAULT_WM_TRANSLATION;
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
  const doc = JSON.parse(new TextDecoder('utf-8').decode(glbBytes.subarray(20, 20 + jsonLen))) as {
    asset?: { copyright?: string };
    nodes?: { name?: string; translation?: number[]; extras?: { zhuda_sig?: string } }[];
  };
  return extractDocForensicWatermark(doc, opts);
}
