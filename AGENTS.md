# iii-workers

Workers for [iii](https://iii.dev), built for Signalbox. [CONTEXT.md](CONTEXT.md) defines the words; use them in code, docs and replies.

## This repository is public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment go in the maintainer's private repository. `pnpm check:public` catches the mechanical cases; the rest is your judgement before every commit.

On the maintainer's machine that private repository is `~/Desktop/Personal_Projects/iii-private`. When it exists, read its `AGENTS.md` before starting work: it holds the plan, the running engine and the build order.

## iii is newer than your training

iii is pre-1.0 and renames things between minor versions. Before using an iii feature or another worker's functions, read its current page from https://iii.dev/docs/llms.txt or its README under https://github.com/iii-hq/workers. When the docs and the installed SDK types or binary `--help` disagree, the installed thing is right; note the disagreement in your report.

## How work is done here

- **A worker is one folder in `workers/`.** Start by copying `workers/hello`. Name the package `signalbox-<thing>` (registry names are global) and its functions `<thing>::<verb>`.
- **Workers follow iii's own conventions.** The layout matches the workers iii publishes: manifest, README, `skills/SKILL.md`, `iii-permissions.yaml`, `tests/`. Their rules are the source: [adding a worker](https://github.com/iii-hq/workers/blob/main/docs/sops/new-worker.md) and [writing the skill doc](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md). Read the skill-doc rules before writing a `SKILL.md`.
- **Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract. Each invocation is one evlog wide event: put everything the handler learns on it with `yield* EvlogLogger` (`Effect.log*` lands there too). The package [README](packages/iii-effect/README.md) is the reference; read the `effect-v4` skill before writing Effect code.
- **Every function has typed input and output.** The contract's schemas become `request_format` and `response_format`; the registry page and every agent read them.
- **Extend with workers; the engine stays as shipped.** If something seems to need an engine change, stop and raise it with the maintainer.
- **One version line.** `iii-sdk` is pinned exactly and shares its minor version with the engine it runs against. Upgrade both in one change.
- **Prove it on a real engine.** A worker is done when `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from the engine in `III_URL`. `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of one call chain.
- **Look before building.** iii ships about 120 workers. Check the registry and the workers repository for an existing one before writing new code.
- **Secrets live outside the repository.** `.env` holds only the engine address and is ignored by git.
- **Publishing:** read [docs/publishing.md](docs/publishing.md) when a worker is going onto the iii registry.
- **Upstream:** [docs/upstream.md](docs/upstream.md) lists what of `iii-effect` belongs in evlog or iii; update it when you hit an SDK or evlog limit.
