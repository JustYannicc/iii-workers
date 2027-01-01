# What a worker keeps to

One section per subject, each read when a worker touches it. [effect-on-iii.md](effect-on-iii.md) and `iii-effect`'s [README](../packages/iii-effect/README.md) are the references for the code, [check-worker.md](check-worker.md) for what the check holds.

## Starting and naming

**A worker is one folder in `workers/`.** Start one with `pnpm new-worker <thing> "What it does."`: a renamed copy of `workers/greeter`, package `<thing>`, functions `<thing>::<verb>`.

Name a worker for what it does (`reader`, `events`), and a service worker for its service (`todoist`); a vendor's product without a brand of its own is `<vendor>-<product>` (`google-drive`, `google-calendar`), while `gmail`, `jira`, `spotify` keep theirs, and bare nouns (`calendar`, `docs`, `notes`, the list in `scripts/templates.ts`) are left for layers, which are tagged `layer` and started with `--layer`, their backends named `<layer>-<backend>` when they are only a backend (`messages-bridges`) and keeping their service's name when they have functions of their own; the scaffold refuses a name one of iii's own workers has, since an engine runs one worker per name. The package name is the worker's name; `pnpm pack-worker` fails where another place disagrees.

## The templates

**The templates are how a worker is built, and stay that way.** `workers/greeter` (`pnpm new-worker`) and `workers/sample-service` (`pnpm new-service`) show every convention here once; each README's last section, "What this template shows", says where. `pnpm check:templates` (in CI) scaffolds a fresh copy of each and runs every check on it untouched. A pull request that adds or changes a convention changes, in the same pull request, the page that holds it (or `AGENTS.md`), both templates and their "What this template shows", and `pnpm check:worker` where a script can judge the rule. Existing workers follow through the check: its failure names the fix, so each thread fixes its own worker from the message; a change that is mechanical across many workers ships with a rerunnable codemod in `scripts/`, deleted once no open branch needs it.

## iii's own conventions

**Workers follow iii's own conventions.** The layout matches the workers iii publishes: manifest, README, `skills/SKILL.md`, `iii-permissions.yaml`, `tests/`. Their rules are the source: [adding a worker](https://github.com/iii-hq/workers/blob/main/docs/sops/new-worker.md) and [writing the skill doc](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md). Read the skill-doc rules before writing a `SKILL.md`. `pnpm check:worker` holds the shape: manifest, permissions, skill, typed functions; [docs/iii-way.md](iii-way.md) says where we differ from iii and why.

A README is for whoever installs and calls the worker, so it lists no source files. A file whose name does not say what it is for says so in a comment at its top.

## Behind a stock worker

