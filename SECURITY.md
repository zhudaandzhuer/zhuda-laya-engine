# Security

## Which versions get fixes

The latest released minor line (today 2.1.x). Older tags stay installable for games that pin
them and do not receive fixes; see the [release policy](docs/release-policy.md).

## Reporting a problem

Report it privately through GitHub:
[Report a vulnerability](https://github.com/zhudaandzhuer/zhuda-laya-engine/security/advisories/new).
Do not open a public issue for it. Say which version or commit, what an attacker needs, and the
steps that show it. This is a project with one maintainer: expect a first answer within a week.

## What counts here

The engine's tools read and write files on the machine of whoever runs them, and some serve
pages on a local port. These are in scope:

- An editor or host (`zhuda-prefab-editor`, `zhuda-model-editor`, the film host) that accepts a
  request from another origin or another machine without `--allow-remote`.
- An MCP tool that reads or writes outside the folders its operator allowed (`--root`,
  `ZHUDA_MCP_ROOTS`).
- A build, an asset provider or a loader that runs code or reaches a path or an address it was
  not given, from data alone (a model, a scene file, a prefab, a configuration).
- The published browser SDK not matching its recorded hashes
  ([`docs/browser-sdk-releases.json`](docs/browser-sdk-releases.json)).

Not in scope: a game's own server, accounts or payments (the game's repository owns them), and
faults in the LayaAir runtime under `vendor/`, which belong
[upstream](https://github.com/layabox/LayaAir); tell us too when the engine can guard against one.
