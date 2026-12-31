# Asset Vault & Release Protection (`zhuda-laya-protect`)

Browser-safe, configurable asset encryption, split-chunk glTF protection, optional H5 WebP texture optimization, glTF-2.0 invisible forensic watermarking, lossless MP3/JPEG metadata stripping, safe JS obfuscation, and truthful bilingual copyright notices for `zhuda-laya-engine` web releases.

## Vault v4 vs Legacy v3

| Feature | Legacy `v3` (default when omitted) | Recommended `v4` (`--vault v4`) |
| --- | --- | --- |
| Container format | 12-byte `ZDM3` header, `.glb` → `.zmesh`, `.mp3` → `.zfx` | 16-byte raw / 24-byte split-chunk container, opaque `v/<12hex>.bin` |
| Keys & magic | Configurable single 32-bit key | Fresh random 128-bit master key (XOR-split into 8 shares), random magic & owner mark per build |
| Cipher & integrity | xorshift32 + byte rotation | 4-word ChaCha-style ARX quarter-round stream cipher + keyed 32-bit integrity MAC |
| Key binding | Per-file salt | 3-factor KDF: `(masterKey, salt, assetPathHash, liveRootDomainHash)` |
| 3D model loading | Full `.glb` decrypted in memory | Split-chunk `{ doc, binBuf }` with 4KB-page BIN shuffle; skips `_parseglb()`/`_parse()` & zeroes buffers immediately |
| Manifest | Rewrites `payload-manifest.json` | Omitted (`--strip-manifest` default on) |
| WebP optimization | Opt-in (`--webp`) | Default on (`--no-webp` for legacy WebViews / wxgame) |
| Copyright notices | Opt-in (`--notices`) | Default on (`--no-notices` to disable) |
| Obfuscation preset | `safe` | `v4` (`splitStrings` + `base64`, zero `RC4` / `selfDefending` / `debugProtection`) |

## Honest Threat Model

Web browsers must decrypt assets in memory to render 3D meshes and play audio. **No client-only encryption is 100% unbreakable.** This module focuses on practical defense-in-depth:

- Stops direct URL scraping / hotlinking and eliminates plaintext asset inventories (`v/<12hex>.bin`, no manifest).
- Stops casual site cloning via both `domainLock` and host-bound key derivation (stripping `domainLock` off-domain still fails MAC verification and yields cryptographic garbage).
- Eliminates trivial runtime `.glb` buffer interception by loading split-chunk `{ doc, binBuf }` directly into `Laya.glTFResource` and zeroing decrypted buffers right after GPU/WebAudio decode.
- Strips accidental personal/recording/tool metadata from `.mp3` (`My Recording`, ID3v1/v2) and `.jpg` (COM/APP1..APP15).
- Embeds an invisible zero-scale glTF-2.0 forensic watermark node + `asset.copyright` (and optional WebP XMP `dc:rights`) for proof of ownership / DMCA takedowns.
- Places truthful, standards-compliant bilingual copyright notices distinguishing MIT-licensed engine runtime (`libs/`, `zhuda-notices/LICENSE.txt`) from proprietary game code & assets (`app.js`, `assets/`), without revealing secret watermark coordinates or key formats.
- Keeps JS/WebGL compatibility rock-solid across Chrome (with extensions), Safari, and mobile WebViews.

## Real-World Lessons Learned (Why We Avoid Fragile Anti-Tamper)

