import {
  AssetProviderError,
  DirectoryAssetProvider,
  normalizeAssetId,
  type AssetLoadOptions,
  type AssetManifest,
  type AssetProvider,
  type LoadedAssetBytes,
} from '../runtime3d/AssetProvider.ts';
import type { PrefabModelsDefinition } from '../prefabs/PrefabLibrary.ts';
import {
  DEFAULT_EXTENSION_MAP,
  DEFAULT_VAULT_V4_KEYS,
  computeOpaqueAssetRelPath,
  decryptAssetBytes,
  decryptRawAssetV4,
  extractRootDomain,
  matchesOfficialHost,
  unpackSplitGltfV4,
  type VaultDecryptOptions,
  type VaultKeySet,
} from './AssetVaultCodec.ts';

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
export function createReleaseGuard(opts: ReleaseGuardOptions): ReleaseGuard {
  let override: boolean | null = null;
  const isReleaseProtected = (): boolean => opts.token === opts.activeToken;
  const isOfficialHost = (hostname: string): boolean =>
    matchesOfficialHost(hostname, opts.allowedSuffixes);

  return {
    isReleaseProtected,
    isOfficialHost,
    isUnauthorizedRuntime(): boolean {
      if (override !== null) return override;
      if (!isReleaseProtected()) return false;
      const host =
        typeof globalThis.location?.hostname === 'string' ? globalThis.location.hostname : '';
      return !isOfficialHost(host);
    },
    setTestOverride(next: boolean | null): void {
      override = next;
    },
  };
}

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

function parseHexToken32(token: string): number {
  const cleaned = token.replace(/^_+|_+$/g, '');
  const hex = cleaned.slice(-8);
  const val = Number.parseInt(hex, 16);
  if (!Number.isFinite(val)) {
    throw new Error(`Invalid hex vault key token: ${token}`);
  }
  return val >>> 0;
}

/** Reassemble a `VaultKeySet` from build-injected XOR-split hex string tokens. */
export function resolveVaultKeyTokens(tokens: VaultKeyTokens): VaultKeySet {
  const m = parseHexToken32(tokens.magicHex);
  const magic: readonly [number, number, number, number] = [
    (m >>> 24) & 0xff,
    (m >>> 16) & 0xff,
    (m >>> 8) & 0xff,
    m & 0xff,
  ];
  const ownerMark = parseHexToken32(tokens.ownerHex);
  const k0 = (parseHexToken32(tokens.k0aHex) ^ parseHexToken32(tokens.k0bHex)) >>> 0;
  const k1 = (parseHexToken32(tokens.k1aHex) ^ parseHexToken32(tokens.k1bHex)) >>> 0;
  const k2 = (parseHexToken32(tokens.k2aHex) ^ parseHexToken32(tokens.k2bHex)) >>> 0;
  const k3 = (parseHexToken32(tokens.k3aHex) ^ parseHexToken32(tokens.k3bHex)) >>> 0;
  return { magic, ownerMark, masterKey: [k0, k1, k2, k3] };
}

export type VaultByteTransport = (
  url: string,
  id: string,
  maxBytes: number,
  options: AssetLoadOptions,
) => Promise<Uint8Array>;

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

function mapReleaseExtension(id: string, extMap: Readonly<Record<string, string>>): string {
  const lower = id.toLowerCase();
  for (const [srcExt, dstExt] of Object.entries(extMap)) {
    const s = srcExt.toLowerCase();
    if (lower.endsWith(s)) {
      return id.slice(0, id.length - s.length) + dstExt;
    }
  }
  return id;
}

/**
 * Browser-safe `AssetProvider` supporting both:
 * - Vault v3 (`.glb` -> `.zmesh`, `.mp3` -> `.zfx`) legacy compatibility
 * - Vault v4 (opaque `v/<12hex>.bin`, host+path-bound 128-bit ARX cipher + MAC, buffer zeroing)
 *
 * Pure in-memory decryption — never mutates `window.Response`, `Blob`, `Object.freeze`,
 * or native prototypes so Chrome extensions and mobile WebViews always load cleanly.
 */
