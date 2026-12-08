# Publishing a worker to the iii registry

Checked against https://iii.dev/registry/publish on 8 December 2026, with `registry` 0.10.0 and engine 0.27.1. A dry run of every worker here against a throwaway engine passed that day.

## What the registry accepts

- **Bundle workers** (Node.js or Python, one `.tar.gz`): any organization can publish these. The TypeScript workers here are bundles.
- **Binary workers**: verified organizations only.
- Worker names are unique across the whole registry, and the first publisher keeps one. A worker here is named for what it does (`reader`) and a service worker for its service (`todoist`); `pnpm new-worker` and `pnpm new-service` refuse a name iii's own workers have or anyone has published. A name under an organisation's handle (`"@org/name"`) starts private and the free plan holds three private packages, so the workers here are public and plain.
- A version is immutable. Different bytes need a new version in the worker's `package.json`.

## What each worker folder needs

`iii.worker.yaml`, `README.md` (it becomes the worker's page), `package.json` and `skills/SKILL.md`. The manifest's `name` equals the package name, `scripts.start` is set, and `scripts.setup` is absent. `workers/greeter` has all of it.

## What the bundle holds

`pnpm pack-worker` checks that the package name, the manifest's `name`, the skill's `name` and the README's title agree; that a copy of a template keeps none of its names (`greeter::`, `"greeter"`, and the same for `sample-service`) or its description; and that every function README.md and SKILL.md document under the worker's prefix is in `src/contracts.ts`. Then it builds:

- `dist/index.js`: the worker and every dependency in one file, so nothing is installed.
- `package.json`: written for the bundle with the name, version, license and description, and no dependencies. The registry reads the version from it; a `workspace:` range from the source manifest would mean nothing outside this repository.
- `skills/`: iii's documentation guidelines say agents read `SKILL.md` from the bundle; `registry publish --skills ./skills` also publishes the same folder with the version.
- `iii.worker.yaml`, `README.md` and `iii-permissions.yaml` as they are.

## Which workers are published

A worker is published only when its `package.json` says so:

```json
"iii": { "publish": true }
```

`"private": true` cannot be the switch: every workspace package has it, and the bundle's manifest too. Without the field `pnpm publish-worker --publish` refuses, and CI leaves the worker alone. The templates, `greeter` and `sample-service`, never get it: publishing one would claim a public name for a test worker.

## Versions

A published version is immutable. **A pull request that changes a published worker's code raises `version` in its `package.json`**; otherwise CI fails with "bump the version". `pnpm registry-check` asks the registry the same question locally: it packs every worker that opts in and compares the bundle's SHA-256 with the one published for that version. A version not on the registry yet passes.

## What CI does

- **Every pull request:** `pnpm registry-check`, then each worker the change can reach (its folder, a worker it depends on, or everything when `packages/`, the scripts or the lockfile changed) is started from its bundle on a throwaway engine 0.27.1 and dry-run with `registry publish --dry-run`. The engine and the stock workers ours call while starting (`state`, `secrets`, `http`, `cron`) come from [`.github/actions/registry-engine`](../.github/actions/registry-engine).
- **Every push to `main`:** the same engine, then `pnpm publish-worker <folder> --publish --start` for every worker that opts in. A version on the registry with the same bytes is skipped. The job runs in the GitHub environment `registry`, which holds `REGISTRY_API_KEY` and admits the `main` branch only, so no pull request, from a fork or not, can read the key. The environment also requires the maintainer's approval: each publish run waits in GitHub's Actions tab, listing nothing as published until it is approved, so a first public release is never made without a person seeing it.

Setting the key, once: `registry login` with a key created under the organization's API keys, then `gh secret set REGISTRY_API_KEY --env registry` with the same key.

## By hand

```sh
curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh   # 0.10 or later
pnpm publish-worker <folder>                     # packs, then a dry run against the engine in .env
pnpm publish-worker <folder> --start             # also starts the packed bundle on that engine first
pnpm publish-worker <folder> --publish --start   # publishes; reads REGISTRY_API_KEY
```

`pnpm publish-worker` reads `III_URL` from `.env`, runs every check of `pnpm pack-worker`, and calls `registry publish --artifacts <bundle> --skills ./skills --access public --engine <III_URL> --engine-wait 30` from the worker's folder, with `--dry-run` unless `--publish` is given. The registry reads the worker's functions and their schemas from the engine, so the worker has to be connected to it: without `--start` it must already run there as `III_WORKER_NAME=<name>`. With `--start`, the script unpacks the bundle, starts it, and waits until the engine lists every function in `src/contracts.ts` before the registry looks. A dry run needs no API key. After a real publish the script checks that the registry reports the bundle's own SHA-256. Add `--tag next` by hand to publish a candidate that version ranges skip.

## Dependencies on other workers

A worker that calls another worker's functions depends on it at run time, but `pack-worker` writes no `dependencies` into the bundle's manifest. iii's docs (checked 4 December 2026) say the manifest holds "semver dependencies" without saying their shape, or whether the registry installs them alongside the worker; declaring them would also require every callee to be published first. Until that is documented, a worker's README names the workers it calls, and its calls fail with `function_not_found` when they are absent.
