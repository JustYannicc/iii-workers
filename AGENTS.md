# iii-workers

Workers for [iii](https://iii.dev), built for Signalbox. [CONTEXT.md](CONTEXT.md) defines the words; use them in code, docs and replies.

This file holds what every change needs. The rest is one page per kind of work, under [Read first](#read-first): open the page before the first edit of that kind, since some of its rules no check holds.

## This repository is public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment stay out: the maintainer keeps private notes outside this repository. A pull request's title, description and commit messages are public too: write them like the docs, saying what the change does and how it was proven, not who looked at it, where it ran or what comes after it.

Run `pnpm check:public` before every push. It catches the mechanical cases, and only a local run knows the private list, which CI cannot have; the rest is your judgement before every commit. When it fails on a title, a description or a commit message, reword it; a marker is never the fix there. [docs/checks.md](docs/checks.md#what-may-be-public) has the details.

On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.

## iii is newer than your training

iii is pre-1.0 and renames things between minor versions. Before using an iii feature or another worker's functions, read its current page from https://iii.dev/docs/llms.txt or its README under https://github.com/iii-hq/workers. When the docs and the installed SDK types or binary `--help` disagree, the installed thing is right; note the disagreement in your report.

## Read first

| Before you | Read |
| --- | --- |
| build a worker, or replace something iii has | the layer map in [docs/iii-way.md](docs/iii-way.md), which also says where we differ from iii and why |
| add a worker, or give one a function, a setting, a skill, an event, a watch, a view, a connection, a model, a container or a program in another language; poll a service; keep anything about a person's account; send a value in a request path; upgrade `iii-sdk` | that section of [docs/worker-conventions.md](docs/worker-conventions.md) |
| write or change a function that changes anything, or one that looks at who calls it | [docs/acting-for-a-person.md](docs/acting-for-a-person.md), then [`person-approval`](packages/person-approval/README.md) |
| store, schedule, wait or leave the process from Effect | its row in [docs/effect-on-iii.md](docs/effect-on-iii.md) |
| write Effect | the `effect-v4` skill where your setup has one, else https://effect.website/llms.txt and the installed source in `node_modules/effect/src`; [`iii-effect`](packages/iii-effect/README.md) for contracts, handlers, settings and tests |
| touch a worker's page in the console | [docs/console-pages.md](docs/console-pages.md), then [`iii-effect-ui`](packages/iii-effect-ui/README.md) |
| write a `SKILL.md` | iii's [skill-doc rules](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md) |
| name or describe a setting | [docs/setting-words.md](docs/setting-words.md) |
| connect a service that has its own MCP server | [docs/mcp-servers.md](docs/mcp-servers.md) |
| change what `workers/pools` stores | [docs/previous-release.md](docs/previous-release.md) |
| write a test or a stand-in, keep a finding, move code that has counted ones, or wonder how a check or `pnpm engine` works | [docs/checks.md](docs/checks.md) |
| land a stack, or change a workflow, a pin, the lint configuration, the checks' own code or the lander | [docs/landing.md](docs/landing.md) |
| publish | [docs/publishing.md](docs/publishing.md) |

Every rule `pnpm check:worker` holds, with its fix, is in [docs/check-worker.md](docs/check-worker.md). Each failure prints the same fix, so there is no need to read it ahead.

## Building

- **iii's stock workers are the layer; ours slot in behind them.** If a stock worker does the job, use it. If yours is a backend of a stock layer, plug in where that layer takes backends. Never make other workers call yours instead of a stock function for the same job.
- **Extend with workers; the engine stays as shipped.** If something seems to need an engine change, stop and raise it with the maintainer.
- **A worker is one folder in `workers/`.** Start one with `pnpm new-worker <thing> "What it does."`, or `pnpm new-service` for an outside service. `workers/greeter` and `workers/sample-service` are what they copy, and show every convention once; each README's last section, "What this template shows", says where. A change to a convention changes the page that holds it, both templates and, where a script can judge it, `pnpm check:worker`, in the same pull request.
- **Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract, which a worker exports as `<package>/contracts`: add the callee as a `workspace:*` dependency and import it. Put the business key and everything the handler learns on the invocation's wide event with `yield* EvlogLogger`.
- **Every function has typed input and output.** Numbers are `Schema.Finite` or `Schema.Int`. A public one's `title` is what a person calls it.
- **Say "recorded once, run at least once", never "exactly once".**
- **Every function is `readOnly: true` (it changes nothing), an event (`private`), or carries `onBehalf`, which says whom it reaches.** `"spends"`, `"sends"`, `"acts_physically"` and `"deletes_for_good"` run only on the person's approval of exactly that call, once; the page has the two cases that ask nobody themselves (`calledBy`, `approvedBy`). When it cannot tell whom it reaches it is `"sends"`; when it cannot tell whether what it takes comes back it is `"deletes_for_good"`. The baseline of unmarked writes in `scripts/on-behalf/` only shrinks: never add to it.
- **A function that needs a model goes through iii's router, holding no key,** and the worker's README says so when it sends a person's content there: `llm-router` keeps what it is sent in the engine's traces, whatever the worker's own switch says.
- **Anything a person might want to tune is a setting,** declared with `defineSettings`. Behaviour stays in code. Secrets stay in iii's secrets worker, named by a `secret://NAME` setting. A program to run, a folder, or where a credential goes is never a setting, since any caller of `configuration::set` can change one: it comes from the worker's environment.
- **A person's content stays out of traces and logs.** `import "iii-effect/private";` is the first import of `src/index.ts`, or that file says why payloads stay on. A person's words in a request path go through connect's `params`. A log line names a failure (`failureName`), never quotes it.
- **An answer that holds a credential says `returnsCredential`,** whatever its field is called: the check goes by the name.
- **An event carries what identifies a change, never private content:** no message text, amount, or service-side account name, email or id. Raise it with `raise`, never a plain `call`.
- **What a worker keeps about an account goes when the person removes it,** through `forgetsRemoved`.
- **A page calls its own worker's functions only,** and never anything that hands out a credential. What only the page calls says `callers: "app"`; `visibility: ["app"]` hides a function and keeps nobody out.
- **A pool's stored data stays readable for the previous release.** When `workers/pools/tests/previous-release.test.ts` fails, split the change; never move the commit to make it pass.
- **One version line.** `iii-sdk` is pinned exactly and shares its minor version with the scratch engine; upgrade both in one change.
- **Upstream:** [docs/upstream.md](docs/upstream.md) lists what of `iii-effect` belongs in evlog or iii; update it when you hit an SDK or evlog limit.
- The root `README.md`'s tables are written by `pnpm readme`, which CI runs on `main` after every merge; nobody updates them by hand.

## Engines and secrets

- **Proofs run on `pnpm engine`, never on a shared engine.** It starts a scratch engine of the pinned iii on a loopback port of this worktree's own and writes its `III_URL` into `.env`; `pnpm engine stop` stops it. `pnpm call` and every worker's `dev` refuse any other engine.
- **An `iii` command run directly has none of these checks,** so give it the address every time: `iii call --engine <III_URL from .env>`. Without one it uses `127.0.0.1:49134`, which can lead to an engine in use.
- A shared engine holds other people's sign-ins and keys, so only merged, independently read code goes on one. `III_ALLOW_SHARED_ENGINE=1` is for whoever applies that merged code, on that command's line alone.
- **An agent never passes `--show-payload` and never puts a secret's value in a command;** values come from a file a person or the secret card wrote.
- **Secrets live outside the repository.** `.env` is ignored by git and holds the engine address; a secret belongs in iii's secrets worker, not there.

## Checking

- **A worker is done when** `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from this worktree's scratch engine. `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of that call chain.
- **Heavy runs share a few slots on the machine,** and wait when none is free. On a branch, `pnpm check`, `typecheck` and `test` run only on what the change can affect; `--all` runs everything.
- **The type check is `pnpm typecheck`,** or `pnpm typecheck workers/<name>` for one package, never `tsc` or a package's own `typecheck` by hand. A diagnostic kept on purpose is `// @effect-diagnostics-next-line <rule>:off -- <why>` on the line before, counted in `scripts/lint-directives.ts`.
- **A new lint finding is fixed, never counted or disabled.** Code you add meets every rule, tests and stand-ins included. `pnpm lint:counts --lower` lowers a count, `--move <from> <to>` takes it along with moved code, and `--adopt` is the integrator's alone. `ultracite init`, `ultracite upgrade` and turning a rule off are not for this repository, whatever ultracite's skill says.
- **Tests run on Vitest,** assert with `node:assert/strict`, wait for what they assert and test the real thing: no fixed sleeps, raised timeouts, retries or doubles of the subject. Test handlers on `testLayer`; another package's stand-ins come from its `testing` entry, imported from `tests/` only.
- **A hook that refuses a commit is answered by fixing the finding, or by asking.** `--no-verify` is not for agents here. A fresh clone or worktree gets the hooks with `pnpm install`.
- Ultracite's general standard is in its skill, `.agents/skills/ultracite/references/code-standards.md`. This repository's rules win where they meet: in worker code a failure is a typed error yielded in `Effect.gen` (`Schema.TaggedError`), not a thrown `Error`, and async work is an Effect, not `async` with `try`/`catch`.

## Landing

- **A thread merges its own pull request only through the lander: `pnpm land <number>`, then end the turn.** Run it once every check on the head has passed. It needs no full gates on this machine before it, since the lander proves the change on main's tip.
- Watch the pull request: its merge, or the lander's comment `Not landed at <head>: <why>.`, is the answer. That comment, a push, or three days without landing takes it out of the queue; `pnpm land` queues it again, and `pnpm land <number> --cancel` takes it out.
- Stacked pull requests land bottom first. Nobody dissolves a stack by hand.
- **Some changes are merged by hand, after an independent read of exactly the commit that is merged:** workflows, pins, the lint configuration, and the code that checks or lands a change. `pnpm land` or the by-hand check says so; [docs/landing.md](docs/landing.md#merged-by-hand) says how. Nothing else merges into main.
- **Publishing** happens only in the `Publish` workflow, after the maintainer approves the run. A pull request that changes a published worker raises its `version` by hand.

## Keeping this file short

Every agent loads this file on every start, so a line here has to be one that most changes need, or one whose breach does damage no check stops. Anything else goes on the page of its subject, and a new page gets its line under [Read first](#read-first). `scripts/agent-guide.test.ts` holds the size and the links.
