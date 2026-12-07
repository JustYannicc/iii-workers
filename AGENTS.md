# iii-workers

Workers for [iii](https://iii.dev), built for Signalbox. [CONTEXT.md](CONTEXT.md) defines the words; use them in code, docs and replies.

## This repository is public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment stay out: the maintainer keeps private notes outside this repository. `pnpm check:public` catches the mechanical cases (a maintainer adds their own host names to the untracked `.public-deny`); the rest is your judgement before every commit.

On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.

## iii is newer than your training

iii is pre-1.0 and renames things between minor versions. Before using an iii feature or another worker's functions, read its current page from https://iii.dev/docs/llms.txt or its README under https://github.com/iii-hq/workers. When the docs and the installed SDK types or binary `--help` disagree, the installed thing is right; note the disagreement in your report.

## How work is done here

- **A worker is one folder in `workers/`.** Start one with `pnpm new-worker <thing> "What it does."`: a renamed copy of `workers/hello`, package `signalbox-<thing>` (registry names are global), functions `<thing>::<verb>`. The package name is the worker's name; `pnpm pack-worker` fails where another place disagrees.
- **Workers follow iii's own conventions.** The layout matches the workers iii publishes: manifest, README, `skills/SKILL.md`, `iii-permissions.yaml`, `tests/`. Their rules are the source: [adding a worker](https://github.com/iii-hq/workers/blob/main/docs/sops/new-worker.md) and [writing the skill doc](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md). Read the skill-doc rules before writing a `SKILL.md`.
- **Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract, which a worker exports as `<package>/contracts`: add the callee as a `workspace:*` dependency and import it. Each invocation is one evlog wide event: put the business key and everything the handler learns on it with `yield* EvlogLogger` (`Effect.log*` lands there too). Test handlers on `testLayer`. The package [README](packages/iii-effect/README.md) is the reference. Before writing Effect code, read Effect 4 guidance: the `effect-v4` skill where your setup has one, else https://effect.website/llms.txt and the installed source in `node_modules/effect/src`.
- **An Effect module that stores, schedules, waits or leaves the process has an answer in [docs/effect-on-iii.md](docs/effect-on-iii.md).** Read its row before using one: a key-value store, a rate limit, a lock, a cron job, a queue, a stream, metrics, SQL, `Config`, AI tools and HTTP have adapters in `packages/iii-effect-adapters`, and durable workflows run on `packages/iii-effect-workflow`. Each adapter's README section says what it guarantees and what it does not. Say "recorded once, run at least once", never "exactly once".
- **Anything a person might want to tune is a setting.** Declare it with `defineSettings` so it can be changed in iii while the worker runs: words, limits, intervals, schedules, models and switches belong in settings, while behaviour stays in code and secrets stay in iii's secrets worker, named by a `secret://NAME` setting. The package [README](packages/iii-effect/README.md#settings) has the details.
- **A function can show its result to a person: give it a view.** Put one HTML file in the worker's `views/` and name it on the contract with `view: "<name>"`; MCP hosts that call the function draw it, reached through [`signalbox-door`](workers/door). In the view, `iiiView()` hands over the result and calls the app's own functions by id. Mark a function only its views call `visibility: ["app"]`, and one that changes nothing `readOnly: true`. Return real data in the output too. The package README's [Views](packages/iii-effect/README.md#views) section is the reference; `workers/hello` has one.
- **Every function has typed input and output.** The contract's schemas become `request_format` and `response_format`; the registry page and every agent read them. Numbers are `Schema.Finite` or `Schema.Int`: `defineFunction` and `defineSettings` refuse `Schema.Number`, whose JSON form admits `"NaN"` and `"Infinity"`.
- **Extend with workers; the engine stays as shipped.** If something seems to need an engine change, stop and raise it with the maintainer.
- **One version line.** `iii-sdk` is pinned exactly and shares its minor version with the engine it runs against. Upgrade both in one change.
- **Prove it on a real engine.** A worker is done when `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from the engine in `III_URL`. `pnpm call` prints the trace id of the call it made; `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of that call chain.
- **Look before building.** iii ships about 120 workers. Check the registry and the workers repository for an existing one before writing new code.
- **Secrets live outside the repository.** `.env` holds only the engine address and is ignored by git.
- **Publishing:** read [docs/publishing.md](docs/publishing.md) when a worker is going onto the iii registry.
- **Upstream:** [docs/upstream.md](docs/upstream.md) lists what of `iii-effect` belongs in evlog or iii; update it when you hit an SDK or evlog limit.
