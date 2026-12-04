# Publishing a worker to the iii registry

Checked against https://iii.dev/registry/publish on 4 December 2026, with `registry` 0.9.0. A dry run of `workers/hello` against a live engine passed that day.

## What the registry accepts

- **Bundle workers** (Node.js or Python, one `.tar.gz`): any organization can publish these. The TypeScript workers here are bundles.
- **Binary workers**: verified organizations only.
- Worker names are unique across the whole registry, which is why these start with `signalbox-`.
- A version is immutable. Different bytes need a new version in the worker's `package.json`.

## What each worker folder needs

`iii.worker.yaml`, `README.md` (it becomes the worker's page), `package.json` and `skills/SKILL.md`. The manifest's `name` equals the package name, `scripts.start` is set, and `scripts.setup` is absent. `workers/hello` has all of it.

## Publishing

```sh
pnpm pack-worker <folder>            # checks the files and writes workers/<folder>/<name>-<version>.tar.gz
curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh   # once per machine
cd workers/<folder>
registry publish --artifacts ./<name>-<version>.tar.gz --skills ./skills --engine "$III_URL" --engine-wait 20 --dry-run
registry publish --artifacts ./<name>-<version>.tar.gz --skills ./skills --engine "$III_URL" --engine-wait 20
```

The worker has to be running and connected to the engine while publishing: the registry reads its functions and their schemas from there. A dry run needs no API key; a real publish reads `REGISTRY_API_KEY`. `--tag next` publishes a candidate that version ranges skip.

`workers/hello` is a template. Dry-run it only: publishing it would claim a public name for a test worker.