export class VaultAssetProvider implements AssetProvider {
  readonly name: string;
  private readonly baseUrl: URL;
  private readonly enabled: boolean;
  private readonly vaultVersion: 'v3' | 'v4';
  private readonly extensionMap: Readonly<Record<string, string>>;
  private readonly cipher?: VaultDecryptOptions;
  private readonly keySet: VaultKeySet;
  private readonly hostRootOpt?: string | (() => string);
  private readonly opaqueDirPrefix: string;
  private readonly zeroPlaintextOnRelease: boolean;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly customTransport?: VaultByteTransport;
  readonly onAssetEvent?: VaultAssetProviderOptions['onAssetEvent'];
  private readonly devFallback: DirectoryAssetProvider;
  private readonly activeAborts = new Set<() => void>();
  private disposed = false;

  constructor(options: VaultAssetProviderOptions) {
    if (!options?.baseUrl) throw new Error('VaultAssetProvider requires baseUrl');
    this.baseUrl = new URL(options.baseUrl, globalThis.location?.href || 'http://localhost/');
    if (!this.baseUrl.pathname.endsWith('/')) this.baseUrl.pathname += '/';
    this.enabled = options.enabled;
    this.vaultVersion = options.vaultVersion ?? 'v3';
    this.name = this.vaultVersion === 'v4' ? 'vault-directory-v4' : 'vault-directory';
    this.extensionMap = options.extensionMap ?? DEFAULT_EXTENSION_MAP;
    this.cipher = options.cipher;
    this.keySet = options.keySet ?? DEFAULT_VAULT_V4_KEYS;
    this.hostRootOpt = options.hostRoot;
    this.opaqueDirPrefix = options.opaqueDirPrefix ?? 'v';
    this.zeroPlaintextOnRelease = options.zeroPlaintextOnRelease ?? this.vaultVersion === 'v4';
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.maxBytes = options.maxBytes ?? 20_000_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 650);
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Error('timeoutMs must be a positive integer');
    }
    if (!Number.isInteger(this.maxBytes) || this.maxBytes <= 0) {
      throw new Error('maxBytes must be a positive integer');
    }
    this.customTransport = options.transport;
    this.onAssetEvent = options.onAssetEvent;
    this.devFallback = new DirectoryAssetProvider(options);
  }

  /** Resolved Vault v4 key set (used by `VaultPrefabLibrary` so keys live in one place). */
  getVaultKeySet(): VaultKeySet {
    return this.keySet;
  }

  /** Resolved root domain fed into Vault v4 key derivation and opaque path hashing. */
  resolveHostRoot(): string {
    if (typeof this.hostRootOpt === 'function') return extractRootDomain(this.hostRootOpt());
    if (typeof this.hostRootOpt === 'string') return extractRootDomain(this.hostRootOpt);
    const host =
      typeof globalThis.location?.hostname === 'string' ? globalThis.location.hostname : '';
    return extractRootDomain(host);
  }

  async getManifest(signal?: AbortSignal): Promise<AssetManifest> {
    if (this.disposed) throw new AssetProviderError('disposed', 'Asset provider disposed');
    return this.devFallback.getManifest(signal);
  }

  /**
   * Downloads raw encrypted bytes for a logical asset ID using the opaque v4 hashed path
   * (`<opaqueDirPrefix>/<12hex>.bin`) with automatic retry, abort, and disposal support.
   */
  async fetchEncryptedOpaqueBytes(
    value: string,
    options: AssetLoadOptions = {},
  ): Promise<Uint8Array> {
    if (this.disposed) throw new AssetProviderError('disposed', 'Asset provider disposed');
    const id = normalizeAssetId(value);
    if (options.signal?.aborted) {
      throw new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id });
    }
    const hostRoot = this.resolveHostRoot();
    const remoteRel = computeOpaqueAssetRelPath(id, hostRoot, this.keySet, this.opaqueDirPrefix);
    const url = new URL(remoteRel.split('/').map(encodeURIComponent).join('/'), this.baseUrl).href;
    return this.fetchWithRetry(url, id, options);
  }

  private async fetchWithRetry(
    url: string,
    id: string,
    options: AssetLoadOptions,
  ): Promise<Uint8Array> {
    const maxBytes = options.maxBytes ?? this.maxBytes;
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.disposed) {
        throw new AssetProviderError('disposed', 'Asset provider disposed', { id });
      }
      if (attempt > 0) {
        this.onAssetEvent?.({ id, phase: 'retry' });
        await this.sleepAbortable(this.retryDelayMs * attempt, id, options.signal);
      }
      try {
        const rawBytes = this.customTransport
          ? await this.customTransport(url, id, maxBytes, options)
          : await this.xhrArrayBuffer(url, id, maxBytes, options);
        if (this.disposed) {
          throw new AssetProviderError('disposed', 'Asset provider disposed', { id });
        }
        if (options.signal?.aborted) {
          throw new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id });
        }
        if (rawBytes.byteLength > maxBytes) {
          throw new AssetProviderError('too-large', `Asset exceeds ${maxBytes} bytes: ${id}`, {
            id,
          });
        }
        return rawBytes;
      } catch (err) {
        lastError = err;
        const code = err instanceof AssetProviderError ? err.code : '';
        if (
          code === 'aborted' ||
          code === 'disposed' ||
          code === 'too-large' ||
          code === 'integrity'
        ) {
          throw err;
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new AssetProviderError('http', `Failed to load asset: ${id}`, { id });
  }

  async load(value: string, options: AssetLoadOptions = {}): Promise<LoadedAssetBytes> {
    if (this.disposed) throw new AssetProviderError('disposed', 'Asset provider disposed');
    const id = normalizeAssetId(value);
    if (options.signal?.aborted) {
      throw new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id });
    }
    this.onAssetEvent?.({ id, phase: 'start' });

    if (!this.enabled) {
      const res = await this.devFallback.load(value, options);
      if (this.disposed) {
        throw new AssetProviderError('disposed', 'Asset provider disposed', { id });
      }
      this.onAssetEvent?.({
        id,
        phase: 'done',
        loadedBytes: res.bytes.byteLength,
        totalBytes: res.bytes.byteLength,
      });
      return res;
    }

    if (this.vaultVersion === 'v4') {
      const hostRoot = this.resolveHostRoot();
      const rawBytes = await this.fetchEncryptedOpaqueBytes(id, options);
      let plain: Uint8Array;
      try {
        plain = decryptRawAssetV4(rawBytes, { keys: this.keySet, assetId: id, hostRoot });
      } catch (err) {
        throw new AssetProviderError(
          'integrity',
          err instanceof Error ? err.message : `Invalid encrypted asset: ${id}`,
          { id },
        );
      } finally {
        if (this.zeroPlaintextOnRelease) rawBytes.fill(0);
      }
      options.onProgress?.({
        id,
        phase: 'ready',
        loadedBytes: plain.byteLength,
        totalBytes: plain.byteLength,
      });
      this.onAssetEvent?.({
        id,
        phase: 'done',
        loadedBytes: plain.byteLength,
        totalBytes: plain.byteLength,
      });
      return this.zeroPlaintextOnRelease
        ? {
            id,
            bytes: plain,
            release: () => {
              plain.fill(0);
            },
          }
        : { id, bytes: plain };
    }

    const remoteId = mapReleaseExtension(id, this.extensionMap);
    const url = new URL(remoteId.split('/').map(encodeURIComponent).join('/'), this.baseUrl).href;
    const rawBytes = await this.fetchWithRetry(url, id, options);
    let plain: Uint8Array;
    try {
      plain = decryptAssetBytes(rawBytes, this.cipher);
    } catch (err) {
      throw new AssetProviderError(
        'integrity',
        err instanceof Error ? err.message : `Invalid encrypted asset: ${id}`,
        { id },
      );
    }
    options.onProgress?.({
      id,
      phase: 'ready',
      loadedBytes: plain.byteLength,
      totalBytes: plain.byteLength,
    });
    this.onAssetEvent?.({
      id,
      phase: 'done',
      loadedBytes: plain.byteLength,
      totalBytes: plain.byteLength,
    });
    return { id, bytes: plain };
  }

  private sleepAbortable(ms: number, id: string, signal?: AbortSignal): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new AssetProviderError('disposed', 'Asset provider disposed', { id }));
    }
    if (signal?.aborted) {
      return Promise.reject(
        new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id }),
      );
    }
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.activeAborts.delete(onDispose);
      };
      const onAbort = () => {
        cleanup();
        reject(new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id }));
      };
      const onDispose = () => {
        cleanup();
        reject(new AssetProviderError('disposed', 'Asset provider disposed', { id }));
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.activeAborts.add(onDispose);
    });
  }

  private xhrArrayBuffer(
    url: string,
    id: string,
    maxBytes: number,
    options: AssetLoadOptions,
  ): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        reject(new AssetProviderError('disposed', 'Asset provider disposed', { id }));
        return;
      }
      if (options.signal?.aborted) {
        reject(new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id }));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = this.timeoutMs;

      let settled = false;
      const cleanup = () => {
        options.signal?.removeEventListener('abort', onAbort);
        this.activeAborts.delete(onDispose);
      };
      const fail = (err: AssetProviderError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => {
        xhr.abort();
        fail(new AssetProviderError('aborted', `Asset request cancelled: ${id}`, { id }));
      };
      const onDispose = () => {
        xhr.abort();
        fail(new AssetProviderError('disposed', 'Asset provider disposed', { id }));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.activeAborts.add(onDispose);

      xhr.onprogress = (ev) => {
        options.onProgress?.({
          id,
          phase: 'downloading',
          loadedBytes: ev.loaded,
          totalBytes: ev.lengthComputable ? ev.total : undefined,
        });
      };
      xhr.onload = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(
            new AssetProviderError('http', `Asset HTTP ${xhr.status}: ${id}`, {
              id,
              status: xhr.status,
            }),
          );
          return;
        }
        const buf = xhr.response as ArrayBuffer | null;
        if (!buf) {
          reject(new AssetProviderError('integrity', `Empty asset response: ${id}`, { id }));
          return;
        }
        if (buf.byteLength > maxBytes) {
          reject(
            new AssetProviderError('too-large', `Asset exceeds ${maxBytes} bytes: ${id}`, { id }),
          );
          return;
        }
        resolve(new Uint8Array(buf));
      };
      xhr.onerror = () => {
        fail(new AssetProviderError('http', `Network error loading asset: ${id}`, { id }));
      };
      xhr.ontimeout = () => {
        fail(new AssetProviderError('timeout', `Asset request timed out: ${id}`, { id }));
      };
      xhr.onabort = () => {
        fail(
          new AssetProviderError(
            this.disposed ? 'disposed' : 'aborted',
            this.disposed ? 'Asset provider disposed' : `Asset request cancelled: ${id}`,
            { id },
          ),
        );
      };
      xhr.send();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cancel of [...this.activeAborts]) cancel();
    this.activeAborts.clear();
    this.devFallback.dispose();
  }
}

