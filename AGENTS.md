# iii-workers

Workers for [iii](https://iii.dev), built for Signalbox. [CONTEXT.md](CONTEXT.md) defines the words; use them in code, docs and replies.

## This repository is public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment stay out: the maintainer keeps private notes outside this repository. `pnpm check:public` catches the mechanical cases (a maintainer adds their own host names to the untracked `.public-deny`); the rest is your judgement before every commit.

On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.

## iii is newer than your training

iii is pre-1.0 and renames things between minor versions. Before using an iii feature or another worker's functions, read its current page from https://iii.dev/docs/llms.txt or its README under https://github.com/iii-hq/workers. When the docs and the installed SDK types or binary `--help` disagree, the installed thing is right; note the disagreement in your report.

## How work is done here

- **A worker is one folder in `workers/`.** Start one with `pnpm new-worker <thing> "What it does."`: a renamed copy of `workers/greeter`, package `<thing>`, functions `<thing>::<verb>`. Name a worker for what it does (`reader`, `events`), and a service worker for its service (`todoist`); a vendor's product without a brand of its own is `<vendor>-<product>` (`google-drive`, `google-calendar`), while `gmail`, `jira`, `spotify` keep theirs, and bare nouns (`calendar`, `docs`, `notes`, the list in `scripts/templates.ts`) are left for layers; the scaffold refuses a name one of iii's own workers has, since an engine runs one worker per name. The package name is the worker's name; `pnpm pack-worker` fails where another place disagrees. A branch started before plain names still says `signalbox-<thing>`: rebase it, run `node scripts/rename-plain.ts`, `pnpm install`, and commit the result (`--check` says whether anything is left).
- **Workers follow iii's own conventions.** The layout matches the workers iii publishes: manifest, README, `skills/SKILL.md`, `iii-permissions.yaml`, `tests/`. Their rules are the source: [adding a worker](https://github.com/iii-hq/workers/blob/main/docs/sops/new-worker.md) and [writing the skill doc](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md). Read the skill-doc rules before writing a `SKILL.md`. `pnpm check:worker` holds the shape: manifest, permissions, skill, typed functions; [docs/iii-way.md](docs/iii-way.md) says where we differ from iii and why.
- **Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract, which a worker exports as `<package>/contracts`: add the callee as a `workspace:*` dependency and import it. Each invocation is one evlog wide event: put the business key and everything the handler learns on it with `yield* EvlogLogger` (`Effect.log*` lands there too). Test handlers on `testLayer`. The package [README](packages/iii-effect/README.md) is the reference. Before writing Effect code, read Effect 4 guidance: the `effect-v4` skill where your setup has one, else https://effect.website/llms.txt and the installed source in `node_modules/effect/src`.
- **An Effect module that stores, schedules, waits or leaves the process has an answer in [docs/effect-on-iii.md](docs/effect-on-iii.md).** Read its row before using one: a key-value store, a rate limit, a lock, a cron job, a queue, a stream, metrics, SQL, `Config`, AI tools and HTTP have adapters in `packages/iii-effect-adapters`, and durable workflows run on `packages/iii-effect-workflow`. Each adapter's README section says what it guarantees and what it does not. Say "recorded once, run at least once", never "exactly once".
- **A worker's skill is how an agent picks its functions.** `skills/SKILL.md` follows iii's [skill-doc rules](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md): front matter `name` (the worker's name) and a `description` saying what it solves and when to reach for it, which agents see on every turn; then `# <name>`, prose, `## When to Use`, `## Boundaries`, `## Functions` with every function one line each, and `## Observing events` when it hosts an event, with an example that runs on the pinned SDK. Name the arguments and failures that change what an agent does next; schemas stay in the contracts. Under 120 lines.
- **Anything a person might want to tune is a setting.** Declare it with `defineSettings` so it can be changed in iii while the worker runs: words, limits, intervals, schedules, models and switches belong in settings, while behaviour stays in code and secrets stay in iii's secrets worker, named by a `secret://NAME` setting. The package [README](packages/iii-effect/README.md#settings) has the details.
- **A function can show its result to a person: give it a view.** Put one HTML file in the worker's `views/` and name it on the contract with `view: "<name>"`; MCP hosts that call the function draw it, reached through [`mcp-apps`](workers/mcp-apps). In the view, `iiiView()` hands over the result and calls the app's own functions by id. Mark a function only its views call `visibility: ["app"]`, and one that changes nothing `readOnly: true`. Return real data in the output too. The package README's [Views](packages/iii-effect/README.md#views) section is the reference; `workers/greeter` has one.
- **Every function has typed input and output.** The contract's schemas become `request_format` and `response_format`; the registry page and every agent read them. Numbers are `Schema.Finite` or `Schema.Int`: `defineFunction` and `defineSettings` refuse `Schema.Number`, whose JSON form admits `"NaN"` and `"Infinity"`.
- **Extend with workers; the engine stays as shipped.** If something seems to need an engine change, stop and raise it with the maintainer.
- **One version line.** `iii-sdk` is pinned exactly and shares its minor version with the engine it runs against. Upgrade both in one change.
- **Prove it on a real engine.** A worker is done when `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from the engine in `III_URL`. `pnpm call` prints the trace id of the call it made; `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of that call chain.
- **iii's stock workers are the layer; ours slot in behind them.** Before building, read the layer map in [docs/iii-way.md](docs/iii-way.md). If a stock worker does the job, use it. If yours is a backend of a stock layer, plug in where that layer takes backends (a `provider-<x>` behind `llm-router`, a `judge-<x>` behind `judge`, a settings entry of `database` or `storage`, `auth::get_token` for logins). Never make other workers call yours instead of a stock function for the same job: `pnpm check:worker` refuses a function in a stock worker's namespace.
- **A service with its own MCP server comes in through iii's `mcp-client`,** not a worker of ours, unless that server lacks what is needed: [docs/mcp-servers.md](docs/mcp-servers.md) says how, and when a REST worker is still right.
- **Secrets live outside the repository.** `.env` holds only the engine address and is ignored by git.
- **Publishing:** read [docs/publishing.md](docs/publishing.md) when a worker is going onto the iii registry.
- **Upstream:** [docs/upstream.md](docs/upstream.md) lists what of `iii-effect` belongs in evlog or iii; update it when you hit an SDK or evlog limit.

## What `pnpm check:worker` holds

CI runs it on every worker; each failure names its fix. [docs/iii-way.md](docs/iii-way.md) says why each rule is there.

| Rule | Fix |
| --- | --- |
| Files: `iii.worker.yaml`, `README.md`, `package.json`, `skills/SKILL.md`, `iii-permissions.yaml`, `src/contracts.ts`, `src/index.ts`, `tests/*.test.ts` | Copy the missing one from `workers/greeter` |
| Name: not a stock iii worker's, not a bare noun from `scripts/templates.ts` | Another plain word; `<vendor>-<product>` for a vendor's product |
| Manifest: `iii: v1`, `language: javascript`, `deploy: bundle`, `manifest: package.json`, `name` = package name, one-line `description`, `license`, `repo`, `iii_engine_version` = the SDK's minor | Set the field as `workers/greeter/iii.worker.yaml` has it |
| Manifest: `tags` is a non-empty list of distinct lowercase words | `tags:` with the service and what it does |
| Manifest: `scripts.start`, no `scripts.setup`, no keys iii does not know | `start: node dist/index.js`; remove the rest |
| `package.json` exports `./contracts`, version `MAJOR.MINOR.PATCH` | `"exports": { "./contracts": "./src/contracts.ts" }` |
| Every function: an id `<worker>::…` in kebab-case, never in a stock worker's namespace (`email::`, `github::`, …), a description, typed request and response schemas | Rename under the worker's prefix; use or plug into the stock worker; a `Schema.Struct` with fields |
| `iii-permissions.yaml`: `version: 1`, `rules:` naming only the worker's functions | Correct or remove the line |
| `iii-permissions.yaml` denies `<worker>::on-config-change` when the worker has settings, and every event function | `- "!<worker>::on-config-change"` as the first rule |
| `skills/SKILL.md`: front matter `name` and `description`, `# <worker>`, then exactly `## When to Use`, `## Boundaries`, `## Functions` (and `## Observing events` when it hosts an event) | Reorder or rename the sections to that |
| `## Functions` lists every function that is not internal; no JSON blocks; under 120 lines | ``- `<id>` — what it is for`` per function |
| README: `# <worker>`, a paragraph, then `## Install` (`iii call compose::add worker=<worker>`, plus the workers of this repository it needs), a quickstart section, `## Configuration`; links out of the worker's folder are absolute | Put those three sections first, as `workers/greeter/README.md` does |
| README and skill name only functions the worker registers | Correct the id |
| A file-level `oxlint-disable` (in any `.ts` file of the repository) is on line 1 | Move it above the comments and imports; an import sort may have pushed it down |

The root `README.md`'s tables are written by `pnpm readme` from the workers' manifests; CI on `main` reruns it after every merge and commits the result, so nobody updates them by hand.
