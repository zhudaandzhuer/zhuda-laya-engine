// Generated from TypeScript source; run npm run types:generate.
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
export declare const DEFAULT_VAULT_MAGIC: readonly [90, 68, 77, 51];
export declare const VAULT_HEADER_BYTES = 12;
export declare const DEFAULT_VAULT_SECRET_KEY = 2050858065;
export declare const DEFAULT_VAULT_OWNER_MARK = 1514689860;
export declare const DEFAULT_WM_NODE_NAME = "zhuda_wm_1912";
export declare const DEFAULT_WM_TRANSLATION: readonly [0.1912, -0.2026, 0.7788];
export declare const DEFAULT_HOST_XOR_KEY = 43;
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
/** Deterministic 32-bit FNV-1a salt helper usable in both browser and Node. */
export declare function deriveAssetSalt(label: string): number;
/** Encode a lowercase hostname suffix into an XOR byte list (prevents casual plaintext grep). */
export declare function encodeHostSuffix(hostname: string, xorKey?: number): readonly number[];
/** Decode an XOR-encoded hostname suffix produced by `encodeHostSuffix`. */
export declare function decodeHostSuffix(bytes: readonly number[], xorKey?: number): string;
/** Strict hostname matcher: accepts exact domain or true subdomain (`sub.domain`), rejects lookalikes. */
export declare function matchesOfficialHost(hostname: string, allowedSuffixes: readonly string[]): boolean;
/** Returns true if `bytes` starts with the configured 4-byte vault magic header. */
export declare function isEncryptedAssetBytes(bytes: Uint8Array, magic?: readonly [number, number, number, number]): boolean;
/** Encrypt raw asset bytes (`.glb`, `.mp3`, `.wav`, `.json`, etc.) into a binary vault container. */
export declare function encryptAssetBytes(plain: Uint8Array, salt?: number, opts?: VaultCipherOptions): Uint8Array;
/** Decrypt a binary vault container purely in memory back into exact original bytes. */
export declare function decryptAssetBytes(input: Uint8Array, opts?: VaultDecryptOptions): Uint8Array;
/**
 * Injects a glTF-2.0-compliant invisible forensic ownership watermark into a `.glb` binary:
 * - Writes copyright notice into `asset.copyright`
 * - Adds a hidden zero-scale node (0 triangles, 0 draw calls) carrying exact signature
 *   coordinates and `extras.zhuda_sig` that survives Blender re-export.
 */
export declare function injectGlbForensicWatermark(plainGlb: Uint8Array, signatureTag: string, opts?: GlbWatermarkOptions): Uint8Array;
/** Extract forensic ownership watermark details from any GLB binary. */
export declare function extractGlbForensicWatermark(glbBytes: Uint8Array, opts?: Pick<GlbWatermarkOptions, 'nodeName' | 'translation'>): GlbWatermarkInfo;
