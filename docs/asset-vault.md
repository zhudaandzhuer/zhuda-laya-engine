# Asset Vault & Release Protection (`zhuda-laya-protect`)

Browser-safe, configurable asset encryption (`.glb` → `.zmesh`, `.mp3` → `.zfx`), glTF-2.0 invisible forensic watermarking, lossless MP3 metadata stripping, and safe JS obfuscation for `zhuda-laya-engine` web releases.

## Honest Threat Model

Web browsers must decrypt assets in memory to render 3D meshes and play audio. **No client-only encryption is 100% unbreakable.** This module focuses on practical defense-in-depth:

- Stops direct URL scraping / hotlinking of raw `.glb` and `.mp3` files.
- Stops casual site cloning via strict `domainLock` (production domains only, no `localhost` leaks).
- Strips accidental personal/recording metadata from `.mp3` SFX (`My Recording`, ID3v1/v2).
- Embeds an invisible zero-scale glTF-2.0 forensic watermark node + `asset.copyright` for proof of ownership / DMCA takedowns.
- Keeps JS/WebGL compatibility rock-solid across Chrome (with extensions), Safari, and mobile WebViews.

## Real-World Lessons Learned (Why We Avoid Fragile Anti-Tamper)

1. **Never inspect `[native code]` or `Object.freeze()` browser prototypes** (`AudioContext.prototype.decodeAudioData`, `XMLHttpRequest`, `Laya.glTFResource.prototype`): legitimate Chrome extensions (ad blockers, audio boosters, anti-fingerprinting shields, userscripts) wrap these methods and will trigger false-positive black screens.
2. **Never enable `selfDefending: true` or heavy `RC4` by default on mobile**: it bloated a real 1.2 MB game bundle to **4.79 MB**, stalled mobile CPU/parsing, and risked WebView crashes. The default `safe` preset keeps bundles compact (`~2.0 MB` for a 1.2 MB source bundle) and runs cleanly at 60 FPS on phones.
3. **Always strip `.mp3` metadata losslessly** (`ffmpeg -map_metadata -1 -c:a copy`): real game audits caught personal `"My Recording"` ID3 tags leaked inside public SFX files.
4. **Always pair encrypted loading with retries + progress UI**: `VaultAssetProvider` uses `XMLHttpRequest` (`arraybuffer`) with automatic retry (`maxRetries: 2`, `90s` timeout) and `onAssetEvent` hooks so cross-region mobile users see progress instead of a silent black screen.

## Quick Start

### 1. Configure `zhuda.config.json` (Optional)

```json
{
  "protect": {
    "inDir": "dist/web",
    "outDir": "dist/release-obf",
    "domains": ["example.com"],
    "secretKey": "0x7a3d9c51",
    "ownerMark": "ZHUD",
    "magic": "ZDM3",
    "preset": "safe",
    "title": "My Zhuda Game",
    "stripGlobals": {
      "window.__DEBUG__": "window.__disabled_debug"
    }
  }
}
```

### 2. Wire `VaultAssetProvider` in `src/Main.ts`

```ts
import {
  VaultAssetProvider,
  createReleaseGuard,
  decodeHostSuffix,
  encodeHostSuffix,
} from 'zhuda-laya-engine';

const RELEASE_TOKEN: string = '__ZHUDA_RELEASE_PROTECT_OFF__';
const HOST_BYTES = encodeHostSuffix('example.com'); // precompute once for release builds

export const releaseGuard = createReleaseGuard({
  token: RELEASE_TOKEN,
  activeToken: ['__ZHUDA_', 'RELEASE_', 'PROTECT_', 'ON__'].join(''),
  allowedSuffixes: [decodeHostSuffix(HOST_BYTES)],
});

const provider = new VaultAssetProvider({
  baseUrl: './assets/',
  enabled: releaseGuard.isReleaseProtected(),
  cipher: { secretKey: 0x7a3d9c51, ownerMark: 0x5a485544 },
  timeoutMs: 90_000,
  maxRetries: 2,
});
```

### 3. Run the CLI

```bash
npm run build
npx zhuda-laya-protect --domain example.com --preset safe
```

Install `javascript-obfuscator` as a **consumer `devDependency`** (`npm i -D javascript-obfuscator`) so the engine package itself stays lightweight. Pass `--no-obfuscate` to test encrypted `.zmesh`/`.zfx` loading locally without JS obfuscation, or `--dry-run` to preview planned asset counts.

## Container Format (`ZDM3`, 12-Byte Header)

| Offset | Size | Field                                                                                   |
| ------ | ---- | --------------------------------------------------------------------------------------- |
| `0`    | 4 B  | Magic bytes (default `"ZDM3"`, configurable)                                            |
| `4`    | 4 B  | Per-file deterministic `salt` (`uint32 LE`, derived via SHA-256 of relative path + key) |
| `8`    | 4 B  | `ownerMark ^ salt` (`uint32 LE`, checked on decrypt to catch tampering/wrong key)       |
| `12`   | N B  | Payload XORed with xorshift32 keystream + per-byte bit rotation `(i + salt) & 7`        |

## Verification

Run the standalone unit suite (also included automatically in `npm test`):

```bash
node --test tests/asset-vault.test.mjs
```
