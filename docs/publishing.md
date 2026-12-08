# Publishing a worker to the iii registry

Checked against https://iii.dev/registry/publish on 4 December 2026, with `registry` 0.9.0. A dry run of `workers/hello` (now `workers/greeter`) against a live engine passed that day.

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

## Publishing

```sh
curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh   # once per machine
pnpm publish-worker <folder>             # packs, then a dry run against the engine in .env
pnpm publish-worker <folder> --publish   # packs, then publishes; reads REGISTRY_API_KEY
```

`pnpm publish-worker` reads `III_URL` from `.env` itself, runs every check of `pnpm pack-worker`, and calls `registry publish --artifacts <bundle> --skills ./skills --engine <III_URL> --engine-wait 20` from the worker's folder, with `--dry-run` unless `--publish` is given. Add `--tag next` by hand to publish a candidate that version ranges skip.

The worker has to be running and connected to the engine while publishing: the registry reads its functions and their schemas from there. A dry run needs no API key; a real publish reads `REGISTRY_API_KEY`. `--tag next` publishes a candidate that version ranges skip.

`workers/greeter` and `workers/sample-service` are templates. Dry-run them only: publishing one would claim a public name for a test worker, and `pnpm publish-worker greeter --publish` refuses.

## Dependencies on other workers

A worker that calls another worker's functions depends on it at run time, but `pack-worker` writes no `dependencies` into the bundle's manifest. iii's docs (checked 4 December 2026) say the manifest holds "semver dependencies" without saying their shape, or whether the registry installs them alongside the worker; declaring them would also require every callee to be published first. Until that is documented, a worker's README names the workers it calls, and its calls fail with `function_not_found` when they are absent.