**iii's stock workers are the layer; ours slot in behind them.** Before building, read the layer map in [docs/iii-way.md](iii-way.md). If a stock worker does the job, use it. If yours is a backend of a stock layer, plug in where that layer takes backends (a `provider-<x>` behind `llm-router`, a `judge-<x>` behind `judge`, a settings entry of `database` or `storage`, `auth::get_token` for logins). Never make other workers call yours instead of a stock function for the same job: `pnpm check:worker` refuses a function in a stock worker's namespace (a `provider-<id>` worker's own `provider::<id>::…` aside, where the router calls it).

**A service with its own MCP server comes in through iii's `mcp-client`,** not a worker of ours, unless that server lacks what is needed: [docs/mcp-servers.md](mcp-servers.md) says how, and when a REST worker is still right.

## Contracts and handlers

**Workers are Effect 4, logged with evlog, through `packages/iii-effect`.** A function is a contract (`defineFunction` with input, output and error schemas), a handler (`implement`, returning an Effect), served with `serve` on `layer`. Calls go through `call` with the callee's contract, which a worker exports as `<package>/contracts`: add the callee as a `workspace:*` dependency and import it.

Contracts import from `iii-effect/contract`, which needs no Node, so a worker's own page can import them too. Each invocation is one evlog wide event: put the business key and everything the handler learns on it with `yield* EvlogLogger` (`Effect.log*` lands there too).

Test handlers on `testLayer`. A package's stand-ins that other packages' tests use are exported under `./testing` (`iii-effect-ui/testing`, `iii-effect-adapters/testing/database`); nothing else in its `tests/` is. A stand-in other workers test against is exported on purpose as a `testing` entry (`connect/testing`, `watching/testing`, `iii-effect-adapters/testing/database`); nothing else under `tests/` is public surface. The package [README](../packages/iii-effect/README.md) is the reference.

Before writing Effect code, read Effect 4 guidance: the `effect-v4` skill where your setup has one, else https://effect.website/llms.txt and the installed source in `node_modules/effect/src`.

**Every function has typed input and output.** The contract's schemas become `request_format` and `response_format`; the registry page and every agent read them. A public one's `title` is what a person calls it. Numbers are `Schema.Finite` or `Schema.Int`: `defineFunction` and `defineSettings` refuse `Schema.Number`, whose JSON form admits `"NaN"` and `"Infinity"`.

**An Effect module that stores, schedules, waits or leaves the process has an answer in [docs/effect-on-iii.md](effect-on-iii.md).** Read its row before using one: a key-value store, a rate limit, a lock, a cron job, a queue, a stream, metrics, SQL, `Config`, AI tools and HTTP have adapters in `packages/iii-effect-adapters`, durable workflows run on `packages/iii-effect-workflow`, and automations (things moving through stages, with a person, a retry or a hold in the middle) are flows on `packages/iii-effect-flow`. Each adapter's README section says what it guarantees and what it does not. Say "recorded once, run at least once", never "exactly once".

## What an answer leaves out

**An answer that leaves something out says so in a field.** A list takes `limit` and `cursor` and returns `next_cursor` (pass it back as `cursor`, `null` means that was all). If an account or service did not answer, or an item could not be read, say which and why. A description or a log line alone leaves the caller guessing.

Keep an answer under about 100 KB of JSON: a larger one may never reach the agent that asked. iii's [harness](https://github.com/iii-hq/workers/blob/main/harness/src/call.rs) counts an ordinary JSON answer twice, as text and as data, and above [`max_result_bytes`](https://github.com/iii-hq/workers/tree/main/harness) (256 KiB by default) a notice takes its place.

When a call is accepted but cannot take effect yet, say why in the answer, for instance that a watch's look is switched off or an account needs to sign in again.

## The skill

**A worker's skill is how an agent picks its functions.** `skills/SKILL.md` follows iii's [skill-doc rules](https://github.com/iii-hq/workers/blob/main/DOCUMENTATION_GUIDELINES.md): front matter `name` (the worker's name) and a `description` saying what it solves and when to reach for it, which agents see on every turn; then `# <name>`, prose, `## When to Use`, `## Boundaries`, `## Functions` with every function one line each, and `## Observing events` when it hosts an event, with an example that runs on the pinned SDK. Name the arguments and failures that change what an agent does next; schemas stay in the contracts. Under 120 lines.

## Settings

**Anything a person might want to tune is a setting.** Give every field a plain `title` (including the unit) and one sentence of `description` saying what changes for the person, in the words of [docs/setting-words.md](setting-words.md). The shared form registers with the console through `metadata.ui_form` and `host.configForms.register`. Declare it with `defineSettings` so it can be changed in iii while the worker runs: words, limits, intervals, schedules, models and switches belong in settings, while behaviour stays in code and secrets stay in iii's secrets worker, named by a `secret://NAME` setting. The package [README](../packages/iii-effect/README.md#settings) has the details.

## Versions

**One version line.** `iii-sdk` is pinned exactly and shares its minor version with the scratch engine. Upgrade both in one change. For the 0.28 upgrade only, keep `iii_engine_version: ">=0.27.0 <0.29.0"` in every `iii.worker.yaml`, including new workers and templates. When rebasing a branch, take that line from main and keep the worker's other changes. The same bundle has run on both engine lines. Later SDK minors go back to their own minor unless tested separately. The repository pins Node 26.15.0 in `.node-version`, which CI and `pnpm` (through `devEngines.runtime`) run on; a Node with the October security fixes is required (`^24.22.1 || >=26.12.1`).

## Models

**A function that needs a model uses `effect/ai` through iii's router, holding no key.** `LanguageModel.generateText(...).pipe(Effect.provide(IiiLanguageModel.layer({ model })))`, with `IiiLanguageModel` from `iii-effect-adapters/language-model` and `model` a setting.

A toolkit's handlers take a gate: `Layer.provide(kit.handlers, preCallHooks({ sessionId }))` from `iii-effect-adapters/tool-gate`, so a model's calls go through the pre-call hooks a harness agent's calls go through (the rest of what the harness does is listed in [docs/effect-on-iii.md](effect-on-iii.md#5-ai)).

A turn that outlives the invocation, waits for a person or is a conversation goes to `harness::send`.

What a worker sends to the router is kept in the engine's traces by `llm-router`, whatever the worker's own `III_DISABLE_TRACE_PAYLOADS`: a worker that sends a person's content to a model says so in its README, and decides deliberately whether an agent may spend tokens through it without approval. [docs/effect-on-iii.md](effect-on-iii.md#5-ai) says which side owns what.

## Connections

**A worker says what it needs to be connected.** `package.json`'s `connections.needs` lists it: `"account"` (it signs in through connect), `"sign_in_by_hand"` (a site through web-sessions), `{ "key": { "setting": "<name>" } }` for a `SecretRef` setting of its own (a nested one by its path, `history.adminKey`), `{ "key": { "env": "<NAME>", "why": "…" } }` for a key read from its environment, or `[]` for nothing. `layer({ connections: manifest.connections, … })` serves it as `<worker>::connections`, read-only and internal, which the Connections overview reads, so nothing installed is missing from it. A worker with a key in its settings names a read that succeeds only while the key works, as `connections.works` ([README](../packages/iii-effect/README.md#what-a-worker-needs-to-be-connected)), so its row says whether it works; `workers/gateway` shows it. `node scripts/connections-declare.ts` writes it from a worker's imports and settings where it says nothing, and lists what a person still has to judge.

A service a worker describes for connect says where a person gets everything its sign-in asks for (`connecting`, in connect's [README](../workers/connect/README.md)), or that it cannot be connected yet, so the Connections page never shows a form nobody can fill.

A connection asks for everything its person can do: its scopes and its `connecting` text never tell them to pick a read-only key, a lesser role or a short life, since what an agent may do without approval is held by the functions' marks and the approval gate.

A service's refusal reaches its worker as `ServiceRefused` with the HTTP `status`, connect's own `reason` and, where the description declares the service's machine codes (`errors: { at, codes }`), its `code` (`other` for one not declared): never the service's own words, which may echo what the request carried. A worker branches on `status` and `code`, and its tests assert them with `refusedWith` from `connect/testing`; `workers/sample-service` shows it.

## Events

**What changed is an event, so automations can start from it.** A service worker offers what a person would want an automation to start from (something new, something changed, a state reached) as an event, the way iii's stock workers do: a private `<worker>::on-<thing>` function the worker raises with `raise` from `iii-effect` (always through the engine; a plain `call` of a function the worker hosts runs it in-process, and its observers lose it if the worker stops right after) and others observe, carrying what identifies the change and what is public about it, never private content (a message's text, an amount, a person's service-side account name, email or id; the person's own account label may go), so subscribers read the rest through the worker's functions.

Where the service's webhooks can reach the engine, call it from the webhook handler; otherwise serve it with `changes()` from `iii-effect-adapters/changes`, which polls one request per tick from a cursor in `state`, only while something observes, backing off on refusals, its interval a setting.

Name each under the README's `## Events` with what a subscriber may rely on (at least once while observed; dedupe on `event_id`), and, as settings, the number of attempts after which a change is passed over and how many may wait before a look is held.

An event about content follows the nine rules in the adapter's [README](../packages/iii-effect-adapters/README.md#changes), the one place they are written, which `changes()` gives: its `event_id` is the record and something of the service's that only grows (`updated_at`, a version), never a cursor, a sync token or the kind of change. `workers/sample-service` shows the polled form, `workers/greeter` the plain one.

## When an account is removed

**What a worker keeps about an account goes when the person removes it.** A record that comes from a connected account (a cursor, a row, a cache) names its `owner`, and `forgetsRemoved` from [`removed-accounts`](../packages/removed-accounts) deletes it once connect no longer has that account. Never delete on `connect::accounts::on-changed` alone: a rename says `removed` of the old name too. `workers/sample-service` shows it for `changes()`, `workers/gmail` for rows of its own.

## Watches

**What a person follows until it is done has a watch.** A task, an issue, a parcel or an event somebody waits for offers `<worker>::<things>::watch`, `::unwatch`, `::watch-status` and the event `::on-event`, under the name its other functions use, so that a chat can be told when that one thing needs it: `defineWatch` and `watching` in `iii-effect-adapters` do the work ([README](../packages/iii-effect-adapters/README.md#watch)), `workers/todoist/src/task-watch.ts` is the example. The snapshot carries ids and states, never private text, and `news` names only what somebody would act on, and `kinds` lists those names for the descriptions.

## Views

**A function can show its result to a person: give it a view.** Put one HTML file in the worker's `views/` and name it on the contract with `view: "<name>"`; MCP hosts that call the function draw it, reached through [`mcp-apps`](../workers/mcp-apps). In the view, `iiiView()` hands over the result and calls the app's own functions by id. Mark one that changes nothing `readOnly: true`.

`visibility: ["app"]` only hides a function from the model in MCP hosts: any worker, an agent's session and `iii call` still reach it, and `private: true` refuses the page too. Every call through `mcp-apps` is an agent's, a view's among them: the door asks `agent-guard` and `approval-gate` before it runs, so a function a view calls says `callers: "any"` beside `visibility: ["app"]` and is one an agent may call.

For a function only the worker and its console page call, say `callers: "app"`: `serve` refuses other workers and agents' sessions, and the door never offers it, nor a `returnsCredential` one; the package README's [Who may call it](../packages/iii-effect/README.md#who-may-call-it) says where else the check stops. Return real data in the output too. The package README's [Views](../packages/iii-effect/README.md#views) section is the reference; `workers/greeter` has one.

## Traces

**A worker keeps its function payloads out of traces unless it says why not.** The SDK copies every function's input and output into the engine's traces, and its helpers copy every `fetch`'s address and query onto a span of their own. `import "iii-effect/private";` as the first import of `src/index.ts`, as `workers/sample-service` has it, turns the first off: it sets `III_DISABLE_TRACE_PAYLOADS` whatever the environment says.

A failed call leaves only its failure's name in the status and the exception event of the SDK's span, in every worker that connects through `layer()`, which `pnpm check:worker` holds by refusing `registerWorker`; the caller gets the failure whole. A crash keeps its message there only while payloads are on.

`layer()` leaves `fetch` alone in every worker, since the patch also adds the caller's `traceparent` and whole `baggage` to every request whatever host it goes to, and turns off the `traceparent` and `b3` Effect's client adds: a worker's own requests carry no trace context, an HTTP request to the engine's own http worker included, while calls through the engine keep theirs. Effect's own client span still records a request's address and query, redacting only a parameter given as a `Redacted` (as connect gives a key) and signed-URL names: put nothing of a person's in a URL that the span may keep without one.

### Leaving payloads on

Never set or read `III_DISABLE_TRACE_PAYLOADS` by hand, since `??=` lets a host's `0` turn the copying back on. A worker whose inputs and outputs hold nothing of a person's may leave payloads on, with the line `// Trace payloads stay on: <why>` in `src/index.ts` instead, as `workers/greeter` has it; `pnpm new-worker` turns that line into the import in every copy.

### Request paths

A person's words in a request path (an address, a calendar id, a file's name) go through connect's `params`: `path: "/settings/sendAs/{email}", params: { email }`, which connect fills in (`{name}` encoded as one segment, `{name*}` segment by segment, `{+name}` a caller's already-encoded path after a fixed prefix) while its span and its failures name only the template; `pnpm check:worker` holds every worker with payloads off to it, a new one from its first commit.

A literal part of a path is written in the template, never handed over as a param beside a placeholder (`{task}{suffix}` sends `/close` as `%2Fclose`), and a worker that sends a templated path asserts, for each function whose path is one, the exact request connect's stand-in recorded, `sent.map(wentTo)` from `connect/testing`, in `tests/request-paths.test.ts`.

A worker whose paths hold only opaque ids may say so with why instead, in the line `// Request paths are ids only: <why>` in `src/index.ts`; the workers from before the rule wait on `scripts/request-paths-pending.json`, which only shrinks, each marked `ids` or `words` (a person's words can be in its paths), and a worker comes off it by moving its values to `params`, never by relabelling.

## A program in another language, or a container

**A worker that needs another language's library ships a small program in it, and says what the machine must have.** Where the job is done only by a library of another language (`anki` runs Anki's own Python library), the worker keeps the program in a folder named for the language (`python/`), drives it as a child process over a line protocol, and `pnpm pack-worker` ships that folder in the bundle. Its packages are pinned in a lockfile with every package's hash (`python/requirements.txt`, from `uv pip compile --universal --generate-hashes`), installed with hashes required before the worker starts, never fetched at start.

What starts it (the interpreter or a tool such as `uv`, the data folder, a secret's reference) belongs to the machine and comes from the worker's environment, never from a setting: any caller of `configuration::set` can change a setting, so a setting must never choose a program to run, a folder, or where a credential goes. The README says under Install what the machine needs, and CI installs it for the tests. `workers/anki` shows it; the templates do not, since most workers run nothing but their bundle.

A worker that runs its tools in a container it starts keeps the image's recipe in `container/`, which `pnpm pack-worker` ships too, so whoever installs it builds the image from the bundle; `workers/media` shows it, and the templates do not.
