// Generated from TypeScript source; run npm run types:generate.
import { type AssetLoadOptions, type AssetManifest, type AssetProvider, type LoadedAssetBytes } from '../runtime3d/AssetProvider.js';
import type { PrefabModelsDefinition } from '../prefabs/PrefabLibrary.js';
import { type VaultDecryptOptions, type VaultKeySet } from './AssetVaultCodec.js';
export interface ReleaseGuardOptions {
    /** Guard token flipped by `zhuda-laya-protect` during release build. */
    readonly token: string;
    /** Expected active token string (split into parts in caller so grep can't spot it easily). */
    readonly activeToken: string;
    /** Official hostnames / root domains allowed in release mode (e.g. `['example.com']`). */
    readonly allowedSuffixes: readonly string[];
}
export interface ReleaseGuard {
    isReleaseProtected(): boolean;
    isOfficialHost(hostname: string): boolean;
    isUnauthorizedRuntime(): boolean;
    setTestOverride(next: boolean | null): void;
}
/**
 * Create a project-scoped release & domain guard (no global mutable state shared across games!).
 */
export declare function createReleaseGuard(opts: ReleaseGuardOptions): ReleaseGuard;
/**
 * String-based split-key placeholders replaced per build by `zhuda-laya-protect --vault v4`.
 * Storing shares as strings prevents bundlers from constant-folding keys before injection.
 */
export interface VaultKeyTokens {
    readonly magicHex: string;
    readonly ownerHex: string;
    readonly k0aHex: string;
    readonly k0bHex: string;
    readonly k1aHex: string;
    readonly k1bHex: string;
    readonly k2aHex: string;
    readonly k2bHex: string;
    readonly k3aHex: string;
    readonly k3bHex: string;
}
/** Reassemble a `VaultKeySet` from build-injected XOR-split hex string tokens. */
export declare function resolveVaultKeyTokens(tokens: VaultKeyTokens): VaultKeySet;
export type VaultByteTransport = (url: string, id: string, maxBytes: number, options: AssetLoadOptions) => Promise<Uint8Array>;
export interface VaultAssetProviderOptions {
    readonly baseUrl: string;
    /** True only in release builds; when false delegates cleanly to `DirectoryAssetProvider`. */
    readonly enabled: boolean;
    /** Vault container format version (`'v3'` default for backward compat; `'v4'` recommended). */
    readonly vaultVersion?: 'v3' | 'v4';
    /** Extension rewrite table used in v3 release mode (default: `{ '.glb': '.zmesh', '.mp3': '.zfx' }`). */
    readonly extensionMap?: Readonly<Record<string, string>>;
    /** Per-project v3 decryption key / owner mark / magic override. */
    readonly cipher?: VaultDecryptOptions;
    /** Per-project v4 128-bit key set (default: dev-only `DEFAULT_VAULT_V4_KEYS`). */
    readonly keySet?: VaultKeySet;
    /** Live root domain or resolver used for v4 host-bound key derivation. */
    readonly hostRoot?: string | (() => string);
    /** Relative folder for v4 opaque hashed assets (default: `'v'` -> `v/<12hex>.bin`). */
    readonly opaqueDirPrefix?: string;
    /** Zero raw XHR buffers immediately after decode and expose `release()` zeroing (default: true in v4). */
    readonly zeroPlaintextOnRelease?: boolean;
    readonly timeoutMs?: number;
    readonly maxBytes?: number;
    readonly maxRetries?: number;
    readonly retryDelayMs?: number;
    /** Optional custom binary fetcher (used by tests or custom hosts; defaults to browser XHR arraybuffer). */
    readonly transport?: VaultByteTransport;
    readonly onAssetEvent?: (ev: {
        readonly id: string;
        readonly phase: 'start' | 'done' | 'retry';
        readonly loadedBytes?: number;
        readonly totalBytes?: number;
    }) => void;
}
/**
 * Browser-safe `AssetProvider` supporting both:
 * - Vault v3 (`.glb` -> `.zmesh`, `.mp3` -> `.zfx`) legacy compatibility
 * - Vault v4 (opaque `v/<12hex>.bin`, host+path-bound 128-bit ARX cipher + MAC, buffer zeroing)
 *
 * Pure in-memory decryption — never mutates `window.Response`, `Blob`, `Object.freeze`,
 * or native prototypes so Chrome extensions and mobile WebViews always load cleanly.
 */
