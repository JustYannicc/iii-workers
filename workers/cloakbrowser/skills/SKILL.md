---
name: cloakbrowser
description: >-
  Supplies CloakBrowser, CloakHQ's patched Chromium, to iii's browser worker as its Chromium provider. Reach for cloakbrowser::status when browser::chromium::status says the provider failed, or to check a setup: licence key missing or malformed, CloakHQ unreachable, a manifest refused.
---

# cloakbrowser

The `browser` worker's Chromium provider for CloakBrowser. When the browser's `chromium_provider` names this worker, each launch of its shared Chromium runs the latest CloakBrowser build whose archive hash CloakHQ's Ed25519-signed manifest vouches for, with the installation's fixed device seed and without `--enable-automation`. Agents keep using `browser::*`; this worker decides which Chromium runs behind it.

## When to Use

- `browser::chromium::status` shows `provider.state: failed`: call `cloakbrowser::status` to see what stands in the way (`reason`).
- Checking a new setup before naming the worker in the browser's `chromium_provider`: `cloakbrowser::status` with `fresh: true` should answer `reason: ok`.

## Boundaries

- Do not call `cloakbrowser::browser::launch`: it answers only the `browser` worker (`refused` otherwise), since its reply carries the licence key.
- The licence key is pasted by a person on the Connections page (CloakBrowser). An agent cannot set it; fix `key_missing` or `key_malformed` there.
- `unreachable`, `signature_invalid`, `version_mismatch`, `archive_missing` and `version_rollback` are CloakHQ's side: the browser keeps the build accepted before, or its own Chromium when there is none. The version followed is the server's choice (`CLOAKBROWSER_VERSION`), not a setting.
- This worker hands out Linux builds only (x86_64 and aarch64); a browser elsewhere keeps its own Chromium.

## Functions

- `cloakbrowser::status` — whether it can supply CloakBrowser: `key`, `seed`, `platform`, the `current` build the browser is handed and the `previous` one (version, archive sha256, when verified), `found` (another build a check in the last minute accepted, which the first launch after the interval takes), `checked_at`, and `reason` (`ok`, `key_missing`, `key_malformed`, `key_unreadable`, `unreachable`, `signature_invalid`, `version_mismatch`, `archive_missing`, `version_rollback`, `state_unavailable`); `fresh: true` asks CloakHQ now, at most once a minute, and keeps nothing. Never the key.
- `cloakbrowser::browser::launch` — for the `browser` worker alone: the build to download, the switches and the licence key for one launch.