1. **Never inspect `[native code]` or `Object.freeze()` browser prototypes** (`AudioContext.prototype.decodeAudioData`, `XMLHttpRequest`, `Laya.glTFResource.prototype`): legitimate Chrome extensions (ad blockers, audio boosters, anti-fingerprinting shields, userscripts) wrap these methods and will trigger false-positive black screens.
2. **Never enable `selfDefending: true`, `debugProtection: true`, `controlFlowFlattening: true`, or heavy `RC4` by default on mobile**: they bloat bundles, stall mobile CPU/parsing, and risk WebView crashes. Both `safe` and `v4` presets use `base64` string encoding with zero self-defending traps.
3. **Always strip `.mp3` metadata losslessly** (`ffmpeg -map_metadata -1 -c:a copy`): real game audits caught personal `"My Recording"` ID3 tags leaked inside public SFX files.
4. **Always pair encrypted loading with retries + progress UI**: `VaultAssetProvider` uses `XMLHttpRequest` (`arraybuffer`) with automatic retry (`maxRetries: 2`, `90s` timeout) and `onAssetEvent` hooks so cross-region mobile users see progress instead of a silent black screen.
5. **WebP saves significant bandwidth in H5 builds**: role-aware transcoding (`cwebp -q 86 -m 6` for `baseColor`/`emissive`, `-lossless -z 6` for data maps, SHA-256 deduplication cache, strict smaller-only replacement) cut a real 3D fighting game release by >20% (`25.98 MB` → `20.41 MB`). Disable with `--no-webp` when targeting legacy WebViews or mini-game packages that do not support `EXT_texture_webp`.

## Quick Start (Recommended Vault v4)

### 1. Configure `zhuda.config.json` (Optional)

```json
{
  "protect": {
    "vault": "v4",
    "inDir": "dist/web",
    "outDir": "dist/release-obf",
    "domains": ["example.com"],
    "ownerName": "Example Studio",
    "productName": "My 3D Game",
    "officialUrl": "https://game.example.com/my-game/",
    "preset": "v4",
    "webp": true,
    "notices": true,
    "requireKeyTokens": true,
    "title": "My 3D Game",
    "stripGlobals": {
      "window.__DEBUG__": "window.__disabled_debug"
    }
  }
}
```

### 2. Wire `VaultAssetProvider` + `VaultPrefabLibrary` in `src/Main.ts`

```ts
import {
  VaultAssetProvider,
  VaultPrefabLibrary,
  createReleaseGuard,
  decodeHostSuffix,
  encodeHostSuffix,
  extractRootDomain,
  resolveVaultKeyTokens,
} from 'zhuda-laya-engine';

const RELEASE_TOKEN: string = '__ZHUDA_RELEASE_PROTECT_OFF__';
const HOST_BYTES = encodeHostSuffix('example.com'); // precompute once for release builds

// Stored as string placeholders so bundlers cannot constant-fold them before per-build injection.
const VAULT_KEY_TOKENS = {
  magicHex: '__ZVK_MAGIC_DEV_5a444d34__',
  ownerHex: '__ZVK_OWNER_DEV_5a485544__',
  k0aHex: '__ZVK_K0A_DEV_31c7b845__',
  k0bHex: '__ZVK_K0B_DEV_00000000__',
  k1aHex: '__ZVK_K1A_DEV_2b9e41f7__',
  k1bHex: '__ZVK_K1B_DEV_00000000__',
  k2aHex: '__ZVK_K2A_DEV_c4816a29__',
  k2bHex: '__ZVK_K2B_DEV_00000000__',
  k3aHex: '__ZVK_K3A_DEV_91f05d63__',
  k3bHex: '__ZVK_K3B_DEV_00000000__',
};

export const releaseGuard = createReleaseGuard({
  token: RELEASE_TOKEN,
  activeToken: ['__ZHUDA_', 'RELEASE_', 'PROTECT_', 'ON__'].join(''),
  allowedSuffixes: [decodeHostSuffix(HOST_BYTES)],
});

const provider = new VaultAssetProvider({
  baseUrl: './assets/',
  enabled: releaseGuard.isReleaseProtected(),
  vaultVersion: 'v4',
  keySet: resolveVaultKeyTokens(VAULT_KEY_TOKENS),
  hostRoot: () =>
    releaseGuard.isReleaseProtected()
      ? extractRootDomain(globalThis.location?.hostname ?? '')
      : decodeHostSuffix(HOST_BYTES),
  timeoutMs: 90_000,
  maxRetries: 2,
});

const models = new VaultPrefabLibrary({
  provider,
  definitions: myPrefabDefs,
});
```

### 3. Run the CLI

```bash
npm run build
npx zhuda-laya-protect --vault v4 --domain example.com --owner-name "Example Studio" --product "My 3D Game"
```

Install `javascript-obfuscator` as a **consumer `devDependency`** (`npm i -D javascript-obfuscator`) so the engine package itself stays lightweight. Optional system tools:

