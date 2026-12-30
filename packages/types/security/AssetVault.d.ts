// Generated from TypeScript source; run npm run types:generate.
import { type AssetLoadOptions, type AssetManifest, type AssetProvider, type LoadedAssetBytes } from '../runtime3d/AssetProvider.js';
import { type VaultDecryptOptions } from './AssetVaultCodec.js';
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
export type VaultByteTransport = (url: string, id: string, maxBytes: number, options: AssetLoadOptions) => Promise<Uint8Array>;
export interface VaultAssetProviderOptions {
    readonly baseUrl: string;
    /** True only in release builds; when false delegates cleanly to `DirectoryAssetProvider`. */
    readonly enabled: boolean;
    /** Extension rewrite table used in release mode (default: `{ '.glb': '.zmesh', '.mp3': '.zfx' }`). */
    readonly extensionMap?: Readonly<Record<string, string>>;
    /** Per-project decryption key / owner mark / magic override. */
    readonly cipher?: VaultDecryptOptions;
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
 * Browser-safe `AssetProvider` supporting encrypted binary asset containers
 * (e.g. `.glb` -> `.zmesh`, `.mp3` -> `.zfx`) with automatic retry, cancellation,
 * disposal cleanup, and live download progress.
 *
 * Pure in-memory decryption — never mutates `window.Response`, `Blob`, `Object.freeze`,
 * or native prototypes so Chrome extensions and mobile WebViews always load cleanly.
 */
export declare class VaultAssetProvider implements AssetProvider {
    readonly name = "vault-directory";
    private readonly baseUrl;
    private readonly enabled;
    private readonly extensionMap;
    private readonly cipher?;
    private readonly timeoutMs;
    private readonly maxBytes;
    private readonly maxRetries;
    private readonly retryDelayMs;
    private readonly customTransport?;
    private readonly onAssetEvent?;
    private readonly devFallback;
    private readonly activeAborts;
    private disposed;
    constructor(options: VaultAssetProviderOptions);
    getManifest(signal?: AbortSignal): Promise<AssetManifest>;
    load(value: string, options?: AssetLoadOptions): Promise<LoadedAssetBytes>;
    private sleepAbortable;
    private xhrArrayBuffer;
    dispose(): void;
}
export interface AntiPiracyWatermarkOptions {
    readonly elementId?: string;
    readonly message: string;
    readonly repeat?: number;
}
/** Optional repeating non-blocking overlay watermark for unauthorized mirror hosts. */
export declare function ensureAntiPiracyWatermark(container: HTMLElement, opts: AntiPiracyWatermarkOptions): void;
