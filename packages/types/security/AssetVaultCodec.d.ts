// Generated from TypeScript source; run npm run types:generate.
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
export declare const DEFAULT_VAULT_MAGIC: readonly [90, 68, 77, 51];
export declare const VAULT_HEADER_BYTES = 12;
export declare const DEFAULT_VAULT_SECRET_KEY = 2050858065;
export declare const DEFAULT_VAULT_OWNER_MARK = 1514689860;
export declare const DEFAULT_WM_NODE_NAME = "zhuda_wm_1912";
export declare const DEFAULT_WM_TRANSLATION: readonly [0.1912, -0.2026, 0.7788];
export declare const DEFAULT_HOST_XOR_KEY = 43;
export declare const VAULT_RAW_HEADER_BYTES = 16;
export declare const VAULT_SPLIT_HEADER_BYTES = 24;
export declare const SPLIT_PAGE_BYTES = 4096;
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
export declare const DEFAULT_VAULT_V4_KEYS: VaultKeySet;
export declare const DEFAULT_EXTENSION_MAP: Readonly<Record<string, string>>;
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
/** Deterministic 32-bit FNV-1a hash (byte-masked) used for v4 path/host binding. */
export declare function fnv1a32(text: string): number;
/** Deterministic 32-bit FNV-1a salt helper usable in both browser and Node (v3 compat). */
export declare function deriveAssetSalt(label: string): number;
/**
 * Extracts the registrable 2-label root domain for host-bound key derivation:
 * - `"game.example.com"` -> `"example.com"`
 * - `"example.com"` -> `"example.com"`
 * - `"localhost"` -> `"localhost"`
 * - `"evil-example.com"` -> `"evil-example.com"`
 */
export declare function extractRootDomain(hostname: string): string;
/** Encode a lowercase hostname suffix into an XOR byte list (prevents casual plaintext grep). */
export declare function encodeHostSuffix(hostname: string, xorKey?: number): readonly number[];
/** Decode an XOR-encoded hostname suffix produced by `encodeHostSuffix`. */
export declare function decodeHostSuffix(bytes: readonly number[], xorKey?: number): string;
/** Strict hostname matcher: accepts exact domain or true subdomain (`sub.domain`), rejects lookalikes. */
export declare function matchesOfficialHost(hostname: string, allowedSuffixes: readonly string[]): boolean;
/** Returns true if `bytes` starts with the configured 4-byte v3 vault magic header. */
export declare function isEncryptedAssetBytes(bytes: Uint8Array, magic?: readonly [number, number, number, number]): boolean;
/** Encrypt raw asset bytes into a v3 (`ZDM3`) binary vault container. */
export declare function encryptAssetBytes(plain: Uint8Array, salt?: number, opts?: VaultCipherOptions): Uint8Array;
/** Decrypt a v3 (`ZDM3`) binary vault container purely in memory back into exact original bytes. */
export declare function decryptAssetBytes(input: Uint8Array, opts?: VaultDecryptOptions): Uint8Array;
/**
 * Computes a deterministic, opaque release filename (`<dirPrefix>/<12-hex>.bin`) from
 * `(masterKey, normalizedAssetId, hostRoot)` with zero lookup table in `app.js`.
 */
export declare function computeOpaqueAssetRelPath(normalizedId: string, hostRoot: string, keys?: VaultKeySet, dirPrefix?: string): string;
/** Returns true if `bytes` starts with the configured 4-byte Vault v4 magic header. */
export declare function hasVaultMagic(bytes: Uint8Array, keys?: VaultKeySet): boolean;
/** Encrypt a raw binary asset (e.g. stripped `.mp3` SFX) into a Vault v4 authenticated container. */
export declare function encryptRawAssetV4(plain: Uint8Array, ctx?: VaultBindContext): Uint8Array;
/** Decrypt & authenticate a Vault v4 raw binary container strictly bound to `(keys, assetId, hostRoot)`. */
export declare function decryptRawAssetV4(input: Uint8Array, ctx?: VaultBindContext): Uint8Array;
/**
 * Dismantles a `.glb` into a Split-Chunk Vault v4 container:
 * - Strips the 20-byte `glTF` header & `JSON`/`BIN` chunk headers completely.
 * - Shuffles full 4KB pages of the BIN buffer with a keyed Fisher-Yates permutation.
 * - Encrypts JSON and shuffled BIN under separate domain-separated 128-bit ARX streams.
 * - Authenticates header + masked lengths + both encrypted chunks with a keyed 32-bit MAC.
 */
export declare function packSplitGltfV4(plainGlb: Uint8Array, ctx?: VaultBindContext): Uint8Array;
/**
 * Authenticates and unpacks a Split-Chunk Vault v4 model container directly into
 * `{ doc, binBuf }` without constructing a contiguous `.glb` in memory.
 * Zeroes intermediate plaintext buffers before returning.
 */
export declare function unpackSplitGltfV4(input: Uint8Array, ctx?: VaultBindContext): UnpackedSplitGltf;
/**
 * Injects a glTF-2.0-compliant invisible forensic ownership watermark into a `.glb` binary:
 * - Writes copyright notice into `asset.copyright`
 * - Adds a hidden zero-scale node (0 triangles, 0 draw calls) carrying exact signature
 *   coordinates and `extras.zhuda_sig` that survives Blender re-export.
 */
export declare function injectGlbForensicWatermark(plainGlb: Uint8Array, signatureTag: string, opts?: GlbWatermarkOptions): Uint8Array;
/** Extract forensic ownership watermark details from a parsed glTF JSON document. */
export declare function extractDocForensicWatermark(doc: {
    asset?: {
        copyright?: string;
    };
    nodes?: {
        name?: string;
        translation?: number[];
        extras?: {
            zhuda_sig?: string;
        };
    }[];
}, opts?: Pick<GlbWatermarkOptions, 'nodeName' | 'translation'>): GlbWatermarkInfo;
/** Extract forensic ownership watermark details from any GLB binary. */
export declare function extractGlbForensicWatermark(glbBytes: Uint8Array, opts?: Pick<GlbWatermarkOptions, 'nodeName' | 'translation'>): GlbWatermarkInfo;