interface InternalGltfResource {
  _data: Record<string, unknown> | null;
  _buffers: Record<number, ArrayBuffer>;
  _extensions: Map<string, unknown>;
  _idCounter: Record<string, number> | null;
  _pendingOps: Promise<unknown>[];
  loadTextures(basePath: string, progress?: unknown): Promise<unknown>;
  importMeshes(): Promise<unknown>;
  importMaterials(): Promise<unknown>;
  loadTextureFromBuffer?: (
    buffer: ArrayBuffer | ArrayBufferView,
    mimeType: string,
    constructParams: unknown,
    propertyParams: unknown,
    progress?: { createCallback?: () => (v: number) => void },
  ) => Promise<unknown>;
  create(): Laya.Sprite3D;
  _addReference(): void;
  destroy(): void;
}

interface InternalLayaRuntime {
  glTFResource?: {
    new (): InternalGltfResource;
    _Extensions?: Record<string, (r: unknown) => unknown>;
  };
  Shader3D?: { getDefineByName?: (name: string) => unknown };
  VertexMesh?: { MESH_COLOR0?: unknown };
  BaseTexture?: new (...args: unknown[]) => unknown;
  RenderTexture?: new (...args: unknown[]) => unknown;
  SkinnedMeshRenderer?: unknown;
  MeshRenderer?: unknown;
  MeshFilter?: unknown;
  Animator?: unknown;
  ILaya?: { loader?: { load?: (...args: unknown[]) => unknown } };
  loader?: { load?: (...args: unknown[]) => unknown };
  Loader?: { TEXTURE2D?: unknown };
}

