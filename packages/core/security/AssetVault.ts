import {
  AssetProviderError,
  DirectoryAssetProvider,
  normalizeAssetId,
  type AssetLoadOptions,
  type AssetManifest,
  type AssetProvider,
  type LoadedAssetBytes,
} from '../runtime3d/AssetProvider.ts';
import {
  DEFAULT_EXTENSION_MAP,
  decryptAssetBytes,
  matchesOfficialHost,
  type VaultDecryptOptions,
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
 * Browser-safe `AssetProvider` supporting encrypted binary asset containers
 * (e.g. `.glb` -> `.zmesh`, `.mp3` -> `.zfx`) with automatic retry, cancellation,
 * disposal cleanup, and live download progress.
 *
 * Pure in-memory decryption — never mutates `window.Response`, `Blob`, `Object.freeze`,
 * or native prototypes so Chrome extensions and mobile WebViews always load cleanly.
 */
export class VaultAssetProvider implements AssetProvider {
  readonly name = 'vault-directory';
  private readonly baseUrl: URL;
  private readonly enabled: boolean;
  private readonly extensionMap: Readonly<Record<string, string>>;
  private readonly cipher?: VaultDecryptOptions;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly customTransport?: VaultByteTransport;
  private readonly onAssetEvent?: VaultAssetProviderOptions['onAssetEvent'];
  private readonly devFallback: DirectoryAssetProvider;
  private readonly activeAborts = new Set<() => void>();
  private disposed = false;

  constructor(options: VaultAssetProviderOptions) {
    if (!options?.baseUrl) throw new Error('VaultAssetProvider requires baseUrl');
    this.baseUrl = new URL(options.baseUrl, globalThis.location?.href || 'http://localhost/');
    if (!this.baseUrl.pathname.endsWith('/')) this.baseUrl.pathname += '/';
    this.enabled = options.enabled;
    this.extensionMap = options.extensionMap ?? DEFAULT_EXTENSION_MAP;
    this.cipher = options.cipher;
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

  async getManifest(signal?: AbortSignal): Promise<AssetManifest> {
    if (this.disposed) throw new AssetProviderError('disposed', 'Asset provider disposed');
    return this.devFallback.getManifest(signal);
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
      if (this.disposed)
        throw new AssetProviderError('disposed', 'Asset provider disposed', { id });
      this.onAssetEvent?.({
        id,
        phase: 'done',
        loadedBytes: res.bytes.byteLength,
        totalBytes: res.bytes.byteLength,
      });
      return res;
    }

    const remoteId = mapReleaseExtension(id, this.extensionMap);
    const url = new URL(remoteId.split('/').map(encodeURIComponent).join('/'), this.baseUrl).href;
    const maxBytes = options.maxBytes ?? this.maxBytes;

    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.disposed)
        throw new AssetProviderError('disposed', 'Asset provider disposed', { id });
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