- `ffmpeg`: lossless MP3 metadata stripping (required unless `--no-strip-audio-meta`).
- `cwebp`: H5 WebP texture/UI transcoding (required in v4 unless `--no-webp`).
- `webpmux`: optional XMP `dc:rights` embedding on UI `.webp` files (skipped gracefully if absent).

Common flags:

- `--vault <v3|v4>` — select legacy `v3` or hardened `v4` pipeline.
- `--webp` / `--no-webp` — toggle WebP transcoding (`--no-webp` keeps JPEG with metadata stripped).
- `--notices` / `--no-notices` — toggle 9-point bilingual copyright & anti-extraction notices (`COPYRIGHT.txt`, `NOTICE.txt`, `robots.txt`, `zhuda-notices/PROPRIETARY-NOTICE.txt`, `assets/COPYRIGHT.txt`, `assets/v/COPYRIGHT.txt`, `assets/ui/COPYRIGHT.txt`, `index.html` header comment + `copyright`/`noai` meta, `app.js` leading `/*! ... */` banner).
- `--owner-name`, `--product`, `--official-url`, `--copyright` — customize legal notice attribution.
- `--exclude <csv>` — omit additional relative paths from release output.
- `--strip-manifest` — omit `payload-manifest.json` (default on in `v4`).
- `--require-key-tokens` — fail build if any `__ZVK_*__` key token is missing from entry JS.
- `--no-obfuscate` — encrypt/package only (local smoke test).
- `--dry-run` — check required binaries and print planned file counts without writing output.

> **Multi-label public suffixes (`.co.uk`, `.com.tw`, etc.)**: `extractRootDomain` uses a 2-label host root (e.g. `game.example.com` → `example.com`). If deploying on a multi-label public suffix, verify your `--domain` and `hostRoot` resolver agree.

## Legacy v3 Container Format (`ZDM3`, 12-Byte Header)

| Offset | Size | Field |
| --- | --- | --- |
| `0` | 4 B | Magic bytes (default `"ZDM3"`, configurable) |
| `4` | 4 B | Per-file deterministic `salt` (`uint32 LE`, derived via SHA-256 of relative path + key) |
| `8` | 4 B | `ownerMark ^ salt` (`uint32 LE`, checked on decrypt to catch tampering/wrong key) |
| `12` | N B | Payload XORed with xorshift32 keystream + per-byte bit rotation `(i + salt) & 7` |

## Vault v4 Container Formats

### Raw Authenticated Container (16-Byte Header, e.g. audio)

| Offset | Size | Field |
| --- | --- | --- |
| `0` | 4 B | Per-build random 4-byte magic |
| `4` | 4 B | Per-file random `salt` (`uint32 LE`) |
| `8` | 4 B | `ownerMark ^ salt ^ pathHash ^ hostHash ^ KIND_RAW` (`uint32 LE`) |
| `12` | 4 B | Keyed 32-bit integrity MAC over header metadata and ciphertext |
| `16` | N B | ARX-encrypted payload bound to `(masterKey, salt, pathHash, hostHash)` |

### Split-Chunk glTF Container (24-Byte Header, 3D models)

| Offset | Size | Field |
| --- | --- | --- |
| `0` | 4 B | Per-build random 4-byte magic (zero `glTF` header) |
| `4` | 4 B | Per-file random `salt` (`uint32 LE`) |
| `8` | 4 B | `ownerMark ^ salt ^ pathHash ^ hostHash ^ KIND_SPLIT` (`uint32 LE`) |
| `12` | 4 B | Keyed 32-bit integrity MAC over masked lengths and both ciphertexts |
| `16` | 4 B | Masked JSON byte length (`uint32 LE`) |
| `20` | 4 B | Masked BIN byte length (`uint32 LE`) |
| `24` | J B | ARX-encrypted glTF JSON (keystream A, trailing spaces stripped) |
| `24 + J` | B B | 4KB-page Fisher-Yates shuffled BIN buffer, ARX-encrypted (keystream B) |

## Verification

Run the standalone unit suite (also included automatically in `npm test`):

```bash
node --test tests/asset-vault.test.mjs
```