interface InternalNodeLike {
  meshRenderer?: InternalRendererLike;
  skinnedMeshRenderer?: InternalRendererLike;
  meshFilter?: {
    sharedMesh?: {
      getVertexDeclaration?: () => { getVertexElementByUsage?: (u: unknown) => unknown };
    };
  };
  getComponent?: (c: unknown) => unknown;
  numChildren?: number;
  getChildAt(i: number): Laya.Node;
}

interface InternalRendererLike {
  castShadow?: boolean;
  receiveShadow?: boolean;
  sharedMesh?: {
    getVertexDeclaration?: () => { getVertexElementByUsage?: (u: unknown) => unknown };
  };
  sharedMaterials?: {
    addDefine?: (def: unknown) => void;
    shaderData?: { getData?: () => Record<string, unknown> };
  }[];
}

function getLayaInternal(): InternalLayaRuntime | undefined {
  return (globalThis as unknown as { Laya?: InternalLayaRuntime }).Laya;
}

function sameByteSlice(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function enableLayaVertexColors(root: Laya.Node): void {
  const L = getLayaInternal();
  if (!L) return;
  const define = L.Shader3D?.getDefineByName?.('ENABLEVERTEXCOLOR');
  const usage = L.VertexMesh?.MESH_COLOR0;
  if (!define || usage === undefined) return;
  const seen = new Set<unknown>();
  const walk = (node: Laya.Node): void => {
    const n = node as unknown as InternalNodeLike;
    const renderer =
      n.meshRenderer ??
      n.skinnedMeshRenderer ??
      ((L.SkinnedMeshRenderer && n.getComponent?.(L.SkinnedMeshRenderer)) as
        | InternalRendererLike
        | undefined) ??
      ((L.MeshRenderer && n.getComponent?.(L.MeshRenderer)) as InternalRendererLike | undefined);
    const filter =
      n.meshFilter ??
      ((L.MeshFilter && n.getComponent?.(L.MeshFilter)) as
        | InternalNodeLike['meshFilter']
        | undefined);
    const mesh = renderer?.sharedMesh ?? filter?.sharedMesh;
    if (mesh?.getVertexDeclaration?.()?.getVertexElementByUsage?.(usage)) {
      for (const mat of renderer?.sharedMaterials ?? []) {
        if (mat?.addDefine && !seen.has(mat)) {
          mat.addDefine(define);
          seen.add(mat);
        }
      }
    }
    const count = n.numChildren || 0;
    for (let i = 0; i < count; i++) walk(n.getChildAt(i));
  };
  walk(root);
}

function applyLayaAnisotropy(root: Laya.Node, level: number): void {
  const L = getLayaInternal();
  const BaseTextureCtor = L?.BaseTexture;
  const RenderTextureCtor = L?.RenderTexture;
  if (!BaseTextureCtor || level <= 1) return;
  const seen = new Set<unknown>();
  const walk = (node: Laya.Node): void => {
    const n = node as unknown as InternalNodeLike;
    const renderer =
      n.meshRenderer ??
      n.skinnedMeshRenderer ??
      ((L.MeshRenderer && n.getComponent?.(L.MeshRenderer)) as InternalRendererLike | undefined);
    for (const mat of renderer?.sharedMaterials ?? []) {
      const vals = mat?.shaderData?.getData?.();
      if (!vals || seen.has(mat)) continue;
      seen.add(mat);
      for (const v of Object.values(vals)) {
        if (
          !(v instanceof BaseTextureCtor) ||
          (RenderTextureCtor && v instanceof RenderTextureCtor) ||
          seen.has(v)
        ) {
          continue;
        }
        seen.add(v);
        const tex = v as { mipmapCount?: number; anisoLevel?: number };
        if ((tex.mipmapCount ?? 0) > 1 && !((tex.anisoLevel ?? 0) >= level)) {
          tex.anisoLevel = level;
        }
      }
    }
    const count = n.numChildren || 0;
    for (let i = 0; i < count; i++) walk(n.getChildAt(i));
  };
  walk(root);
}

function restoreAnimatorDefaults(source: Laya.Node, target: Laya.Node): void {
  const L = getLayaInternal();
  interface AnimatorLayerLike {
    defaultState: { name: string } | null;
    getAnimatorState(name: string): { name: string } | null;
  }
  interface AnimatorLike {
    controllerLayerCount: number;
    getControllerLayer(i: number): AnimatorLayerLike;
  }
  const a = L?.Animator
    ? ((source as unknown as InternalNodeLike).getComponent?.(L.Animator) as
        | AnimatorLike
        | undefined)
    : undefined;
  const b = L?.Animator
    ? ((target as unknown as InternalNodeLike).getComponent?.(L.Animator) as
        | AnimatorLike
        | undefined)
    : undefined;
  if (a && b) {
    for (let i = 0; i < a.controllerLayerCount; i++) {
      const original = a.getControllerLayer(i).defaultState;
      const layer = b.getControllerLayer(i);
      if (original) layer.defaultState = layer.getAnimatorState(original.name);
    }
  }
  const count = source.numChildren || 0;
  for (let i = 0; i < count; i++) {
    restoreAnimatorDefaults(source.getChildAt(i), target.getChildAt(i));
  }
}

function applyDefaultModelShadows(root: Laya.Node, castShadow: boolean): void {
  const L = getLayaInternal();
  if (!L) return;
  const walk = (node: Laya.Node): void => {
    const n = node as unknown as InternalNodeLike;
    const renderer =
      n.meshRenderer ??
      n.skinnedMeshRenderer ??
      ((L.SkinnedMeshRenderer && n.getComponent?.(L.SkinnedMeshRenderer)) as
        | InternalRendererLike
        | undefined) ??
      ((L.MeshRenderer && n.getComponent?.(L.MeshRenderer)) as InternalRendererLike | undefined);
    if (renderer) {
      renderer.castShadow = castShadow;
      renderer.receiveShadow = true;
    }
    const count = n.numChildren || 0;
    for (let i = 0; i < count; i++) walk(n.getChildAt(i));
  };
  walk(root);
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
export class VaultPrefabLibrary {
  private readonly provider: VaultAssetProvider;
  private readonly definitions = new Map<string, PrefabModelsDefinition>();
  private readonly templates = new Map<string, Promise<Laya.Sprite3D>>();
  private readonly resources = new Set<InternalGltfResource>();
  private readonly anisotropy: number;
  private disposed = false;

  constructor(options: VaultPrefabLibraryOptions) {
    this.provider = options.provider;
    this.anisotropy = options.anisotropy ?? 4;
    for (const def of options.definitions) {
      this.definitions.set(def.id, def);
    }
  }

  private loadModelTemplate(assetId: string, signal?: AbortSignal): Promise<Laya.Sprite3D> {
    if (this.disposed) {
      return Promise.reject(new AssetProviderError('disposed', 'VaultPrefabLibrary disposed'));
    }
    const id = normalizeAssetId(assetId);
    let pending = this.templates.get(id);
    if (pending) return pending;

    pending = (async () => {
      this.provider.onAssetEvent?.({ id, phase: 'start' });
      const keys = this.provider.getVaultKeySet();
      const hostRoot = this.provider.resolveHostRoot();
      const rawBytes = await this.provider.fetchEncryptedOpaqueBytes(id, { signal });
      let doc: Record<string, unknown>;
      let binBuf: ArrayBuffer;
      try {
        ({ doc, binBuf } = unpackSplitGltfV4(rawBytes, { keys, assetId: id, hostRoot }));
      } finally {
        rawBytes.fill(0);
      }

      if (this.disposed) {
        new Uint8Array(binBuf).fill(0);
        throw new AssetProviderError('disposed', 'VaultPrefabLibrary disposed', { id });
      }
      if (signal?.aborted) {
        new Uint8Array(binBuf).fill(0);
        throw new AssetProviderError('aborted', `Model request cancelled: ${id}`, { id });
      }

      const L = getLayaInternal();
      const GltfResCtor = L?.glTFResource;
      if (!GltfResCtor) {
        new Uint8Array(binBuf).fill(0);
        throw new Error('glTF module unavailable');
      }

      const resource = new GltfResCtor();
      const pictures: { mimeType: string; bytes: Uint8Array; texture: Promise<unknown> }[] = [];
      try {
        resource._idCounter = {};
        const gltfTextures = doc.textures as
          | { source?: number; extensions?: { EXT_texture_webp?: { source?: number } } }[]
          | undefined;
        if (Array.isArray(gltfTextures)) {
          for (const tex of gltfTextures) {
            const webpSrc = tex?.extensions?.EXT_texture_webp?.source;
            if (typeof webpSrc === 'number') tex.source = webpSrc;
          }
        }
        resource._data = doc;
        const buffers = (doc.buffers as { byteLength?: number }[] | undefined) ?? [];
        if (buffers[0]) {
          buffers[0].byteLength = buffers[0].byteLength
            ? Math.min(buffers[0].byteLength, binBuf.byteLength)
            : binBuf.byteLength;
        }
        resource._buffers[0] = binBuf;

        const extMap = GltfResCtor._Extensions ?? {};
        const extUsed = doc.extensionsUsed as string[] | undefined;
        if (Array.isArray(extUsed)) {
          for (const extName of extUsed) {
            const factory = extMap[extName];
            if (factory) resource._extensions.set(extName, factory(resource));
          }
        }

        const loader = L?.ILaya?.loader ?? L?.loader;
        const texture2dType = L?.Loader?.TEXTURE2D;
        const urls = globalThis.URL;
        if (
          typeof globalThis.Blob === 'function' &&
          typeof urls?.createObjectURL === 'function' &&
          typeof loader?.load === 'function' &&
          texture2dType !== undefined
        ) {
          resource.loadTextureFromBuffer = (
            buffer,
            mimeType,
            constructParams,
            propertyParams,
            progress,
          ) => {
            const bytes = ArrayBuffer.isView(buffer)
              ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
              : new Uint8Array(buffer);
            const dup = pictures.find(
              (p) => p.mimeType === mimeType && sameByteSlice(p.bytes, bytes),
            );
            if (dup) {
              const cb = progress?.createCallback?.();
              return cb ? dup.texture.then((tex) => (cb(1), tex)) : dup.texture;
            }
            const blobUrl = urls.createObjectURL(
              new Blob([bytes as unknown as BlobPart], {
                type: mimeType || 'application/octet-stream',
              }),
            );
            const revoke = () => urls.revokeObjectURL(blobUrl);
            let texPromise: Promise<unknown>;
            try {
              texPromise = Promise.resolve(
                loader.load?.(
                  { url: blobUrl, constructParams, propertyParams, cache: false },
                  texture2dType,
                  progress?.createCallback?.(),
                ),
              ).then(
                (loaded: unknown) => (revoke(), loaded),
                (err: unknown) => {
                  revoke();
                  throw err;
                },
              );
            } catch (err) {
              revoke();
              throw err;
            }
            pictures.push({ mimeType, bytes, texture: texPromise });
            return texPromise;
          };
        }

        await resource.loadTextures('');
        for (const p of pictures) p.bytes.fill(0);
        pictures.length = 0;

        await resource.importMeshes();
        await resource.importMaterials();
        if (Array.isArray(resource._pendingOps) && resource._pendingOps.length > 0) {
          await Promise.all(resource._pendingOps);
        }
        resource._idCounter = null;

        const template = resource.create();
        enableLayaVertexColors(template);
        applyLayaAnisotropy(template, this.anisotropy);
        resource._addReference();
        this.resources.add(resource);

        this.provider.onAssetEvent?.({
          id,
          phase: 'done',
          loadedBytes: binBuf.byteLength,
          totalBytes: binBuf.byteLength,
        });
        return template;
      } catch (err) {
        this.templates.delete(id);
        throw err;
      } finally {
        for (const p of pictures) p.bytes.fill(0);
        pictures.length = 0;
        new Uint8Array(binBuf).fill(0);
        resource._buffers = {};
        resource._data = null;
      }
    })();

    this.templates.set(id, pending);
    return pending;
  }

  async instantiate(
    id: string,
    options: {
      readonly parent?: Laya.Node;
      readonly state?: string;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<VaultPrefabInstance> {
    if (this.disposed) {
      throw new AssetProviderError('disposed', 'VaultPrefabLibrary disposed', { id });
    }
    const def = this.definitions.get(id);
    if (!def) throw new Error(`Unknown prefab ID: ${id}`);
    let currentState = options.state ?? Object.keys(def.states)[0] ?? 'default';

    const root3D = new Laya.Sprite3D(`ZhudaPrefab:${def.id}`);
    const holders = new Map<string, Laya.Sprite3D>();
    try {
      for (const node of def.nodes) {
        const template = await this.loadModelTemplate(node.asset, options.signal);
        if (this.disposed || options.signal?.aborted) {
          if (!root3D.destroyed) root3D.destroy(true);
          throw new AssetProviderError(
            this.disposed ? 'disposed' : 'aborted',
            this.disposed ? 'VaultPrefabLibrary disposed' : `Prefab cancelled: ${id}`,
            { id },
          );
        }
        const holder = new Laya.Sprite3D(node.name);
        root3D.addChild(holder);
        holders.set(node.name, holder);
        const [x, y, z] = node.position ?? [0, 0, 0];
        holder.transform.localPosition = new Laya.Vector3(x, y, z);
        holder.transform.localRotationEuler = new Laya.Vector3(0, node.yawDeg ?? 0, 0);
        const scale = node.scale ?? 1;
        holder.transform.localScale = new Laya.Vector3(scale, scale, scale);

        const cloned = template.clone() as Laya.Sprite3D;
        restoreAnimatorDefaults(template, cloned);
        applyDefaultModelShadows(cloned, node.castShadow !== false);
        holder.addChild(cloned);
      }
    } catch (err) {
      if (!root3D.destroyed) root3D.destroy(true);
      throw err;
    }

    const applyState = (nextState: string): void => {
      currentState = nextState;
      const patches = def.states[nextState];
      if (!patches) return;
      for (const [nodeName, patch] of Object.entries(patches)) {
        const holder = holders.get(nodeName);
        if (holder && typeof patch.active === 'boolean') {
          holder.active = patch.active;
        }
      }
    };
    applyState(currentState);

    if (options.parent) {
      options.parent.addChild(root3D);
    }

    let disposed = false;
    return {
      id: def.id,
      get state() {
        return currentState;
      },
      kind: 'models',
      root: root3D,
      applyState,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (!root3D.destroyed) root3D.destroy(true);
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const res of this.resources) {
      try {
        res.destroy();
      } catch (_err) {
        // Ignore teardown errors from already-destroyed Laya resources.
      }
    }
    this.resources.clear();
    this.templates.clear();
  }
}

export interface AntiPiracyWatermarkOptions {
  readonly elementId?: string;
  readonly message: string;
  readonly repeat?: number;
}

/** Optional repeating non-blocking overlay watermark for unauthorized mirror hosts. */
export function ensureAntiPiracyWatermark(
  container: HTMLElement,
  opts: AntiPiracyWatermarkOptions,
): void {
  const id = opts.elementId ?? 'zhuda-wm-guard';
  for (let i = 0; i < container.children.length; i++) {
    if (container.children[i]?.id === id) return;
  }
  const el = document.createElement('div');
  el.id = id;
  el.style.cssText =
    'position:absolute;inset:0;z-index:9999;pointer-events:none;overflow:hidden;' +
    'display:flex;flex-wrap:wrap;align-content:center;justify-content:center;gap:42px;' +
    'background:rgba(120,10,18,0.14);';
  const count = Math.max(1, opts.repeat ?? 6);
  for (let i = 0; i < count; i++) {
    const span = document.createElement('div');
    span.textContent = opts.message;
    span.style.cssText =
      'font-size:24px;font-weight:900;letter-spacing:0.08em;color:rgba(255,230,120,0.68);' +
      'text-shadow:0 2px 10px rgba(0,0,0,0.92);transform:rotate(-18deg);white-space:nowrap;';
    el.appendChild(span);
  }
  container.appendChild(el);
}
