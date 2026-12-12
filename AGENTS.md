# iii-workers

Workers for [iii](https://iii.dev), built for Signalbox. [CONTEXT.md](CONTEXT.md) defines the words; use them in code, docs and replies.

## This repository is public

Everything committed here is readable by anyone, old commits included. It holds worker code and docs that would help a stranger run these workers. Plans, hostnames, addresses, account names, personal notes and anything about one particular deployment stay out: the maintainer keeps private notes outside this repository. `pnpm check:public` catches the mechanical cases, including links to agent threads and notes on how the work was organised (who reviewed what, in what order, what comes later). What is private to one person, such as a name, lives in a list outside the repository that the check reads from `CHECK_PUBLIC_DENY`, `.public-deny` or `~/.config/iii-workers/public-deny`, whichever exists first; its first line says which it used. A line of that list may end with the files it does not apply to, ` !<glob>` each (`/word/i !workers/one/**`), for a word that is private in general but right in a worker about it; a title, a description or a commit message is always checked against the whole rule. CI cannot have that list, so run `pnpm check:public` locally before every push. A pull request's title, description and commit messages are public too: CI runs the built-in rules on them (`pnpm check:public --text <file|->`, `--commits <range>`), again whenever the description changes, so write them like the docs, saying what the change does and how it was proven, not who looked at it, where it ran or what comes after it. When it fails on a title, a description or a commit message, reword it; a marker is never the fix there. The rest is your judgement before every commit.

On the maintainer's machine they are in `~/Desktop/Personal_Projects/iii-private`; read its `AGENTS.md` first when it exists.

## iii is newer than your training

iii is pre-1.0 and renames things between minor versions. Before using an iii feature or another worker's functions, read its current page from https://iii.dev/docs/llms.txt or its README under https://github.com/iii-hq/workers. When the docs and the installed SDK types or binary `--help` disagree, the installed thing is right; note the disagreement in your report.

## How work is done here

- **A worker is one folder in `workers/`.** Start one with `pnpm new-worker <thing> "What it does."`: a renamed copy of `workers/greeter`, package `<thing>`, functions `<thing>::<verb>`. Name a worker for what it does (`reader`, `events`), and a service worker for its service (`todoist`); a vendor's product without a brand of its own is `<vendor>-<product>` (`google-drive`, `google-calendar`), while `gmail`, `jira`, `spotify` keep theirs, and bare nouns (`calendar`, `docs`, `notes`, the list in `scripts/templates.ts`) are left for layers; the scaffold refuses a name one of iii's own workers has, since an engine runs one worker per name. The package name is the worker's name; `pnpm pack-worker` fails where another place disagrees. A branch started before plain names still says `signalbox-<thing>`: rebase it, run `node scripts/rename-plain.ts`, `pnpm install`, and commit the result (`--check` says whether anything is left).
- **Workers follow iii's own conventions.** The layout matches the workers iii publishes: manifest, README, `skills/SKILL.md`, `iii-permissions.yaml`, `tests/`. Their rules are the source: [adding a worker](https://github.com/iii-hq/workers/blob/main/docs/sops/new-worker.md) and [writing the skill doc](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md). Read the skill-doc rules before writing a `SKILL.md`. `pnpm check:worker` holds the shape: manifest, permissions, skill, typed functions; [docs/iii-way.md](docs/iii-way.md) says where we differ from iii and why.
- **Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract, which a worker exports as `<package>/contracts`: add the callee as a `workspace:*` dependency and import it. Contracts import from `iii-effect/contract`, which needs no Node, so a worker's own page can import them too. Each invocation is one evlog wide event: put the business key and everything the handler learns on it with `yield* EvlogLogger` (`Effect.log*` lands there too). Test handlers on `testLayer`. A package's stand-ins that other packages' tests use are exported under `./testing` (`iii-effect-ui/testing`, `iii-effect-adapters/testing/database`); nothing else in its `tests/` is. A stand-in other workers test against is exported on purpose as a `testing` entry (`connect/testing`, `watching/testing`, `iii-effect-adapters/testing/database`); nothing else under `tests/` is public surface. The package [README](packages/iii-effect/README.md) is the reference. Before writing Effect code, read Effect 4 guidance: the `effect-v4` skill where your setup has one, else https://effect.website/llms.txt and the installed source in `node_modules/effect/src`.
- **An Effect module that stores, schedules, waits or leaves the process has an answer in [docs/effect-on-iii.md](docs/effect-on-iii.md).** Read its row before using one: a key-value store, a rate limit, a lock, a cron job, a queue, a stream, metrics, SQL, `Config`, AI tools and HTTP have adapters in `packages/iii-effect-adapters`, durable workflows run on `packages/iii-effect-workflow`, and automations (things moving through stages, with a person, a retry or a hold in the middle) are flows on `packages/iii-effect-flow`. Each adapter's README section says what it guarantees and what it does not. Say "recorded once, run at least once", never "exactly once".
- **A function that needs a model uses `effect/ai` through iii's router, holding no key.** `LanguageModel.generateText(...).pipe(Effect.provide(IiiLanguageModel.layer({ model })))`, with `IiiLanguageModel` from `iii-effect-adapters/language-model` and `model` a setting. A toolkit's handlers take a gate: `Layer.provide(kit.handlers, preCallHooks({ sessionId }))` from `iii-effect-adapters/tool-gate`, so a model's calls go through the pre-call hooks a harness agent's calls go through (the rest of what the harness does is listed in [docs/effect-on-iii.md](docs/effect-on-iii.md#5-ai)). A turn that outlives the invocation, waits for a person or is a conversation goes to `harness::send`. What a worker sends to the router is kept in the engine's traces by `llm-router`, whatever the worker's own `III_DISABLE_TRACE_PAYLOADS`: a worker that sends a person's content to a model says so in its README, and decides deliberately whether an agent may spend tokens through it without approval. [docs/effect-on-iii.md](docs/effect-on-iii.md#5-ai) says which side owns what.
- **A worker's skill is how an agent picks its functions.** `skills/SKILL.md` follows iii's [skill-doc rules](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md): front matter `name` (the worker's name) and a `description` saying what it solves and when to reach for it, which agents see on every turn; then `# <name>`, prose, `## When to Use`, `## Boundaries`, `## Functions` with every function one line each, and `## Observing events` when it hosts an event, with an example that runs on the pinned SDK. Name the arguments and failures that change what an agent does next; schemas stay in the contracts. Under 120 lines.
- **Anything a person might want to tune is a setting.** Declare it with `defineSettings` so it can be changed in iii while the worker runs: words, limits, intervals, schedules, models and switches belong in settings, while behaviour stays in code and secrets stay in iii's secrets worker, named by a `secret://NAME` setting. The package [README](packages/iii-effect/README.md#settings) has the details.
- **A function that acts in a person's name keeps to [`person-approval`](packages/person-approval).** Mark its contract with `onBehalf`: `"spends"` (their money), `"sends"` (anything to someone else as them) or `"acts_physically"` (anything it does in the physical world: unlocking a door, opening a garage, turning on a heater, which is neither money nor a message but needs the person as much) runs only on the person's approval of exactly that call, once: put `NeedsPersonApproval` among its failures, ask with `yield* requirePersonApproval(spec)` (or a quote store's `spend`, for a price that can move) before its handler does anything that reaches anyone, keep the amount among its arguments, give it a describe line (`approvalDescribe`) saying what, which account and how much, and put it in the deployment's approval-gate `always_ask`. Stock approval-gate keeps no receipt of a person's decision, so such a function refuses (`gate_without_receipts`, or `no_gate`) on every engine where a receipt-issuing gate is not running. A write that cannot act yet (its route is not built) declares what it would be, any of the five marks, plus `refuses: "…"` saying why, and is served by person-approval's `refusing(<contract>, (input) => <the refusal>)` and nothing else; `readOnly` never takes `refuses` (`defineFunction` throws). A spend, send or physical act keeps its `NeedsPersonApproval` failure and describe line. `refusing` answers the refusal (`NotOffered`, `NotPossible` or `NeedsAnotherRoute`, built purely from the input) and does nothing else, and may put the worker's own fields on the wide event through an optional note; once the route is built, `refuses` goes and what the mark requires is required again. Before the approval a handler may do only what reaches nobody: take the wide-event logger and write to it (`yield* EvlogLogger`, `log.set`, `log.info`, `log.warn`, `log.error`), log through Effect (`Effect.log…`, `Effect.annotateCurrentSpan`), bind consts from the input or from those, decode or encode its own input with a `Schema`, and check its input with a function the worker defines whose arrow body, every `return` and every branch (ternary arms, `if` returns) is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`, none of them calling anything else; anything else before it acts, yielded or not: any call of another worker, any client, any other `yield*`, and any code between the handler's arrow and its `Effect.gen`. Nothing may follow the approval call in its statement but `.pipe(Effect.tap…(…))`, which may note a refusal: anything else (a recovery such as `ignore` or `catch…`, a `flip`, a fork, a `when`, a timeout, a race) can let a refused call go on, so it fails, whether or not the proof's type would also stop it. A handler without a generator may follow it only with taps and what runs on its success (`andThen`, `flatMap`, `map`). The check enforces this by reading every handler `implement(<contract>, …)` in the worker's source, comments and strings left out, statement by statement up to the approval (a handler without a generator must start with it), and a refusing handler must hold no call of another worker, a client, `thePerson` or an approval. It reads text, not control flow: what a helper the handler calls does out of sight is not seen; its tokenizer takes strings and comments out by pattern, so a regex literal holding `"` or `//` can hide or fake code until a parser reads the source; and it sees only contracts `src/contracts.ts` exports, so the worker's own functions are defined there. An event (`private`) carries no mark; when it sends or spends, the public function that leads to it carries the mark and the approval. `"sends_to_person"` sends only to the person themselves and needs no approval: it takes the recipient from `thePerson(...)`, the account's own identity in Connect, never from an argument. Every other function that is not an event (`private`) is `readOnly: true` or carries `onBehalf`; `internal` and `visibility: ["app"]` hide a function, they let any caller in, so they exempt nothing: `"nobody_else"` for one that changes only the person's own things or the worker's own state, costs nothing and reaches nobody else. Which mark: `"nobody_else"` is the person's own data and settings (their tasks, playlists, notes) and the worker's own state; `"sends"` is anything another person sees or is told of (a calendar event with guests, a comment, a like or reaction, a share, an invite, a status change others see, a page in a shared space); `"spends"` is anything that charges the person. Model tokens a worker spends through iii's router are the operator's cost, not a purchase in the person's name, so `greeter::compose` is `"nobody_else"`. An admin action on another person's account (making them an admin, wiping their device, turning off their two-step verification) is never `"nobody_else"`: it changes someone else's things. It waits in the backlog until it gets a value of its own or a person's approval, and never takes `"nobody_else"` to shrink the list. A report about someone else to a platform (a phishing report, a reported video or file) is a send. The unmarked writes from before that rule are listed in `scripts/on-behalf-baseline.json`, which only shrinks: those that reach another person or spend money under `sendsOrSpends`, each with why (`check:worker` prints how many on every run), the rest under `backlog`. Mark a worker's writes and run `node scripts/on-behalf-baseline.ts`, which only removes; never add to it. `--all` admits every unmarked write into the file: only the integrator runs it, and `--since` fails a pull request whose baseline gained an entry. A new worker declares its writes and never enters the baseline. Pull-request CI runs it with `--since` against the merge base: it fails on an entry that appeared, and on a write that left either list other than by being marked `"spends"`, `"sends"`, `"acts_physically"` or `"sends_to_person"` (with or without `refuses`), whether it was marked `"nobody_else"` or `readOnly`, made an event, renamed or deleted, unless the same change adds a line for it to `scripts/on-behalf-exits.json` (`{ "id", "to", "why" }`, one per line: `to` is `nobody_else`, `readOnly`, `private`, `renamed:<new id>` or `deleted`, and must be what the code now says). Only a line the change itself adds counts, and a line added for a write that did not leave in that change fails. That file only grows: a removed or changed line fails; it is what a reviewer reads. Every run prints each write that left and how. The change that adds the baseline has no base to compare, so `--since` passes it. `requirePersonApproval` (and a quote store's `spend`, as `approval`) returns the proof, `PersonApproved<typeof contract>`: a kit that performs a spend or send takes it as an argument, so the type holds the pairing of approval and act, and checks it with `approvalOf`, which answers only for a proof that process issued; `check:worker`'s source check is what is left for a function that sends or spends directly. Test it with `person-approval/testing`'s stand-in for the gate: `allow` when the person says yes, `decide("person_denies", …)` when they say no, which refuses as `not_allowed`, the reason a real engine gives and the same as a hold's, since the gate's answer cannot tell them apart. `workers/sample-service` shows it.
- **What changed is an event, so automations can start from it.** A service worker offers what a person would want an automation to start from (something new, something changed, a state reached) as an event, the way iii's stock workers do: a private `<worker>::on-<thing>` function the worker raises with `raise` from `iii-effect` (always through the engine; a plain `call` of a function the worker hosts runs it in-process, and its observers lose it if the worker stops right after) and others observe, carrying what identifies the change and what is public about it, never private content (a message's text, an amount, a person's service-side account name, email or id; the person's own account label may go), so subscribers read the rest through the worker's functions. Where the service's webhooks can reach the engine, call it from the webhook handler; otherwise serve it with `changes()` from `iii-effect-adapters/changes`, which polls one request per tick from a cursor in `state`, only while something observes, backing off on refusals, its interval a setting. Name each under the README's `## Events` with what a subscriber may rely on (at least once while observed; dedupe on `event_id`), and, as settings, the number of attempts after which a change is passed over and how many may wait before a look is held. An event about content follows the nine rules in the adapter's [README](packages/iii-effect-adapters/README.md#changes), the one place they are written, which `changes()` gives: its `event_id` is the record and something of the service's that only grows (`updated_at`, a version), never a cursor, a sync token or the kind of change. `workers/sample-service` shows the polled form, `workers/greeter` the plain one.
- **A function can show its result to a person: give it a view.** Put one HTML file in the worker's `views/` and name it on the contract with `view: "<name>"`; MCP hosts that call the function draw it, reached through [`mcp-apps`](workers/mcp-apps). In the view, `iiiView()` hands over the result and calls the app's own functions by id. Mark one that changes nothing `readOnly: true`. `visibility: ["app"]` only hides a function from the model in MCP hosts: any worker, an agent's session and `iii call` still reach it, and `private: true` refuses the page and views too. For a function only the app itself calls (the worker, its page, its views), say `callers: "app"`, and `serve` refuses other workers and agents' sessions; beside `visibility: ["app"]`, say `callers: "any"` when another worker calling it is fine. Whoever reaches the app's `mcp-apps` address over HTTP, a worker included, still calls it as a view does, so it does nothing an MCP client of the app could not be allowed to do; the package README's [Who may call it](packages/iii-effect/README.md#who-may-call-it) says where else the check stops. Return real data in the output too. The package README's [Views](packages/iii-effect/README.md#views) section is the reference; `workers/greeter` has one.
- **What a person manages is a page in iii's console, built the way iii builds its own.** A worker's `ui/` holds it: `page.tsx` registers it with `setup(host)`, drawn with iii's components (`@iii-dev/console-ui`, never a look of our own), built by iii's driver in `ui/build.mjs`, served by `consolePage` in `src/index.ts`. Its state, reads and calls are Effect atoms from `iii-effect-ui`: `query(contract, input, refreshOn)` reads a function and reads it again whenever a function it names runs, `action(contract)` calls one, and `useAtom` drives any control that takes a value and a change callback, with no adapter. Keep atoms in `ui/src/state.ts`, free of React, and test them on `iii-effect-ui/testing`. A function only the page calls says `callers: "app"`, so another worker or an agent's session cannot call it directly. A page calls its own worker's functions only, and carries no other worker's contracts: never `connect::request`, nor anything that hands out a credential (a service's contracts take connect's failures and `account` from `connect/service-contract`). `pnpm check:worker` finds another worker's id written whole in the page's bundle, not one the page builds while it runs: it stops a careless import, and this sentence is the rule. A service's page shows connect's sign-in link through `whyNotOpen` (`connect/sign-in-link`). The package [README](packages/iii-effect-ui/README.md) is the reference; `workers/greeter` has a page, and `workers/sample-service` a service's.
- **Every function has typed input and output.** The contract's schemas become `request_format` and `response_format`; the registry page and every agent read them. Numbers are `Schema.Finite` or `Schema.Int`: `defineFunction` and `defineSettings` refuse `Schema.Number`, whose JSON form admits `"NaN"` and `"Infinity"`.
- **Extend with workers; the engine stays as shipped.** If something seems to need an engine change, stop and raise it with the maintainer.
- **One version line.** `iii-sdk` is pinned exactly and shares its minor version with the engine it runs against. Upgrade both in one change.
- **Prove it on a real engine.** A worker is done when `pnpm check`, `pnpm check:public`, `pnpm typecheck` and `pnpm test` pass and `pnpm call <function>` returns the right thing from this worktree's scratch engine (`pnpm engine`). `pnpm call` prints the trace id of the call it made; `pnpm call engine::logs::list '{"trace_id":"…"}'` shows the wide events of that call chain.
- **Proofs run on `pnpm engine`, never on a shared engine.** `pnpm engine` starts a scratch engine of the pinned iii in `.iii/engine`, on a free loopback port of this worktree's own, with state, storage (a local bucket), configuration and http (`--with <worker>` adds more), and writes its `III_URL` into `.env`; `pnpm engine stop` stops it. `pnpm call` and every worker's `dev` (through `--import ../../scripts/engine-check.ts`, on every watch restart too) refuse to start against an `III_URL` that is not that engine (a running `dev` is checked again on each restart, so stop it before `pnpm engine stop`): it must be `127.0.0.1` on the port the marker `.iii/engine/engine.json` names, and the process the marker names must be this worktree's iii engine, alive and listening there; port 49134 is reserved and always refused. A shared engine holds other people's sign-ins and keys, so only merged, independently read code goes on one; `III_ALLOW_SHARED_ENGINE=1` is for whoever applies that merged code, on that command's line alone: a `.env` that sets it is refused, and `pnpm engine` leaves it out.
- **iii's stock workers are the layer; ours slot in behind them.** Before building, read the layer map in [docs/iii-way.md](docs/iii-way.md). If a stock worker does the job, use it. If yours is a backend of a stock layer, plug in where that layer takes backends (a `provider-<x>` behind `llm-router`, a `judge-<x>` behind `judge`, a settings entry of `database` or `storage`, `auth::get_token` for logins). Never make other workers call yours instead of a stock function for the same job: `pnpm check:worker` refuses a function in a stock worker's namespace.
- **A service with its own MCP server comes in through iii's `mcp-client`,** not a worker of ours, unless that server lacks what is needed: [docs/mcp-servers.md](docs/mcp-servers.md) says how, and when a REST worker is still right.
- **A worker that needs another language's library ships a small program in it, and says what the machine must have.** Where the job is done only by a library of another language (`anki` runs Anki's own Python library), the worker keeps the program in a folder named for the language (`python/`), drives it as a child process over a line protocol, and `pnpm pack-worker` ships that folder in the bundle. Its packages are pinned in a lockfile with every package's hash (`python/requirements.txt`, from `uv pip compile --universal --generate-hashes`), installed with hashes required before the worker starts, never fetched at start. What starts it (the interpreter or a tool such as `uv`, the data folder, a secret's reference) belongs to the machine and comes from the worker's environment, never from a setting: any caller of `configuration::set` can change a setting, so a setting must never choose a program to run, a folder, or where a credential goes. The README says under Install what the machine needs, and CI installs it for the tests. `workers/anki` shows it; the templates do not, since most workers run nothing but their bundle.
- **A worker keeps its function payloads out of traces unless it says why not.** The SDK copies every function's input and output into the engine's traces, and its helpers copy every `fetch`'s address and query onto a span of their own. `import "iii-effect/private";` as the first import of `src/index.ts`, as `workers/sample-service` has it, turns both off: it sets `III_DISABLE_TRACE_PAYLOADS` whatever the environment says, and `layer()` then leaves `fetch` alone. Effect's own client span still records a request's address and query, redacting only a parameter given as a `Redacted` (as connect gives a key) and signed-URL names: put nothing of a person's in a URL that the span may keep without one. Never set or read the variable by hand, since `??=` lets a host's `0` turn the copying back on. A worker whose inputs and outputs hold nothing of a person's may leave payloads on, with the line `// Trace payloads stay on: <why>` in `src/index.ts` instead, as `workers/greeter` has it; `pnpm new-worker` turns that line into the import in every copy.
- **The templates are how a worker is built, and stay that way.** `workers/greeter` (`pnpm new-worker`) and `workers/sample-service` (`pnpm new-service`) show every convention here once; each README's last section, "What this template shows", says where. `pnpm check:templates` (in CI) scaffolds a fresh copy of each and runs every check on it untouched. A pull request that adds or changes a convention changes, in the same pull request, this file, both templates and their "What this template shows", and `pnpm check:worker` where a script can judge the rule. Existing workers follow through the check: its failure names the fix, so each thread fixes its own worker from the message; a change that is mechanical across many workers ships with a rerunnable codemod in `scripts/`, as `scripts/rename-plain.ts` did for the plain names.
- **Lint is ultracite on oxlint, with its optional presets on, and landmines.** `oxlint.config.ts` extends ultracite's `core`, `anti-slop` and `gdp`, `react` for pages (`**/ui/**/*.{ts,tsx}`, `packages/iii-effect-ui/src/**/*.{ts,tsx}`), and registers landmines' rules against shortcuts that make a check green without making it true (a mocked subject, a fixed sleep, a retried flake). Findings that were there when a rule was adopted are counted per file, in `lint-counts.json` for the presets and in each landmines rule's `allow`; the counts are exact, so `pnpm check` fails when a file has more findings than counted and when it has fewer (`pnpm lint:counts --lower` lowers the entry). A new finding is fixed, never counted: code you add meets every rule, tests and stand-ins included. Code moved to a new file takes its count along with `pnpm lint:counts --move <from> <to>`, never more than the old file lost. In a pull request, CI runs `pnpm lint:counts --since` against the merge base and fails when a count rose, a new one appeared, or an override or an `oxlint-disable` comment turned a landmines or preset rule off; a pull request whose count check fails fixes the finding. `pnpm lint:counts --adopt` raises counts: an integrator runs it on `main`'s replay of a merge, and when a rule set is adopted, never in a change of one's own. [docs/iii-way.md](docs/iii-way.md#lint-ultracites-presets) has the table. `ultracite init`, `ultracite upgrade` and turning a rule off are not for this repository, whatever ultracite's skill says: `lint-counts.json` and this file win over it.
- **Tests wait for what they assert and test the real thing.** `pnpm check` runs [@interfere/landmines](https://github.com/interfere-inc/landmines) (`oxlint.config.ts`): no fixed sleeps, no raised timeouts or retries, no test doubles of the subject, no processes started in a test body. A finding that is deliberate is counted in its rule's `allow`, never disabled; [docs/iii-way.md](docs/iii-way.md#lint-interferelandmines) says which rules are on, which are off and why.
- **Ultracite's hooks, skill and rules come with the repository.** After an agent writes or edits a file, Claude Code runs `scripts/agent-edit-hook.ts` (`.claude/settings.json`): ultracite's own `ultracite fix --hook` in the file's checkout, which hands back what it could not fix; a commit runs `ultracite fix` on what it stages, then `check:public` with the private list on the staged files and on the commit message (`lefthook.yml`, run from `.githooks/`, which `pnpm install` sets as the hooks folder; `pnpm check` is too slow for a hook and runs in CI). A hook that refuses a commit is answered by fixing the finding, or by asking; `--no-verify` is not for agents here; the ultracite skill is in `.agents/skills/ultracite`, linked for Claude Code from `.claude/skills/ultracite` and pinned in `skills-lock.json`; ultracite's rules are the block at the end of this file. A fresh clone or worktree gets all of it with `pnpm install`.
- **Secrets live outside the repository.** `.env` is ignored by git and holds the engine address, which `pnpm engine` writes; a secret belongs in iii's secrets worker, not there.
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
| `package.json` `scripts.dev` loads `scripts/engine-check.ts` before the worker (`--import`) | `node scripts/guard-dev.ts` |
| Every function: an id `<worker>::…` in kebab-case, never in a stock worker's namespace (`email::`, `github::`, …), a description, typed request and response schemas | Rename under the worker's prefix; use or plug into the stock worker; a `Schema.Struct` with fields |
| `iii-permissions.yaml`: `version: 1`, `rules:` naming only the worker's functions | Correct or remove the line |
| `iii-permissions.yaml` denies `<worker>::on-config-change` when the worker has settings, and every event function | `- "!<worker>::on-config-change"` as the first rule |
| `skills/SKILL.md`: front matter `name` and `description`, `# <worker>`, then exactly `## When to Use`, `## Boundaries`, `## Functions` (and `## Observing events` when it hosts an event) | Reorder or rename the sections to that |
| `## Functions` lists every function that is not internal; no JSON blocks; under 120 lines | ``- `<id>` — what it is for`` per function |
| README: `# <worker>`, a paragraph, then `## Install` (`iii call compose::add worker=<worker>`, plus the workers of this repository it needs), a quickstart section, `## Configuration`; links out of the worker's folder are absolute | Put those three sections first, as `workers/greeter/README.md` does |
| README and skill name only functions the worker registers | Correct the id |
| `src/index.ts` imports `iii-effect/private` first, or says `// Trace payloads stay on: <why>` (and does not import it); `III_DISABLE_TRACE_PAYLOADS` is never set or read by hand in `src/` | `import "iii-effect/private";` as the first import of `src/index.ts`, the hand-written line removed (`node scripts/trace-payloads-codemod.ts` does both) |
| An import from `iii-effect` whose names are all available from `iii-effect/contract` imports from `iii-effect/contract`; a worker with a `ui/` has a `src/contracts.ts` that bundles for a browser | `node scripts/contract-imports.ts`; keep modules that need Node out of the contracts. `pnpm check:imports` holds the same for `packages/` in CI |
| A function marked `onBehalf: "spends"`, `"sends"` or `"acts_physically"` calls `requirePersonApproval(<contract>)` or a quote store's `spend(<contract>, …)` in every handler of it, with only the logger, Effect's log, consts from the input, a decode of the input and a check of the input (every return and branch exactly `Effect.void` or `Effect.fail(new …)`) before it, and nothing but `.pipe(Effect.tap…(…))` after the call in its statement, or says `refuses: "…"` and is served by `refusing(<contract>, …)`, which reaches no worker, person, approval or backend client in its source, and has `NeedsPersonApproval` among its failures and a describe line; one marked `"sends_to_person"` calls `thePerson`; any write that says `refuses` is served by `refusing(<contract>, …)` alone; a function that asks for approval is marked one of those three | The fix the message names; `packages/person-approval/README.md` |
| The worker's own functions are defined in what `src/contracts.ts` exports (an id written in a `defineFunction` elsewhere, as a string or a constant, fails; one built while the worker runs is not seen) | Export its contract from `src/contracts.ts` |
| Every function that is not `readOnly: true` or `private` carries `onBehalf`, unless `scripts/on-behalf-baseline.json` lists it (under `sendsOrSpends` with why, or `backlog`); a listed function that is marked or gone fails too | `onBehalf` in its contract (`"nobody_else"` when it changes only the person's own things or the worker's own state, costs nothing and reaches nobody else), or `readOnly: true`; then `node scripts/on-behalf-baseline.ts` |
| A function marked `visibility: ["app"]` says who may call it | `callers: "app"` (only the worker, its page and its views) or `callers: "any"` on its contract |
| A worker's page holds no other worker's function ids: its own, and the browser handlers it registers (`iii::`, `iii-effect-ui::`) | Import what the page needs from a module that defines no other worker's functions; a service's failures and account field come from `connect/service-contract` |
| A worker's page reaches Effect only through its modules (`effect/Schema`), never a barrel (`effect`, `effect/reactivity`) | `node scripts/effect-imports.ts <file>…` on the files it names |
| README `## Events` names only events (`…::on-<what>`) the worker registers, private and with typed fields; a worker using `changes()` has the section | Define the event as `private: true` with a `Schema.Struct`; add `## Events` as `workers/sample-service/README.md` has it |
| A worker raises its own events (`<worker>::on-…`, private) with `raise`, never `call` (by its binding or its id as a string), nor through a helper that calls whichever event it is given; the workers on `scripts/raise-pending.ts` still do, and come off it as they move | `node scripts/raise-events.ts`; a worker on the list: `node scripts/raise-events.ts <worker>`, then take it off |
| A file-level `oxlint-disable` (in any `.ts` file of the repository) is on line 1 | Move it above the comments and imports; an import sort may have pushed it down |

The root `README.md`'s tables are written by `pnpm readme` from the workers' manifests; CI on `main` reruns it after every merge and commits the result, so nobody updates them by hand.

## Ultracite's own rules, below

The block below is copied from what `ultracite init` writes, and is not regenerated here: it is ultracite's general standard for TypeScript, kept as ultracite ships it. Everything above wins where they meet. In worker code that is Effect: a failure is a typed error yielded in `Effect.gen` (`Schema.TaggedError`), not a thrown `Error`, and async work is an Effect, not `async` with `try`/`catch`.

# Ultracite Code Standards

This project uses **Ultracite**, a zero-config preset that enforces strict code quality standards through automated formatting and linting.

## Quick Reference

- **Format code**: `pnpm exec ultracite fix`
- **Check for issues**: `pnpm exec ultracite check`
- **Diagnose setup**: `pnpm exec ultracite doctor`

Oxlint + Oxfmt (the underlying engine) provides robust linting and formatting. Most issues are automatically fixable.

---

## Core Principles

Write code that is **accessible, performant, type-safe, and maintainable**. Focus on clarity and explicit intent over brevity.

### Type Safety & Explicitness

- Use explicit types for function parameters and return values when they enhance clarity
- Prefer `unknown` over `any` when the type is genuinely unknown
- Use const assertions (`as const`) for immutable values and literal types
- Leverage TypeScript's type narrowing instead of type assertions
- Use meaningful variable names instead of magic numbers - extract constants with descriptive names

### Modern JavaScript/TypeScript

- Write functions as arrow functions assigned to `const`, and define them above where they're used
- Prefer `for...of` loops over `.forEach()` and indexed `for` loops
- Use optional chaining (`?.`) and nullish coalescing (`??`) for safer property access
- Prefer template literals over string concatenation
- Use destructuring for object and array assignments
- Use `const` by default, `let` only when reassignment is needed, never `var`

### Async & Promises

- Always `await` promises in async functions - don't forget to use the return value
- Use `async/await` syntax instead of promise chains for better readability
- Handle errors appropriately in async code with try-catch blocks
- Don't use async functions as Promise executors

### React & JSX

- Use function components over class components
- Call hooks at the top level only, never conditionally
- When a hook dependency rule fires, first check whether the effect is needed, and whether adding the dependency changes when it runs
- Use the `key` prop for elements in iterables (prefer unique IDs over array indices)
- Nest children between opening and closing tags instead of passing as props
- Don't define components inside other components
- In JSX, work out a multi-way condition in a variable or helper above the `return`, not in a chain of ternaries

### Accessibility

- Use semantic HTML first; add ARIA only when no native element fits
- Provide meaningful alt text for images
- Use proper heading hierarchy
- Add labels for form inputs
- Make anything clickable a `<button>` or a link, so it works from the keyboard; don't add key handlers to a `<div>`
- Use semantic elements (`<button>`, `<nav>`, etc.) instead of divs with roles

### Error Handling & Debugging

- Remove `console.log`, `debugger`, and `alert` statements from production code
- Throw `Error` objects with descriptive messages, not strings or other values
- Use `try-catch` blocks meaningfully - don't catch errors just to rethrow them
- Prefer early returns over nested conditionals for error cases

### Code Organization

- Keep functions focused and under reasonable cognitive complexity limits
- Extract complex conditions into well-named boolean variables
- Use early returns to reduce nesting, and put braces around every `if` body, including a one-line guard
- Use a single ternary for a choice between two values. For three or more outcomes, use early returns or a lookup; never nest ternaries
- Group related code together and separate concerns
- Avoid import cycles; move shared code into a module both sides import
- Don't leave TODO or FIXME comments in new code. For an existing one, do the task, delete it if it's done, or leave it; never reword it to get past the linter

### Security

- Add `rel="noopener noreferrer"` when using `target="_blank"` on links
- Avoid `dangerouslySetInnerHTML` unless absolutely necessary
- Don't use `eval()` or assign directly to `document.cookie`
- Validate and sanitize user input

### Performance

- Avoid spread syntax in accumulators within loops
- Use top-level regex literals instead of creating them in loops, unless the regex has the `g` or `y` flag (a shared one keeps its position between calls)
- Avoid barrel files (index files that only re-export other modules) inside an app; a package's entry point is fine
- Use proper image components (e.g., Next.js `<Image>`) over `<img>` tags

### Framework-Specific Guidance

**Next.js:**

- Use Next.js `<Image>` component for images
- Use `next/head` or App Router metadata API for head elements
- Use Server Components for async data fetching instead of async Client Components

**React 19+:**

- Use ref as a prop instead of `React.forwardRef`

**Solid/Svelte/Vue/Qwik:**

- Use `class` and `for` attributes (not `className` or `htmlFor`)

---

## Testing

- Write assertions inside `it()` or `test()` blocks
- Avoid done callbacks in async tests - use async/await instead
- Don't use `.only` or `.skip` in committed code
- Keep test suites reasonably flat - avoid excessive `describe` nesting

## When Oxlint + Oxfmt Can't Help

Oxlint + Oxfmt will catch most mechanical issues automatically. Focus your attention on:

1. **Business logic correctness** - Oxlint + Oxfmt can't validate your algorithms
2. **Meaningful naming** - Use descriptive names for functions, variables, and types
3. **Architecture decisions** - Component structure, data flow, and API design
4. **Edge cases** - Handle boundary conditions and error states
5. **User experience** - Accessibility, performance, and usability considerations
6. **Documentation** - Add comments for complex logic, but prefer self-documenting code

---

Most formatting and common issues are automatically fixed by Oxlint + Oxfmt. Run `pnpm exec ultracite fix` before committing to ensure compliance.