export declare class VaultAssetProvider implements AssetProvider {
    readonly name: string;
    private readonly baseUrl;
    private readonly enabled;
    private readonly vaultVersion;
    private readonly extensionMap;
    private readonly cipher?;
    private readonly keySet;
    private readonly hostRootOpt?;
    private readonly opaqueDirPrefix;
    private readonly zeroPlaintextOnRelease;
    private readonly timeoutMs;
    private readonly maxBytes;
    private readonly maxRetries;
    private readonly retryDelayMs;
    private readonly customTransport?;
    readonly onAssetEvent?: VaultAssetProviderOptions['onAssetEvent'];
    private readonly devFallback;
    private readonly activeAborts;
    private disposed;
    constructor(options: VaultAssetProviderOptions);
    /** Resolved Vault v4 key set (used by `VaultPrefabLibrary` so keys live in one place). */
    getVaultKeySet(): VaultKeySet;
    /** Resolved root domain fed into Vault v4 key derivation and opaque path hashing. */
    resolveHostRoot(): string;
    getManifest(signal?: AbortSignal): Promise<AssetManifest>;
    /**
     * Downloads raw encrypted bytes for a logical asset ID using the opaque v4 hashed path
     * (`<opaqueDirPrefix>/<12hex>.bin`) with automatic retry, abort, and disposal support.
     */
    fetchEncryptedOpaqueBytes(value: string, options?: AssetLoadOptions): Promise<Uint8Array>;
    private fetchWithRetry;
    load(value: string, options?: AssetLoadOptions): Promise<LoadedAssetBytes>;
    private sleepAbortable;
    private xhrArrayBuffer;
    dispose(): void;
}
export interface VaultPrefabInstance {
    readonly id: string;
    readonly state: string;
    readonly kind: 'models';
    readonly root: Laya.Sprite3D;
    applyState(nextState: string): void;
    dispose(): void;
}
export interface VaultPrefabLibraryOptions {
    readonly provider: VaultAssetProvider;
    readonly definitions: readonly PrefabModelsDefinition[];
    /** Anisotropic texture filtering level applied to mipmapped model textures (default: 4). */
    readonly anisotropy?: number;
}
/**
 * Split-Chunk Vault v4 3D Prefab Library:
 * - Downloads opaque `<opaqueDir>/<12hex>.bin` split-chunk model containers via `VaultAssetProvider`.
 * - Unpacks `{ doc, binBuf }` directly into `Laya.glTFResource` WITHOUT ever assembling
 *   a contiguous `.glb` `ArrayBuffer` and WITHOUT ever calling `_parseglb()` or `_parse()`.
 * - Transparently resolves `EXT_texture_webp` embedded WebP textures.
 * - Immediately zeroes `rawBytes`, texture picture slices, `binBuf`, `resource._buffers`, and
 *   `resource._data` once GPU meshes/textures/animations are constructed.
 */
export declare class VaultPrefabLibrary {
    private readonly provider;
    private readonly definitions;
    private readonly templates;
    private readonly resources;
    private readonly anisotropy;
    private disposed;
    constructor(options: VaultPrefabLibraryOptions);
    private loadModelTemplate;
    instantiate(id: string, options?: {
        readonly parent?: Laya.Node;
        readonly state?: string;
        readonly signal?: AbortSignal;
    }): Promise<VaultPrefabInstance>;
    dispose(): void;
}
export interface AntiPiracyWatermarkOptions {
    readonly elementId?: string;
    readonly message: string;
    readonly repeat?: number;
}
/** Optional repeating non-blocking overlay watermark for unauthorized mirror hosts. */
export declare function ensureAntiPiracyWatermark(container: HTMLElement, opts: AntiPiracyWatermarkOptions): void;
