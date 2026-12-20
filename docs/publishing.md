# Publishing a worker to the iii registry

Checked against https://iii.dev/registry/publish on 15 December 2026, with `registry` 0.10.0 and engine 0.27.1. A dry run of every worker against a scratch engine set up as CI sets it up passed that day.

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

A worker is published only once it has run for real: installed on the maintainer's engine, an account connected where it needs one, and a real call through it answered as it should. Its `package.json` records that proof:

```json
"iii": {
  "publish": {
    "proven": "2026-12-14",
    "call": "events::search",
    "trace": "0123456789abcdef0123456789abcdef"
  }
}
```

- `proven`: the day of the proof, `YYYY-MM-DD`.
- `call`: the function the call went through, one of this worker's own (`<worker>::…`, defined in `src/contracts.ts`).
- `trace`: the 32 lowercase hex digits of that call's trace id, as `pnpm call` prints it.

Nothing else goes in it: this repository is public, so no account, host or person. The maintainer keeps the notes of each proof outside it. `scripts/publish-proof.ts` holds the rule. A worker without the field, or with `"publish": false`, is never published; one with a field that is not a complete proof (a day still to come, an all-zero trace, a call that is not its own) fails CI and `pnpm publish-worker --publish`, each missing piece named, and the old `"publish": true` is refused with a request to record the proof. `"private": true` cannot be the switch: every workspace package has it. The templates, `greeter` and `sample-service`, are refused by name, in CI too, whatever their `package.json` says: publishing one would claim a public name for a test worker.

## Versions

A published version is immutable. **A pull request that changes a published worker's code raises `version` in its `package.json` by hand**; otherwise CI fails with "bump the version". `pnpm registry-check` asks the same question locally, without a key: for every worker that records a proof it checks the proof, packs the worker and compares the bundle's SHA-256 with the one the registry has for that version (`GET https://api.workers.iii.dev/download/<name>?version=<v>&iii_version=<engine>`). A version the registry lacks passes; one published for another engine line counts as needing a bump.

## What CI does

- **Every pull request** (`registry` in `.github/workflows/ci.yml`, part of `check`): `pnpm registry-check`, then every worker the change can reach (`scripts/affected.ts`) is started from its bundle under `III_WORKER_NAME=<name>` on a scratch engine, waited on until the engine lists every function of its contracts, internal ones included, and dry-run with `registry publish --dry-run`. [`.github/actions/registry-engine`](../.github/actions/registry-engine/action.yml) installs registry-cli 0.10.0, checked against the SHA-256 iii's installer pins, and starts the engine: `pnpm engine` (the pinned iii, verified, on loopback) with `cron` and `database` at pinned versions, the database set up as `health` needs it. No key is involved. After the dry runs, Compose adds an unpacked greeter by local path and CI checks its reply. This exercises the declared start command on the host. A registry release still needs a clean install to verify dependency resolution and the guest runtime.
- **Every push to `main`, once CI passed:** the workflow `Publish` (`.github/workflows/publish.yml`, started by CI's completion, on the commit CI passed). Its `publishable` job runs `pnpm registry-check` and names the workers that record a proof and whose version the registry lacks. Only when it names one does `publish` run, in the GitHub environment `registry`, and only after the maintainer approves that run in the Actions tab. It starts the same engine and runs `scripts/publish-worker.ts <folder> --publish --start` for each: public (`--access public`), with `--skills ./skills`, a version already there with the same bytes skipped, and the registry's digest checked against the bundle's for up to a minute after. It is a workflow of its own so that a publish waiting for approval, refused or failed never reads as main's CI, which `pnpm land` judges.

**The key:** `REGISTRY_API_KEY` lives only in the `registry` environment. The maintainer keeps it in their password manager and sets it there (`gh secret set REGISTRY_API_KEY --env registry`); it is never a `registry login` or a variable on anyone's Mac. Every piece of code in the publish job is trusted with it: the step's shell and `publish-worker` start with it in their environment, and the checked-out scripts and their dependencies, the engine with its stock workers (pinned) and the worker being published run as the same user on a runner with passwordless sudo, where any of them could read it. `publish-worker` passes it on to the registry CLI and to no other child it starts, which narrows where it travels and isolates nothing. What limits the key is that the environment admits `main` alone, so no pull request, from a fork or not, reaches it, and that each run waits for the maintainer's approval. `publish-worker` also refuses `--publish` outside GitHub Actions on `main`, a guard against a slip by hand, not a boundary.

## Dry runs by hand

```sh
pnpm engine --with cron                    # a scratch engine for this worktree, III_URL in .env;
                                           # health and watching need database too: see .github/actions/registry-engine
curl -fsSL https://iii.dev/registry/install/registry-cli/latest.sh | sh   # 0.10 or later
pnpm publish-worker <folder> --start       # packs, starts the bundle there, then a dry run
pnpm engine stop
```

`pnpm publish-worker` runs only against this worktree's scratch engine, runs every check of `pnpm pack-worker`, and calls `registry publish --artifacts <bundle> --skills ./skills --access public --engine <III_URL> --engine-wait 30 --dry-run` from the worker's folder. The registry reads the worker's functions and their schemas from the engine, so the worker has to be connected to it: without `--start` it must already run there as `III_WORKER_NAME=<name>`. A dry run needs no key.

## Dependencies on other workers

A worker lists each required registry worker in `iii.worker.yaml` under `dependencies`, mapping its name to a registry selector such as `"latest"`. `pack-worker` copies `iii.worker.yaml` into the bundle unchanged. When Compose adds a registry worker, iii resolves the declared dependency graph, including transitive dependencies, and writes the selected releases into the project's Compose file. Declare only dependencies that the registry can resolve. An unpublished worker cannot be assumed installable, so keep it in the setup instructions and add it here after it is published. The manifest has no optional-dependency field, so document optional services and the feature that needs them in the README.
