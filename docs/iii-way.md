# iii's way, and ours

Workers here should slot in the way iii would build them: iii's stock workers are the layer, and a person's services sit behind them. This page has three parts:

1. **The layer map**: every worker iii ships, and how a backend plugs into it.
2. **Ours against the map**: each worker of ours against the stock worker that is its layer or its twin.
3. **Conventions**: how we build a worker compared with how iii does, one difference per row.

**Read the map before you build a worker.** If a stock worker does the job, use it. If your service is a backend of a stock layer, plug in behind it. A worker of ours must never make other workers call it instead of a stock function that exists for the same job.

It was checked against engine and `iii-sdk` 0.27.1, using:

- the docs (https://iii.dev/docs/llms.txt, for 0.27.x);
- the registry (https://iii.dev/registry, 119 workers) and `registry` CLI 0.9.0;
- the templates `iii project init` clones (https://github.com/iii-hq/templates);
- the source, READMEs, SOPs and CI of the 94 workers in https://github.com/iii-hq/workers at `c5c9e5b`.

Each fact is marked by how it was learned:

- **docs**: read in iii's docs or SOPs.
- **source**: read in iii's code.
- **run**: checked by running something, read-only against a live engine.

## The layer map

The kinds:

- **layer**: a worker other workers call for a job (send mail, store a secret, run a model). Build on it; do not wrap or repeat it.
- **provider**: a backend that registers behind a layer.
- **service**: one outside product.
- **infrastructure**: plumbing for the engine, agents or operators.
- **agent runtime**: runs an agent or a coding CLI.
- **console / tooling**: pages and developer tools.

iii lets a backend plug in in three ways (source):

1. **A router and provider workers.** The layer forwards to `<provider>::…` functions that providers register at run time. This is how `llm-router` (with `provider-*`), `judge` (with `judge-*`) and the engine's `sandbox::*` (with `sandbox-libkrun`) work, and `voice` reaches speech providers through `llm-router`. A layer that names one worker in its settings and forwards to `<worker>::<layer>::…` is the same shape: `storage`'s `provider: worker` and `web`'s `page_reader`, both offered upstream. It is the only shape that takes a new backend without changing the stock worker, so **a new backend of a model or judgment layer is a `provider-<x>` or `judge-<x>` worker**.
2. **A built-in list of backends, chosen in settings.** `state`, `queue`, `storage`, `database`, `secrets`, `browser` engines, `email`'s `smtp`/`imap`. Here a backend is a settings entry, not a worker (PlanetScale is a `database` entry). A backend the list lacks is an upstream change to that worker.
3. **A credential hook.** `email` and two model providers ask `auth::get_token { provider }` for a login and accept what comes back. **No stock worker answers it**: our `connect` does, only to a worker a person allowed an account to on its page (connect's README, "iii's credential slot"). It is the one function a worker of ours registers outside its own prefixes (`SLOTS` in `scripts/stock-workers.ts`); a `provider-<id>` worker's `provider::<id>::` is its own (`ownPrefixes`).

Everything else takes no backend.

| Worker | Kind | What it does | Functions | How a backend plugs in |
| --- | --- | --- | --- | --- |
| `state` | layer | Key-value store, compare-and-set, change events. | `state::get` `set` `update` `compare-and-set` `delete` `list` `list_keys` `on-changed` | Built-in adapters only: `kv` (memory or file) or `redis`, chosen in its settings. |
| `queue` | layer | Durable function queues and topics, retries, dead letters. | `queue::define` `queue::on-message`; `CallAction.Enqueue` | Built-in adapters only: `builtin`, `redis`, `rabbitmq`. |
| `cron` | layer | Schedules: observe `cron::on-tick` with `{ expression }`. | `cron::on-tick` | nothing: one scheduler |
| `http` | layer | HTTP routes: observe `http::on-request` with `{ method, path }`. | `http::on-request` `http::status` | nothing: one server |
| `pubsub` | layer | Deprecated: observe an event function, or use `queue`. | — | do not use |
| `secrets` | layer | Encrypted secret store; `secret://NAME` and `env://NAME` references, resolved only for allowed consumers. | `secrets::get` `set` `access` `compare-and-set` `delete` `list` `on-changed` | Two built-in stores, the encrypted vault (`secret://`) and `env://`; no store interface. `env://` falls back to the secrets worker's own environment, so starting it under `op run` puts 1Password behind it without code (inferred, not run). |
| `storage` | layer | Object storage: S3, GCS, R2, local files; signed URLs, object events. | `storage::putObject` `getObject` `presignUrl` `listObjects` `on-object-created` | Built-in `s3`, `gcs`, `r2`, `local`; any S3-compatible store through `endpoint_url`. |
| `database` | layer | PostgreSQL, MySQL, SQLite: query, execute, transactions, row-change events. | `database::query` `execute` `beginTransaction` `on-row-changed` | Built-in drivers `postgres`, `mysql`, `sqlite`; a database is a settings entry (host, user, `password: secret://…`, TLS). Neon, Supabase and RDS are documented. |
| `web` | layer | Outbound HTTP with an address guard; reads a page as markdown, text or HTML. The one door to read a link: the harness gives agents no other web tool, so what `web::fetch` returns is what every agent and every worker gets. | `web::fetch` | None as shipped. A `page_reader` setting naming a worker that serves `<worker>::web::fetch` is offered upstream (see [upstream.md](upstream.md#web-a-worker-that-reads-pages-for-webfetch)): page-reading requests go to it first, and fall back to the plain fetch. No search function. |
| `browser` | layer | Shared Chromium with tabs: navigate, act, read, download. | `browser::dynamic-fetch` `stealthy-fetch` `act` `crawl` `download` … | Local engines only (`chromium`, `lightpanda`, `obscura`). No hosted browser plugs in today: `browser::sessions::attach { cdp_url }` (off unless `allow_attach`) makes no TLS connection, and the per-call `cdp_url` works only in `security_mode: compat`. |
| `pdf` | layer | PDF to markdown, text and tables; says which pages need OCR. | `pdf::to-markdown` `classify` `extract-text` | nothing |
| `document` | layer | Word, PowerPoint, Excel, EPUB, … to markdown. | `document::to-markdown` `detect` `ocr` | nothing |
| `image-resize` | layer | Downscale JPEG, PNG, WebP. | `image_resize::resize` | nothing |
| `email` | layer | Send over SMTP, read over IMAP with IDLE push. | `email::send` `list` `get` `move` `flag` `on-…` | Accounts are its own settings; `provider: smtp\|imap` only picks send-only or two-way. The one outside plug is the login: it asks `auth::get_token` for `email::<account>` and wants `{type: "api_key", username, password}`. No OAuth, so a Google sign-in cannot sit behind it yet. |
| `voice` | layer | Speech to text (streaming, whisper.cpp), read-aloud. | `voice::*` | `stt.backend` / `tts.backend` setting; with `router` it calls `router::transcribe` / `router::speak`, so any `provider-*` that serves speech is its backend. The reference pattern. |
| `llm-router` | layer | One front door to every model provider: chat, complete, embed, transcribe, speak. | `router::chat` `complete` `embed` `count_tokens` `transcribe` `speak` | A provider worker calls `router::provider::register` and serves `provider::<id>::stream`, `refresh_models`, `abort` (and `transcribe`, `speak`, `embed` where it can). |
| `judge` | layer | Provider-neutral typed judgments: Noul, Choice, Score. | `judge::evaluate` `judge::cancel` `judge::models::list` | A provider worker serves `judge-<name>::evaluate`, `models::list`, `cancel`, marked internal; the hub finds them by id. |
| `memory` | layer | Cross-session agent memory: banks, rules, recall. | `memory::*` | None: its own files in `data_dir`; it calls `router::complete` and `router::embed`. |
| `session-manager` | layer | Durable store of conversation entries with events. | `session::create` `append` `get` `on-…` | — |
| `approval-gate` | layer | Continue, deny or hold calls the harness makes; pending inbox. | `approval::gate` `resolve` `list-pending` `on-pending-created` | None: its rules are its own settings and it asks no other worker. Others write into those rules (as `mcp-client` does) or sit beside it on the harness hook. |
| `kanban` | layer | File-backed board: tickets, comments, agent assignment. | `kanban::ticket::*` `on-change` `on-comment` | — |
| `mcp-client` | layer | Registers MCP servers' tools as functions (`mcp::<server>::<tool>`), signs in to them. | `mcp::<server>::<tool>` `mcp-client::*` | Add a server in its settings; credentials as `secret://` or `env://`, or a browser sign-in. It writes `approval-gate` allow rules for read tools a person confirms. Dropped a tool's `_meta` (views) up to 0.2.2; iii-hq/workers#2108 (merged) keeps it, #2113 lets a sign-in return without pasting. |
| `provider-*` | provider | 17 model providers behind `llm-router` (anthropic, openai, gemini, openrouter, llamacpp, elevenlabs, …). | `provider::<name>::stream` `refresh_models` `abort` … | IS a backend of `llm-router` |
| `judge-*` | provider | Judge providers: clef, decider, laya, openai, semif, typesafe. | `judge-<name>::evaluate` `models::list` `cancel` | IS a backend of `judge` |
| `sandbox-libkrun` | provider | libkrun backend of the engine's `sandbox::*` router. | `sandbox-libkrun::*` | IS a backend of `sandbox` |
| `openwiki` | service | A markdown wiki generated from a git repository. | `openwiki::generate` `ask` `search` … | — |
| `tailscale` | service | Tailscale: peers, exit nodes, Serve, Funnel, Taildrop, certs. | `tailscale::*` | — |
| `slack` | service | Slack Web API as `slack::call`, and a harness bridge for a Slack app. | `slack::call` `notify` `events` `interactions` | None: one workspace's bot (`bot_token`), plus one optional `user_token`. No named accounts, no `auth::get_token`. |
| `github` | service | GitHub CLI: typed queries and mutations, PR monitoring with webhooks. | `github::api` `github::exec` `on-called` | None: one `token` setting, passed to `gh` as `GH_TOKEN`. `github::api` reaches any REST endpoint. |
| `telegram-bot` | service | Telegram bridge to the harness. | `telegram-bot::*` | — |
| `whatsapp` | service | WhatsApp sessions and Meta Cloud API messaging. | `whatsapp::*` | — |
| `memory-consolidate` | infrastructure | Scheduled dedup and verification of `memory`. | `memory-consolidate::run` `status` | — |
| `context-manager` | infrastructure | Fits a history to a model: count, prune, compact. | `context::assemble` `compact` `count-tokens` `prune` | — |
| `eval` | infrastructure | Monitors harness sessions, triages with `judge`. | `eval::*` | — |
| `sentinel` | infrastructure | Groups failures from traces and logs, investigates them. | `sentinel::ingest` `investigate` `on-group-changed` | None: it observes `observability::on-span` and `on-log` and keeps evidence in `database`. |
| `security-scan` | infrastructure | Report-only security reviews of repositories. | `security-scan::*` | — |
| `rbac-proxy` | infrastructure | Auth, gating, namespacing and middleware on a port of its own for outside connections. | auth and middleware functions it calls | Policy workers plug in: `auth_function_id` (once per connection) and `middleware_function_id` (every call through the proxy; the function forwards the call itself). Calls on the engine's own port do not pass through it. |
| `opengantry` | infrastructure | Governance middleware: verify before promote-class calls. | `gantry::verify` `middleware` | — |
| `iii-directory` | infrastructure | Engine introspection, registry proxy, skills, prompts, agent profiles, function search. | `directory::skills::list` `get` `search_functions` … | — |
| `mcp-server` | infrastructure | MCP server for the engine: `iii_call`, `iii_observe`, skills as resources. | tools `iii_call` `iii_observe` | None: 12 fixed gateway tools behind `rbac-proxy`; skills as `iii://` resources; no MCP Apps (`ui://`). |
| `bridge` | infrastructure | Joins two engines: expose and forward functions. | `bridge::*` | — |
| `mesh` | infrastructure | Joins engines and shares workers between them. | `mesh::*` | — |
| `tunnel` | infrastructure | Expiring leases on public tunnels. | `tunnel::acquire` `release` `status` | — |
| `ide` | infrastructure | Shell and filesystem: exec, background jobs, fs, scaffolds. | `shell::exec` `fs::*` `coder::*` | — |
| `worktree` | infrastructure | Git worktrees for parallel agents. | `worktree::*` | — |
| `tmux` | infrastructure | tmux sessions and panes. | `tmux::*` | — |
| `code-runner` | infrastructure | Run Node and Python in V8 isolates and WASM. | `code-runner::*` | — |
| `sandbox-code-runner` | infrastructure | Run Node and Python in microVMs. | `sandbox-code-runner::*` | — |
| `fp` | infrastructure | Value transforms and pipelines between functions. | `fp::get` `pick` `pipe` … | — |
| `system` | infrastructure | The host: CPU, memory, disks, processes. | `system::*` | — |
| `harness` | agent runtime | The agent loop over session-manager, context-manager and llm-router; hooks before and after each call. | `harness::send` `harness::hook::on-pre-call` `on-post-call` … | Observe `harness::hook::on-pre-call` (or another of its six hooks) with `{ functions, priority, timeout_ms, on_error }`; observers run by priority and the first deny or hold wins. This is how `approval-gate`, `workflow`, `a2ui` and the registry's `ladder` plug in. It covers only calls the harness makes. |
| `workflow` | agent runtime | Crash-resumable multi-agent workflows over harness turns. | `workflow::run` `list` `pause` `resume` `on-run-completed` | None: nodes are harness sessions; a `call` node may run only `fp::` transforms. Results through `notify` or `workflow::on-run-completed`. |
| `hermes` | agent runtime | Hermes agent; sends to 27+ messaging platforms. | `hermes::run` `send` | — |
| `claude-code` | agent runtime | Claude Code CLI as headless turns and a terminal page. | `claude::run` `start` `status` … | — |
| `codex` | agent runtime | Codex CLI as headless turns. | `codex::run` … | — |
| `cursor` | agent runtime | Cursor as a router provider and coding agent. | `cursor::run` … | — |
| `devin` | agent runtime | Devin CLI and API. | `devin::run` … | — |
| `grok` | agent runtime | Grok CLI. | `grok::run` … | — |
| `opencode` | agent runtime | OpenCode. | `opencode::run` … | — |
| `pi` | agent runtime | pi coding agent. | `pi::run` … | — |
| `acp` | agent runtime | Agent Client Protocol surface for iii agents. | — | — |
| `acp-client` | agent runtime | Launches ACP agent CLIs as harnesses. | `acp-client::*` | — |
| `computer` | agent runtime | Drive a desktop: screenshot, click, type. | `computer::*` | — |
| `ios-simulator` | agent runtime | iOS Simulators: boot, watch, touch. | `ios-simulator::*` | — |
| `ade` | console / tooling | The web console. | `ade::*` | — |
| `a2ui` | console / tooling | A2UI surfaces in chat and the console. | `a2ui::*` | — |
| `canvas` | console / tooling | Diagrams in the console. | `canvas::*` | — |
| `control-plane` | console / tooling | Read-only project overview. | `control-plane::*` | — |
| `onboarding` | console / tooling | Console tour. | `learn-iii::*` | — |
| `stories` | console / tooling | Component stories for React projects. | `stories::*` | — |
| `vscode` | console / tooling | VS Code Server per workspace. | `vscode::*` | — |
| `lsp` | console / tooling | Language server for iii calls in an editor. | — | — |
| `iii-cloud` | console / tooling | Deploy a project to iii cloud. | `iii-cloud::*` | — |

**Seams we have offered upstream.** Where a layer lacks the seam one of ours needs, we send the change to iii and run the fork's branch in place of the stock worker until it merges ([docs/upstream.md](upstream.md#offered-upstream) has the links and their state):

- `email` takes an OAuth access token over XOAUTH2 from `auth::get_token` (#2112): with it, `gmail` reads move behind `email`.
- `slack` acts as a person in several workspaces (#2111) and `github` takes its token by reference (#2110): with them, our Slack and GitHub work goes through the stock workers.
- `storage` gets a bucket served by another worker (#2114): a file service such as `google-drive` can sit behind `storage`.
- `mcp-client` keeps MCP Apps views and typed results (#2108, merged) and signs in without a pasted callback (#2113): an MCP importer of our own is never needed.
- `approval-gate` asks a policy function about calls its rules do not match, with a floor no mode lifts (#2116): `rules` can then be the gate's policy for agent calls instead of a guard compiled into each handler.

**On the registry** (docs): besides iii's own workers, three from others matter here: Mozilla's `tabstack` (pages to markdown, hosted web research), `ladder` (person-readable rules that gate harness calls through the pre-call hook: the closest thing to our `rules`) and `audit-log` (an append-only, hash-chained log of human decisions). Nothing covers calendars, documents, task trackers, connected accounts, web search, 1Password, cloud browsers or notes vaults.

**Two folders in `iii-hq/workers` are not workers:**

- `template/` is a Harness development stack that syncs `iii-hq/templates`. It is not a worker template, and nothing here started from it.
- `kits/` holds kits: bundles of agent profiles, skills and required workers that the registry installs together (`registry kit init`).

iii's worker template is `worker-node` in `iii-hq/templates`, which `iii project init` copies. Ours (`workers/greeter`) did not start from it; the conventions table says how they differ.

## Ours against the map

The verdicts:

- **plugs in correctly**;
- **should be a backend of X, and is not**;
- **duplicates X**;
- **nothing stock exists**.

A service with nothing stock to sit behind still uses the stock layers for what they do: secrets, state, storage, http, cron.

| Ours | Where | Stock layer or twin | Verdict | What to change |
| --- | --- | --- | --- | --- |
| `rules` and its guard | `worker/rules` (PR #8) | `approval-gate`, `rbac-proxy`, the registry's `ladder` | **Plugs in correctly for agents; nothing stock exists for the rest.** For an agent's call, `rules::check` is `approval-gate`'s `policy`, its last step after the floor, the session's mode and grants and its inline lines (the `policy` setting is in the fork offered as iii-hq/workers#2116); holds and the pending list stay the gate's, and there is no inbox of ours. For calls the gate never sees (worker to worker on the engine's port, observer deliveries, queue, cron, web), the guard in each of our handlers asks `rules::decide`; with no turn to wait in, its hold is a refusal. It is off unless a worker provides `guard()`. | Keep. Until #2116 is merged, the gate runs from the fork. Still open: a `rules::middleware` for `rbac-proxy`'s `middleware_function_id`, for callers from outside; sending decisions to the registry's `audit-log`; reading `ladder`; and an engine-wide call gate, proposed in [upstream.md](upstream.md). |
| flow helper for automations, `iii-effect-workflow` | planned, main | `workflow` | **Nothing stock exists.** Stock `workflow` runs harness agent sessions; its `call` nodes may only run `fp::` transforms, and it has no durable sleep. | Keep, and say so in the README. Match its surface where it fits: an `on-run-completed` event and a `notify` option. |
| `events` | main | engine observability (`engine::logs::list`), `sentinel` | **Nothing stock exists.** The engine keeps 1000 log records for an hour and filters by trace, span, severity and time only; `sentinel` keeps failures only. | Keep. Say in the README why it stores in SQLite itself rather than through `database`; point at `sentinel` for failure groups. Shrinks when the engine filters logs by attribute (docs/upstream.md). |
| `door` and views | main | `mcp-server` | **Nothing stock exists.** `mcp-server` has 12 fixed gateway tools and no MCP Apps; `a2ui`, `canvas` and console pages are other things. | Keep for views. Add a sign-in (an http middleware setting) and refuse a public address without one, as `mcp-server` does with `rbac-proxy`. Plain agent access belongs to `mcp-server`. |
| MCP importer | not built | `mcp-client` | **Duplicates `mcp-client`.** | Built nothing: `mcp-client` keeps views since iii-hq/workers#2108, and `mcp-apps` offers a server's at `/mcp/mcp::<server>`. See [mcp-servers.md](mcp-servers.md). |
| sessions (`defineSession`) | main | `session-manager` | **Different job** despite the name: `session-manager` stores conversation entries. | Say so in `iii-effect`'s README, and put the harness's `iii.session.id` on wide events so the two can be joined. |
| `gateway` front door | `worker/gateway-front-door` | `llm-router` + `provider-*` | **Should be a provider of `llm-router`, and is not.** It points the stock `anthropic` and `openai` providers at CLIProxyAPI by changing their `api_url`, so a real Anthropic or OpenAI key cannot sit beside it and both providers discover the same models (likely `AmbiguousModel`; not run). | A `provider-cliproxyapi` built like `provider-command-code`: register with `router::provider::register`, serve `provider::cliproxyapi::stream` and `refresh_models`, model ids `cliproxyapi/…`, the usage-limit details on its errors. The plain HTTP relay for coding tools outside iii can stay inside that worker. |
| `gateway` accounts and limits | `worker/gateway` | none | **Nothing stock exists.** | Move into the same provider worker, as subscription providers keep their sign-in and limit functions. |
| TypeSafe / Jev | planned | `judge-typesafe` | **Duplicates `judge-typesafe`.** | Build nothing: call `judge::evaluate` (provider `typesafe`) and put the key in `judge-typesafe`'s settings as `secret://…`. |
| Obsidian | planned | none (`memory` has no storage seam; `openwiki` builds wikis from git repositories only) | **Nothing stock exists.** | Its own notes worker. What agents should remember goes to `memory::save`; model calls through `router::complete` and `router::embed`; no index or model keys of its own. |
| Exa, Firecrawl | `service/exa`, `service/firecrawl` | none (`web` has no search); Mozilla's `tabstack` on the registry does hosted research | **Nothing stock exists, but two vendor APIs for one job.** Firecrawl's crawl and extract duplicate `browser::crawl` and `browser::extract`. `exa::pages::read` is a second way to read a link and is deprecated: `web::fetch` reads every kind of link where `web`'s `page_reader` names the reader (video and audio where the media worker can read them). | Give search one door in iii's router shape (`search::web` forwarding to `provider::<id>::search`, as `judge` does) with Exa and Firecrawl as providers, keys through `connect`. Keep Firecrawl's crawl only as a remote alternative, said as such. This is a design decision for the maintainer. |
| `reader` | main | `web` (its door), `browser`, `pdf`, `document` | **A backend of `web` where `web` has the `page_reader` setting.** It serves `reader::web::fetch`, which `web::fetch` in page-reading mode asks when `web`'s `page_reader` names it, falling back to the plain fetch when it passes; only `web` may call it, and never with a looser address guard than `web`'s. No released `web` has the setting: there, `reader::read` is how a link other than HTML is read, a second door an agent has to know about. It adds nothing beside `browser`, `pdf` or `document` that should be behind them: it picks among them for a link. | `reader::read` and `exa::pages::read` are deprecated, and stay for engines whose `web` has no `page_reader`. |
| `media` | main | `storage` (files), `voice` / `router::transcribe` (speech), `web` (reading) | **Storage plugs in correctly. Reading a video as text goes through the one door**: `web::fetch` → the reader → `media::transcript`. What stays under media's name is asked for on purpose: a file to keep (`media::download`), timed segments and caption tracks. **Speech duplicates `voice` and `router::transcribe`.** yt-dlp, captions and downloads: nothing stock exists. | A setting `speechBackend: local \| router`, where `router` calls `router::transcribe`; better, register media's Whisper as a transcribe provider so `voice`, `document` and `reader` share it. |
| `watching`, and `plex` behind it | main | none: no stock worker or registry entry holds a person's watch lists, subscriptions, progress or history; `media` is files and transcripts, `session-manager` is chat | **Nothing stock exists.** So `watching` is a layer of ours (tagged `layer`) in iii's router shape: like `judge`, it finds `<service>::watching::…` functions by id, on a versioned contract (`watching/backend`) any worker can serve; each service is a backend of it plus its own functions for what only it has. Its history uses the stock `database` worker. | Keep. Offer it upstream if iii wants a media layer. |
| `health` | main | none (the registry has no health, fitness or sleep worker) | **Nothing stock exists.** A layer of ours, built the way iii's take backends: a source serves `<provider>::health::pull` and the layer finds it in the engine's function list, as `judge` finds its providers; a pushing source is named by the engine as the caller of `health::ingest`. It keeps its data in stock `database` (SQLite) and pulls on stock `cron`. | Run the `database` worker with `III_DISABLE_TRACE_PAYLOADS=1`: its SDK otherwise copies every statement's parameters into traces. Health checks it at start and refuses to serve otherwise. |
| `connect` (requests) | main | `web` | Sends requests with its own HTTP client, past `web::fetch`'s address guard and caps. | Decide whether `connect::request` goes out through `web::fetch`; today it is limited to each service's base address. |
| `web-sessions` | `worker/web-sessions` | `browser`, `web` | **Plugs into `browser` correctly** (tabs, cookies, handoff); sends a site's JSON calls with its own HTTP client, since a session must not travel as another worker's input, and `web::fetch` has no proxy per call. | — |
| 1Password store | planned | `secrets` | **Should be a backend of `secrets`, which has no store interface.** | First run the secrets worker under `op run`, so `env://NAME` resolves from 1Password (verify by running it). Otherwise a worker that syncs items in through `secrets::set`; propose an `op://` store upstream. Never a `onepassword::get` that other workers call. |
| PlanetScale | planned | `database` | **Should be a backend of `database`, and that is a settings entry, not a worker.** | A `databases.<name>` entry: `driver: mysql`, host, user, `password: secret://…`, `tls.mode: verify-full`. Check row-change capture on a real branch; it needs binlog rights PlanetScale may not grant. |
| Kernel | planned | `browser` | **Should be a backend of `browser`, and cannot be today.** `browser` runs local engines only. Its remote paths do not reach a hosted browser: `browser::sessions::attach` makes no TLS connection, so Kernel's `wss://` address fails, and the per-call `cdp_url` on `dynamic-fetch` / `stealthy-fetch` works only in `security_mode: compat`, which safe mode refuses. | Keep a Kernel worker to what `browser` cannot do (start and stop hosted browsers, their sessions), and propose upstream a remote engine whose setting is a CDP address with TLS. Do not repeat `browser::*` functions in it. |
| `iii-effect-adapters` | main | `state`, `database`, `queue`, `secrets`, `cron`, `http` | **Plugs in correctly**: Effect clients of the stock layers, not backends. | — |
| `connect` | main | none stock holds a person's accounts; `mcp-client` signs in to vendor MCP servers | **Nothing stock exists; it fills iii's credential slot.** It serves `auth::get_token` to the worker a person allowed an account to. | `auth::set_token` stays unserved: an account comes in through connect's page, not by a worker handing one over. Say in its README why it is not `mcp-client` (plain REST APIs, several named accounts per suite). |
| `gmail` | main | `email` | **Duplicates `email` for reading and sending mail.** Stock `email` already handles a Gmail account over IMAP and SMTP with an app password (its README says how), with `email::list`, `get`, `search`, `send` and a new-mail event; `gmail` repeats list and get under its own names. | Point people at `email` for mail. Keep `gmail` only for what IMAP cannot do (labels, Gmail's search syntax, threads) and a sign-in without an app password; never add a send. Propose XOAUTH2 in `email` upstream with `connect` answering `auth::get_token`, after which `gmail`'s reads move behind `email`. |
| `drive` | main | none (`storage` is object storage) | **Nothing stock exists.** | Hand file bytes to `document` and `pdf` for text instead of converting them itself. |
| `todoist` (and `service/todoist-top-up`) | main, branch | none (`kanban` is a local board with no backend slot) | **Nothing stock exists.** | Fine. |
| `photos` (layer) and `google-photos` behind it | main | none (`storage` keeps objects with no date or album; `image-resize` only resizes) | **Nothing stock exists**, so `photos` is the layer, in `judge`'s shape: libraries serve `<worker>::photos::*`, routed by its settings. | Propose it upstream with the other layers for a person's own data (docs/upstream.md); if iii names one, `photos` becomes its provider. |
| `google-suite` | `google/suite` | none | **Plugs in correctly**: a package inside connect's kit, not a worker. | — |
| `miro`, `trello`, `vercel`, `google-maps` | branches | none | **Nothing stock exists.** | Vercel and Miro ship their own MCP servers. Checked: Vercel's covers our worker's functions, so use it through `mcp-client`; Miro's lacks items, board text and sticky notes and keeps one team per user, so keep ours. |
| Slack | planned | `slack` | **Duplicates `slack` if it is a bot or wraps the Web API; a different job only as a person's own accounts.** | If one personal token is enough, set stock `slack`'s `user_token` and build nothing. Otherwise a narrow connect service (search, history, post as me) under a name that cannot be mistaken for `slack::`, and propose `auth::get_token` for `slack` upstream. |
| GitHub | planned | `github` | **Duplicates `github`.** It covers PRs, issues, runs, releases, search and any endpoint through `github::api`. | Build nothing. For a connected account, copy its token into `github`'s `token` setting for now, and propose per-call `auth::get_token` upstream. |
| Atlassian, Grafana | planned | none; both vendors ship MCP servers (not checked) | **Nothing stock exists.** | Try the vendor's MCP server through `mcp-client` first. |
| Spotify | planned | none | **Nothing stock exists.** | Fine as a connect service. |
| `swiss-open-data` | `service/swiss` | `web` (every request goes through `web::fetch`); `cron` and `state` for its events; none for transit, weather, geodata, holidays or open-data catalogues; transport.opendata.ch's own MCP server through `mcp-client` | **Nothing stock exists for what it reads; plugs into `web` for how.** The transport MCP server answers in prose without ids, numbers, trips, fares or disruptions, so the typed functions use its JSON API. | Weather now has two doors, `google-maps::weather::current` and `swiss-open-data::weather::*`: one weather layer in the router shape is a decision for the maintainer. |
| `sbb` | `service/sbb` | `approval-gate` for buying; `swiss-open-data` for everything public | **Nothing stock exists.** SBB has no API for a customer's own account; every account function waits for the signed-in web route or the phone, and buying is held by `approval-gate`. | Swap each refusing handler for its route as it lands; the contracts stay. |
| `migros` | main | none for shops; `web-sessions` for the shop, `approval-gate` (through `person-approval`) for spending, `state`, `cron` | **Nothing stock exists.** Migros has no customer API and refuses non-browser clients, so every call goes through `web-sessions`. What spends money runs only on a person's receipt from `approval-gate`. | Confirm the guessed routes and the sign-in token's source against the shop's own pages (`web-sessions::discover`). Spending waits on the gate's receipts ([upstream.md](upstream.md)). |
| `luma` | `service/luma` | Luma's own MCP server (`mcp.luma.com`) through `mcp-client` | **Plugs in correctly**: reading and managing events and guests is the MCP server's; the worker keeps only what it lacks: changes as `luma::on-change` (looks on `cron` and `state`), a public calendar's feed through `web::fetch`, cancelling an event, adding guests. | The MCP server signs in only with a Client ID Metadata Document at an address Luma can read. Guest actions and check-in run on luma.com's own pages through `web-sessions`, each acting only on a person's allow of exactly what the page showed (`person-approval`). |
| `chat-history`, `chat-history-chatgpt` | `service/chatgpt-history` | `session-manager` (conversation entries, `session::search`), `memory` (facts; `memory::conversations` searches session-manager), `database`, `storage`, `judge`'s provider shape | **A layer of ours, in iii's router shape; uses `storage`; keeps its own SQLite file.** `chat-history` is the layer: search, read, list, status, import; forget and forget-all for the index here; continue, rename, move, archive, unarchive, delete, share, unshare, shared-links, archive-all and delete-all in the assistant itself, each refused with the route that could where the source cannot; and an event. Each assistant is a source worker `chat-history-<source>` it finds by `::describe` in the function list, as `judge` finds `judge-<name>`. `session-manager` stores a harness's own sessions (no kind for an imported, read-only conversation, store-time dates, lexical search only); `memory` keeps facts, not transcripts. Exports live in `storage` and come down by signed URL. The index is the worker's own SQLite, as `events` keeps its own: `database::query` and `execute` record payloads in traces, and the one alternative, payloads off for the whole `database` worker, hides every caller's queries. | Keep. A per-connection switch for `database` is in upstream.md ("Keep a database's rows out of traces"). Embedding through `router::embed` stays off by default for the same reason. |
| `home` | `service/home` | no stock worker for homes, devices, MQTT or Home Assistant in the workers or the registry; it uses `storage` (pictures), `state` (quotes), `configuration` (settings), `rules` (the guard) and `approval-gate` (through `person-approval`); Home Assistant's own MCP server through `mcp-client` | **Nothing stock exists.** A layer of our own shape (areas, devices, states, actions, history, `home::on-change`) that finds its backends by function id, as `judge` finds its providers: each serves `<backend>::home::…` from `providerContracts` on a versioned contract. `home-assistant` is the first backend. Home Assistant's own MCP server is Assist's intents as text, with no change events, so it is no base for this; through `mcp-client` it adds Home Assistant's management tools beside it. | — |
| `messages` and `messages-<backend>` | `service/messages` | `whatsapp` (linked phone: a person's own account, on whatsmeow), `slack` (a person through iii-hq/workers#2111), `telegram-bot` and `hermes::send` (bots, not the person), `email` (mail) | **Nothing stock exists for a person's chats across networks.** `messages` is a layer in the `judge` shape: backends are `messages-<backend>` workers serving the same internal functions, found by id, so a new one changes nothing. Stock `whatsapp` and `slack` are backends to put behind it (an adapter each), not workers to repeat. `messages-bridges` reaches WhatsApp, Signal and X through local mautrix bridges. | Keep. `messages-whatsapp` over stock `whatsapp` needs it to hand over received media's keys and a reaction's target; Telegram through its user API; the phone's SMS client implements `backend-contract.json`. |
| `notify` | `service/notify` | `slack::notify`, `hermes::send` and `telegram-bot` (a bot's channel, not the person's); `workflow`'s `notify` option | **Nothing stock tells the person, one function for every caller.** `notify::send` delivers to the person's own chat through `messages`, checked to be theirs. | Keep. A device that shows notifications takes its place behind the same function. |
| `simplelogin` | `service/simplelogin` | `email` sits beside it, not over it | **Nothing stock exists.** SimpleLogin holds no mail: an alias forwards to a mailbox `email` reads, and a reply goes out from that mailbox to a reverse alias. No registry worker and no vendor MCP server. | Fine as a connect service. It hands `email::send` the reverse alias to write to; it never sends mail itself. |

## Conventions

How we build a worker compared with how iii does. Each row has a kind:

- **same**: we do what iii does.
- **on purpose**: we decided otherwise; the row says why and where.
- **accident**: nobody decided it; fix it.
- **rebuilt**: iii ships something that does this job; the row says whether to switch.
- **ours only**: iii has no convention for it.

A ✔ means `pnpm check:worker` ([#43](https://github.com/JustYannicc/iii-workers/pull/43)) fails a worker that departs from the row.

| Kind       | Rows |
| ---------- | ---- |
| same       | 25   |
| on purpose | 10   |
| accident   | 21   |
| rebuilt    | 4    |
| ours only  | 6    |

### Starting a worker

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `iii project init -t worker-node` clones `iii-hq/templates`: one worker on the raw SDK, hand-written JSON Schemas, `npm`, `tsx`, no linter. | `pnpm new-worker` / `pnpm new-service` copy `workers/greeter` / `workers/sample-service` and rename them. | on purpose | Effect 4 on `iii-effect`, pnpm, Ultracite and strict TypeScript are decided (AGENTS.md). The 0.27 CLI has no `iii worker init`; `iii project init` scaffolds a project, not a worker in an existing repository. | source, docs |
| Folder: `iii.worker.yaml`, `README.md`, `package.json`, `src/`, non-empty `tests/`; `skills/SKILL.md` and `iii-permissions.yaml` optional (48 and 49 of 94). | The same, with `skills/SKILL.md`, `iii-permissions.yaml` and `tsconfig.json` required, plus `views/` when a function has a view. | same ✔ | Stricter than iii: an agent needs the skill and a person needs the permissions. `tsconfig.json` extends `tsconfig.base.json`, a page's `ui/tsconfig.json` reaches `tsconfig.effect.json` (through `iii-effect-ui/tsconfig.page.json`), and nothing in either's chain sets `plugins` after it: a list of its own would replace Effect's and drop its diagnostics without a word. | source |
| A worker connects to whatever `III_URL` names, `ws://localhost:49134` when it is unset. | A worker's `dev` loads `scripts/engine-check.ts` first (`node --import`), which refuses any engine but this checkout's scratch engine (`pnpm engine`) unless `III_ALLOW_SHARED_ENGINE=1` is on the command line; `pnpm call` makes the same check. `pnpm check:worker` requires the `--import`; `node scripts/guard-dev.ts` adds it. | on purpose ✔ | A shared engine holds other people's sign-ins and keys: only merged, independently read code goes on one, so proofs of unmerged code must not reach it by a stale `.env`. | source |
| Each Node worker is its own pnpm project with its own lockfile and `packageManager` pin. | One pnpm workspace for every worker and the shared packages. | on purpose | The workers share `iii-effect` and import each other's contracts (`workspace:*`); `pack-worker` bundles each into one file, so nothing of the workspace reaches the registry. | source |
| Biome for Node workers; no typecheck in CI. | Ultracite (oxlint, oxfmt); a strict `tsc` in CI, with the Effect-patched tsrs beside it for Effect's diagnostics (`pnpm typecheck`). | on purpose | Decided (AGENTS.md). Effect's diagnostics run in the type checker, not in oxlint: `ultracite check` starts oxlint itself, so Effect's rules there need `effect-tsgo patch --oxlint` rewriting `node_modules` and an exact oxlint pin, and an Ultracite upgrade silently undoes it. tsc stays the gate while tsrs is a release candidate in a 0.x package; the two are compared on every project, and a TypeScript diagnostic they report differently warns for now, to fail once main has gone a while without one. | source |
| Tests: `node --test` on pure helpers (templates), vitest with an in-memory fake client (iii's TS workers). | Vitest on `testLayer`, iii-effect's in-memory engine, one package at a time (`vitest run --config ../../vitest.config.ts`). | same ✔ | Same idea: tests run without an engine, and on the runner iii's TS workers use. iii's SDK ships no fake; ours lives in `iii-effect`. | source |
| The console provides its page frame at runtime. | [Scroll tests](../packages/iii-effect-ui/README.md#check-scrolling-in-chrome) run in installed Chrome with Vitest Browser Mode and Playwright. | ours only | DOM emulation checks styles. Chrome checks that a wheel and the End key each reach the final row of a long page at wide and narrow widths. `pnpm check:runners` counts the browser config separately. | source |
| Bundle: esbuild into one file (`dist/bundle/index.mjs`), `scripts.start` runs it. | `pnpm pack-worker`: esbuild into `dist/index.js`, `scripts.start: node dist/index.js`. | same |  | source |
| A Node worker is its bundle alone; none ships a program in another language beside it. | A worker that needs another language's library ships a small program in that language (`python/`) and a lockfile of its packages with their hashes, which `pack-worker` bundles, and takes what starts it (interpreter, data folder) from its environment. A worker that runs its tools in a container (`media`) ships the image's recipe (`container/`) in its bundle the same way. The README's Install says what the machine needs. | ours only | Only for a library no worker can replace (Anki's own, which keeps a collection safe to sync). Settings never name a program to run: any caller of `configuration::set` could change it. `workers/anki`. | source |

### Manifest (`iii.worker.yaml`)

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `iii: v1`, `language: javascript`, `deploy: bundle`, `manifest: package.json`, `license` (SPDX), one-sentence `description` — in all 94 of iii's. | The same in every worker. | same ✔ |  | source |
| `name` equals the folder (CI-enforced) and is bare: `state`, not `iii-state`. | Every worker: the folder. | same ✔ | The plain-names rename (#18 for the templates and scaffolds, #23 for the rest) made every name its folder; `pnpm check:worker` requires it, and `node scripts/rename-plain.ts` renames a worker that still says `signalbox-<folder>`. | source |
| `tags`: a non-empty list (CI-enforced). | Non-empty everywhere. | same ✔ |  | source |
| `repo`: not in iii's own manifests; the publishing guide lists it. | Set to this repository. | same ✔ |  | docs |
| `scripts.start` required, `scripts.setup` refused for a bundle. | The same; `pack-worker` refuses `setup`. | same ✔ |  | docs, source |
| `scripts.install: npm install` so Compose can run the worker from source. | No `install`: the bundle has no dependencies. | on purpose | `pack-worker` puts every dependency in `dist/index.js`. | source |
| `iii_engine_version: ">=0.26.0"`. | `">=0.27.0 <0.29.0"`. | on purpose ✔ | The 0.28 SDK and scratch engine move together. Workers can roll out to an engine still on 0.27 during this upgrade. | docs |
| `dependencies`: every worker the worker calls, `<worker>: "latest"` (207 of 207 entries; the docs ask for a semver range). `compose::add` installs them from the registry. | None, except `connect`, which lists state, secrets, http and cron. `docs/publishing.md` says we declare none until the shape is documented. | accident | It is documented: `compose::add` "resolves the package graph" and starts dependencies first. Declare every registry worker a worker calls; never `configuration` or other engine-owned workers, which "must not be added as Compose package roots". | docs, source |
| `config:` holds non-secret defaults for 26 of iii's workers; the configuration SOP calls committed config legacy and puts defaults in code. | Defaults in code, in the settings schema. | same | We follow the SOP. | docs |

### Function ids

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `<worker>::<verb>` or `<worker>::<noun>::<verb>`, kebab-case; about 40 of 94 use a shorter domain than the worker name. | `<x>::<verb>` and `<x>::<things>::<verb>`. | same ✔ |  | docs, source |
| One prefix per worker. | One: `<name>::`, for contracts and the ids `iii-effect` builds (`on-config-change`, `ui-read`) alike. | same ✔ | Since the rename (#23) the worker's name is its prefix; `pnpm check:worker` requires every id to start with `<name>::`. | source |
| Events: `<worker>::on-<event>`, `private: true`, the handler returns the event. | The same (`media::on-job`, `connect::accounts::on-changed`). | same |  | docs, source |
| `<worker>::on-config-change` with `metadata: { internal: true }`, so `engine::functions::list` leaves it out (69 workers). | Registered as an ordinary function: the live engine listed `events` and `reader` hooks beside their real functions. | accident | Fixed: `defineFunction` takes `internal: true` and the settings hook sets it ([#26](https://github.com/JustYannicc/iii-workers/pull/26), merged). | source, run |
| `metadata: { internal: true }` on all plumbing: route and observer targets, console assets (81 workers). | Only `ui-read`. `connect::pages::*` (routes), `connect::tokens::on-store-changed` (an observer's target), `mcp-apps::mcp` and `events`' `on-log` are listed. | accident | Marked `internal: true` in [#47](https://github.com/JustYannicc/iii-workers/pull/47). | source, run |
| `metadata: { trace_hidden: true }` hides plumbing spans (23 workers). | Not used. | accident | Low value: a wide event per invocation already says what happened. Worth it only on a hot path such as `events`' `on-log`. | docs |
| `private: true` for functions only the worker calls. | The same (`defineFunction({ private: true })`). | same |  | source |

### Functions

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| Every function has a `description`, `request_format` and `response_format` that say something (`type`, `properties`, …); CI boots binary workers and fails an untyped one. | `defineFunction` requires a description and derives both formats from Effect Schemas; it refuses `Schema.Number`. | same ✔ | Same rule, enforced at definition. | source |
| The Node SDK derives no schema; templates write JSON Schema by hand, iii's TS workers use zod 4. | Effect Schema. | on purpose | Effect 4 is decided. | source |
| The engine does not validate input or output against the schemas. | `serve` decodes input (`invalid_input`) and encodes output. | ours only |  | docs |
| Expected failures: "return a structured value"; thrown errors reach the caller as `invocation_failed` with the message (iii's workers prefix it: `SET_ERROR: …`). | Typed failures as a JSON envelope in the message (`iii-effect/failure`), decoded by `call`. | on purpose | The SDK drops a thrown error's code (`handlerErrorBody`), so a typed failure needs the message. Recorded in docs/upstream.md ("Let a handler choose its error code"). | docs, source |
| Callers name the callee by string and get `any`. | Callers import the callee's contract (`<package>/contracts`). | ours only ✔ |  | source |
| A console page: `ui/` with `page.tsx`, `styles.css` and `build.mjs` (`buildWorkerUi`), React, iii's components, state in `useState`/`useWorkerLive`; a Rust worker serves the assets with `ConsoleUi`, a Node one with a hand-written `ui-content` function. The build refuses any rule outside the page's `[data-iii-ui]`, and its lint warns about Tailwind class names in a page (`tailwind-in-worker`). | The same `ui/` and driver, in iii's frame (`PageShell`, `PageHeader`), drawn inside it with Dashboard Blocks' free blocks and shadcn's components from `console-blocks`, built by its `buildConsoleBlocksPage`: `buildWorkerUi` with Tailwind compiled for the page's class names and put under its `[data-iii-ui]`, within the kit's `<Blocks>` so the console's own components in the page (its frame, the worker's settings form) keep the console's styles, shadcn's variables drawn from the console's public tokens, Base UI's portals kept in the page's scope, and `tailwind-in-worker` off. Served by `consolePage` from `iii-effect`; state, reads and calls as Effect atoms (`iii-effect-ui`) over the worker's contracts. | on purpose ✔ | Effect for everything (AGENTS.md); blocks that are decent rather than components of our own, and the page looks and themes as the console does (the console is itself shadcn on Tailwind 4). iii's scope check reads an escaped comma in a class name as two selectors, so the kit writes it as a hex escape (recorded in docs/upstream.md). | test, scratch engine |
| A page outside iii's console: iii draws only console pages and MCP Apps views, and ships no component kit for anything else. | ui-sdk's headless components (keyboard, focus, ARIA) rendered by Effect UI (`effect/ui`) through `@ui-sdk/effect`, with state in Effect atoms shared by `UiAtom`. The adapter is an open proposal to ui-sdk ([vercel-labs/ui#1665](https://github.com/vercel-labs/ui/issues/1665)); `packages/ui-sdk-effect` builds it from one commit of its branch, copied unchanged and checked against the commit. On React, shadcn's components take the same atoms (`examples/shadcn-atoms`). | ours only | No Effect adapter of ui-sdk is released. The package is temporary: when one is, pages switch to it and the package goes. A popup's `container` does nothing yet: Effect UI cannot render a subtree under another node (recorded in docs/upstream.md). | test |
| A page's script is bundled by esbuild (`buildWorkerUi`); iii's pages hold no Effect. | Code a page reaches imports Effect's modules (`import * as Schema from "effect/Schema"`), never a barrel: esbuild keeps every module a barrel re-exports whole (evanw/esbuild#1420). | ours only ✔ | The greeter's page went from 168 KB to 64 KB gzipped. `node scripts/effect-imports.ts` moves an import. | source |
| A page reaches the engine through the console's client, by function id; nothing stops a page from importing another worker's contracts. | A page's bundle holds no other worker's function ids, only its own and the browser handlers it registers; a service's contracts take connect's failures and `account` from `connect/service-contract`. | ours only ✔ | A page that imported `connect/contracts` carried all 24 of connect's contracts, `connect::request` and `connect::clients::set` among them, to call one function of its own. | source |
| A console page calls its worker by string with hand-written types (`host.iii.call<T>(id, payload)`). | Contracts import from `iii-effect/contract`, which needs no Node, so the worker's page imports them too; a worker with a `ui/` must have contracts that bundle for a browser. | ours only ✔ | One contract for the worker, its callers and its page; no copy of its types to drift. | source |
| A function's `private: true` lets only its own worker call it; MCP Apps' `_meta.ui.visibility` (`["app"]`) tells MCP hosts to list a function for views and not the model, and the engine refuses nobody for it. Measured on iii 0.27.1 with `ade` 1.11.10: another worker, the console page (`browser:<id>`), a view through `mcp-apps`, `iii call` (`iii-cli:call`) all reach a `visibility: ["app"]` function; `private` refuses every one of them but the worker itself, its page and views included. | `callers: "app"` on a contract: `serve` refuses every caller but the worker and a `browser:` connection (its page in iii's console), and a call the engine names no caller for. `mcp-apps` is refused too and never offers such a function: nothing at the door proves a person, so every call through it is an agent's, which it puts to `agent-guard` and `approval-gate` before it runs. A function marked `visibility: ["app"]` says `callers: "app"`, or `callers: "any"` when another worker or a view through the door calls it. | ours only ✔ | The engine has no marking that lets a worker's page in and keeps other workers out. The check is by the name the engine gives the caller's connection: a running worker's name cannot be taken while it runs, but any connection may name itself `browser:`, so it stops a careless caller, not one that sets out to pose as the console. Recorded in docs/upstream.md. | scratch engine |
| A function's metadata says nothing of whom it acts for; `approval-gate` holds what its settings name. | Every function but an event (`private`) is `readOnly: true` or says in whose name (`onBehalf`: `spends`, `sends`, `acts_physically`, `administers`, `sends_to_person`, `nobody_else` for a write that changes only the person's own things or the worker's own state, costs nothing and reaches nobody else), an `administers` write (arbitrary code with an account's rights, a whole system's setup, who else may use it) always refuses for now, is in agent-guard's `DEFAULT_DENY` and is denied first in its worker's `iii-permissions.yaml`, and a spend, send or physical act asks the person before its handler does anything but log, bind its input and decode it (`person-approval`) or says why it refuses first (`refuses`, served by `refusing`), or, as a backend behind a hub that asked (`approvedBy`), refuses every caller but the hub's worker first and is not offered to agents. | ours only ✔ | Whether a call needs a person's approval is read from the contract, so every write has to say it; judging only marked functions would pass a send nobody marked, and `internal` or `visibility` hide a function without keeping any caller out. Writes unmarked before the rule are listed in one file per worker, `scripts/on-behalf/<worker>.json`, so pull requests about different workers do not collide there; the lists only shrink: `--since` fails a pull request that adds to them, or lets a write leave other than by saying it sends, spends or acts, unless that file's `exits` (append-only) say where it went and why. Those that send or spend are kept apart, each with why, and counted on every run. The handler checks read handler source, not control flow: before the approval only the logger, Effect's log, consts from the input, a decode of it and a check of it may come, a tap on a refusal may only log, a check or a refusal's note is followed through the worker's own helpers, and what a helper of another package does is not seen. A backend cannot ask, since the hub spent the approval, so what keeps it safe is that only the hub reaches it. An `administers` write is one no describe line of one call bounds, so no agent reaches it whatever a person allowed, and `requirePersonApproval` refuses it (`administers_not_for_agents`) until a decider's own call can be told apart from one an agent released. | source |
| `process.on('SIGTERM', () => iii.shutdown())` by hand in the template. | `runMain` (signals, drain, exit codes). | ours only | Same behaviour, wrapped. | source |

### Settings

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `configuration::ensure` with a JSON Schema and defaults at start, observe `configuration::on-updated` filtered to the entry, re-read with `configuration::get`; hot reload by default. | `defineSettings` does exactly that. | same | iii's SDK has no helper; `worker-node-ade` writes it by hand. | docs, source |
| Secrets as `secret://NAME` references the secrets worker resolves. | The same (`SecretRef`). | same |  | docs |
| The configuration docs describe forms from schemas. ADE needs a worker to register a form, as `judge` does. | `defineSettings` registers the worker family in `metadata.ui_form` and serves a shared schema-driven form as an independent script through `ade::ui::asset`. | same | The console handles validation and saving. | source, scratch engine |
| `<worker>::on-config-change` denied to agents in `iii-permissions.yaml` ("required for every integrated worker"). | The same in every worker with settings. | same ✔ |  | docs |

### Permissions (`iii-permissions.yaml`)

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `version: 1`, `rules:`, first match wins, `'!id'` denies, no match needs approval; nothing loads the file at run time. | The same. | same ✔ |  | docs, source |
| Event functions, reload hooks and plumbing denied. | Reload hooks and `media::on-job` denied; `connect`'s pages, `tokens::on-store-changed` and `accounts::on-changed` are not. | accident ✔ | Deny them in `connect`. | source |
| Rules name only functions the worker has. | The same, unchecked. | same ✔ | The check fails a rule that names no function of the worker. | source |

### README (the registry page)

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `# <name>`, one paragraph, `## Install` (`iii call compose::add worker=<name>`), `## Quickstart` (1–3 functions, ≤30 lines), `## Configuration`; a how-to, not a reference (`worker-readme.md`). | `# <name>`, then `## Functions`, `## View`, `## Settings`, `## Permissions`, `## Observability`; no Install, no Quickstart; Settings instead of Configuration. | accident ✔ | The README is the worker's page on the registry: a stranger needs Install and Quickstart first. The templates are converted ([#46](https://github.com/JustYannicc/iii-workers/pull/46)); our Functions, Permissions and Observability sections stay after iii's three. The eight older workers are on `README_NOT_YET`, which can only shrink. | docs, source |
| Links absolute: a relative link out of the worker folder 404s on the registry. | `../mcp-apps`, `../connect/README.md#…` in several READMEs. | accident ✔ | The templates link absolutely ([#46](https://github.com/JustYannicc/iii-workers/pull/46)); the older workers convert with their README. | docs |
| Names the workers it needs through `dependencies`. | `docs/publishing.md` asks the README to name them instead; several don't. | accident | Moot once `dependencies` are declared (above). | source |

### Versions and publishing

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| Version in `package.json` only; immutable on the registry; CI fails a version lower than the base branch's. | Version in `package.json`, bumped by hand; CI fails a pull request whose published version is on the registry with other bytes ("bump the version", `pnpm registry-check`). | accident ✔ | Compared with the registry's own SHA-256, not with `origin/main`: only a published version is immutable. | docs, source |
| `iii-sdk` pinned exactly on the engine's minor (theirs 0.27.0). | 0.28.0, exact. | same |  | source |
| Publish: a `.tar.gz` with `iii.worker.yaml` at its root, `README.md`, `--skills ./skills`, functions read from the worker connected under its name. | `pnpm pack-worker` and `pnpm publish-worker` do that. | same |  | docs, run |
| CHANGELOG optional (7 of 94). | None. | same |  | source |

### Observability

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| Rust `tracing`; Node `console.*` with a prefix; the SDK's `execute <fn>` span per call. | One evlog wide event per invocation, sent through the engine's `engine::log::*` functions in the call's trace. | on purpose | Decided (AGENTS.md). | source |
| The SDK copies every function's input and output onto its `execute` span unless `III_DISABLE_TRACE_PAYLOADS` is set for the process; `secrets` sets it in its own code. | Every worker imports `iii-effect/private` first, which sets it whatever the environment says; one whose inputs and outputs hold nothing of a person's says why it leaves payloads on (`// Trace payloads stay on: <why>`; only `greeter`). | same ✔ | Off by default: a worker that forgot the line kept payloads on, and `??=` let a host's `0` or `""` turn capture back on. `pnpm check:worker` requires the import or the reason and refuses the variable set or read by hand; `node scripts/trace-payloads-codemod.ts` converts either. | source |
| The SDK's helpers patch `fetch` by default, adding the caller's `traceparent` and whole `baggage` to every request whatever its host; Effect's HTTP client adds `traceparent` and `b3`. | `layer()` turns both off in every worker (`packages/iii-effect/src/trace-headers.ts`): a worker's own requests carry no trace context, one to the engine's own http worker included, and calls through the engine keep theirs. | on purpose | Baggage carries what callers put in it, which can be a person's words, and a trace id tells every outside service which requests one call chain made; nothing outside the engine needs either. `pnpm check:worker` refuses the names that would put them back or connect around `layer()`. | source, test |
| `@iii-dev/helpers/observability`: `Logger`, `safeStringify`, `redactAndTruncate`. | `iii-effect`'s wide event does its own JSON-safe copy, cap and path stripping. | rebuilt | Keep: the helpers write one record per call, not one per invocation, and do not strip host paths. Nothing to switch. | source |
| `engine::logs::list`: 1000 records in memory, no attribute filter. | `events` stores wide events in SQLite and searches any field. | rebuilt | Keep until the engine filters by attribute (docs/upstream.md, "Logs: filter by attribute"). | docs, run |

### Skills (`skills/SKILL.md`)

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| Who reads a skill: `iii-directory` installs it from the registry; harness agents see its `description` on every turn and read the body when they ask (`directory::skills::get`). The engine has no skills of its own. | Every worker has a skill, but none is on the registry, so no agent sees one: the live `directory::skills::get` for `reader` answered that it ships no skill doc. | accident | They appear once a worker is published. Until then nothing in iii reads them. | docs, run |
| Optional (48 of 94 have one). | Required. | same ✔ | Stricter than iii: the skill is how an agent picks a function. | docs |
| One `skills/SKILL.md` per worker: front matter `name` (the worker's name) and `description` (what it solves, when to reach for it); `# <name>`, prose; `## When to Use`, `## Boundaries`, `## Functions` one line each; `## Observing events` when it hosts an event; no schemas; under about 120 lines. Topic guides beside it, never one file per function. | All ten follow the layout, 26 to 68 lines. | same ✔ |  | docs, source |
| `## Functions` lists every function. | `connect` left out six (`accounts::link`, `accounts::label`, `clients::list`, `clients::set`, `pages::link`, `tokens::on-store-changed`). | accident ✔ | Fixed in [#43](https://github.com/JustYannicc/iii-workers/pull/43); the check fails a skill that leaves out a function that is not internal. | source |
| The observing example runs on the pinned SDK. | `media`'s uses an old `registerFunction` form and a filter without `input.` and `$eq`. | accident | Fixed in [#47](https://github.com/JustYannicc/iii-workers/pull/47). | source |
| The description says when to reach for the worker. | `media`, `reader` and `door` say only what they are; the template said "two-function" and has three, so every copy started wrong. | accident | Template fixed ([#46](https://github.com/JustYannicc/iii-workers/pull/46)); the three in [#47](https://github.com/JustYannicc/iii-workers/pull/47). | source |
| Skills reach the registry through `registry publish --skills ./skills`; iii's own bundles do not carry `skills/` or `README.md` (the CLI's README says leave them out; nothing enforces it). | `pack-worker` puts both in the bundle and `publish-worker` passes `--skills ./skills`. | accident | Leave them out of the bundle once the rename has landed in `pack-worker`. | docs, source |

### Registry

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `registry check` (offline) wants a `.tar.gz` with `iii.worker.yaml` at its root, `name`, `scripts.start`, no `scripts.setup`. | `greeter`'s bundle (then `signalbox-hello`) passes. | same |  | run |
| A bundle without `scripts.install` warns on every start; iii's bundles set one. | None set. | accident | Set `install: ""`: there is nothing to install. | docs |
| `registry publish` takes `--tag next` for a candidate and `--access` for a private `@org/name` (CLI 0.10). | `publish-worker` passes `--access public` and drops every other flag silently. | accident | Pass the flags on, or refuse them. | source, run |
| The version comes from the worker folder's `package.json`; private binaries are allowed to any organisation. | `docs/publishing.md` says the bundle's `package.json`, and that binaries need a verified organisation. | accident | Correct the doc. | docs |
| Functions and their schemas are read from the worker connected under its registry name, internal and private ones included, and shown on the page. | The same; the check holds every registered function to a description and typed schemas. | same ✔ |  | docs, source |

### Lint: ultracite's presets

`oxlint.config.ts` extends ultracite's `core` and turns on its optional presets ([ultracite.ai/docs/presets](https://www.ultracite.ai/docs/presets)), so every worker and every new copy of a template gets them through `pnpm check`. Only anti-slop is bundled in ultracite; gdp's plugin comes with `@gdp-ts/core`, and landmines' with `@interfere/landmines` (next section). React pages under `ui/` and `iii-effect-ui`'s React side are the TypeScript UI the root lints, so react applies to those; `examples/` and `packages/ui-sdk-effect` are left out, since each installs and lints on its own.

Findings that were there at adoption are counted per file in `lint-counts.json`: the rule is off in those files only, so new files and new workers meet it as an error, and `scripts/lint-counts.ts` (run by `pnpm check`) re-lints with every counted rule on and fails when a file's count grows ("fix the new one") or shrinks (`pnpm lint:counts --lower`). Code moved out of a counted file into a new one carries its count with `pnpm lint:counts --move <from> <to>`, which moves only what the old file lost and the new file has, so a finding written during the move is still an error. Only landmines has a per-file `allow` of its own; this is the same thing for the presets that do not. Counts are exact, so a count that is too high fails as well; the other way to bless a finding, raising its count or turning its rule off for the file in the same change, is what `pnpm lint:counts --since origin/main` refuses. Pull-request CI runs it against the merge base: it fails when a count in `lint-counts.json` or a landmines `allow` rose or appeared, unless the rule's total did not rise (a count moved with its code), when the config weakens a rule, and when a disable comment turns a landmines or preset rule off that the merge base did not. The config is compared as oxlint resolves it (`oxlint --print-config`, each side under the filename `oxlint.config.ts` in a repository-shaped temporary directory and loaded with `LINT_COUNTED=1` so the counts' own overrides are left to the counts; `scripts/oxlint-config.ts`), so what its TypeScript builds counts as much as what it spells out: a rule weaker for every file (a warning is weaker than an error, since `pnpm check` passes warnings), an override that makes a rule off or a warning for files it did not before, or one with options of its own, an override that made a rule apply that is gone or changed, overrides of a rule in another order, a new `ignorePatterns` entry, a plugin no longer loaded, a weaker category, changed options on a rule that is on, and any other setting changed (env, globals, settings, options) fail, and a config oxlint cannot resolve fails rather than being guessed at. It reads the merge base and the head as git objects (`git ls-tree -z`, one `git cat-file --batch`), never a diff or the working tree, so git's diff settings, binary detection, path quoting, symlinks and where the checkout is make no difference (`scripts/git-objects.ts`). For every file oxlint lints whose blob changed, Babel's parser finds the comments, so text in a string, a template or JSX is never one, and `scripts/oxlint-directives.ts` reads each as widely as oxlint honours it or wider: `oxlint-` and `eslint-` alike, `disable`, `-next-line` and `-line`, any case, any whitespace including a carriage return, and a bare name to rules of plugins active for that file; a known plugin prefix stays with that plugin, while an unknown prefix resolves by rule name among active plugins; a comment naming no rule turns every rule off. The head's disables are compared with those at the same path at the merge base as a multiset keyed by scope, rule and the code each covers: the SHA-256 of that code's text with every whitespace character taken out, where a next-line disable covers the next line, a line disable its own line less the comment, and a range the text from the comment to the first enable after it of that rule or of every rule, or to the end of the file (so a range with no enable at the top of a file covers the whole file, and any change under it fails). One more of a landmines or preset rule (or of every rule) over the same code fails, so moving a disable, or a range's enable, onto other code fails while reformatting passes; a next-line disable made file-wide is a new one, and an `oxlint-enable` taken from a range that is left fails too. Renames and copies are not followed: a moved file is new, and every disable in it counts. A link to code is a finding of its own, and so is an oxlint config in a folder (`.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.*`) that the merge base does not have as it is, since oxlint would read it for that folder; every lint here passes oxlint `--disable-nested-config` too, and the system's empty file as `--ignore-path`, so a root `.eslintignore`, oxlint's default ignore file, hides nothing (`OXLINT_FLAGS`, in `lint:counts` and through ultracite in `pnpm check`); an `.eslintignore` the merge base does not have as it is is a finding as well. oxlint skips a file a `.gitignore` names even when it is tracked and even with `--no-ignore`, so every mode of `lint:counts` fails on a tracked file it would lint that `git ls-files -ci --exclude-standard` lists; that one reads the checkout, where oxlint runs. Only a file pinned in `scripts/pinned-files.json` for `lint directives`, as the merge base pins it and with exactly its pinned bytes, is left out: the free Dashboard Blocks' generated `forms.tsx` and `table.tsx`, whose disables are their authors', given with their reasons. A pin the change adds or changes is a finding, as is any `oxlint.config.ts` text change except lowering numeric landmines `allow` counts, a resolved lint-package version or integrity change in `pnpm-lock.yaml`, or an override or patch for those packages: those pull requests are merged by hand after an independent read ([AGENTS.md](../AGENTS.md)), and the rules a disable may not name are those of the merge base's `oxlint.config.ts` and the head's together. `--adopt` raises counts, for adopting a rule set and for an integrator's replay of a merge on `main`. A count is per rule and file, so it cannot see a swap: fixing one finding and adding another of the same rule in the same file keeps the count, and `pnpm check` passes. That is the known limit of counting; a review of the change is what sees it. `pnpm check` takes under a minute, most of it the JS-plugin pass.

| Preset (8.3.2) | Here | Fixed | Counted | Where a rule meets a convention |
| --- | --- | --- | --- | --- |
| `core` | on, but one rule | — | — | `typescript/consistent-return` is **off**: Effect's `missingReturnYieldStar` asks for `return yield* Effect.fail(…)` in a generator that otherwise returns nothing, which the rule reports. It takes no option that exempts generators and an override selects files only, so it is off everywhere, and `noImplicitReturns` in `tsconfig.base.json` and the page configs reports a function that misses a return. |
| `anti-slop` (bundled) | on, 17 of its 18 rules | — | 2,789 in 13 rules | Its rules ask what Effect Schema already asks: parse at the boundary, name the type, no `unknown`, `typeof` or `Reflect` outside a type guard, a `SAFETY:` comment on every type assertion (agrees with comments that say why). `no-conditional-empty-object-spread` (624) meets our `...(x === undefined ? {} : { x })` idiom for `exactOptionalPropertyTypes`: the rule wins, build the object in statements. `require-readable-spacing` is **off**: layout is oxfmt's, and its autofix would reflow nearly every file. |
| `gdp` (`@gdp-ts/core` 0.1.0) | on | — | 150 (`no-type-assertion`) | No type assertion except `as const` outside `proofs/`; the same 150 sites anti-slop wants a `SAFETY:` comment on. The one proof so far is `person-approval`'s `PersonApproved`, minted in `packages/person-approval/src/proofs/`. |
| `react` (built in) | on for `**/ui/**/*.{ts,tsx}` and `packages/iii-effect-ui/src/**/*.{ts,tsx}` | — | 24 in 10 rules (with `jsx-a11y`) | gateway's page only. |
| `shadcn` (`@shadcn/lint`) | on in `examples/shadcn-atoms`' own `lint.config.ts`, for its components and tests | — | — | Design-system rules for Tailwind and shadcn components: theme tokens, no arbitrary values, no inline styles, no restyling a component outside its variants. They apply where there is a shadcn design system of our own, and the only one is that example, which installs and lints on its own; console pages draw with `console-blocks`' generated files, which are left as the shadcn CLI wrote them; iii's `lintWorkerUi` lints a page's own files, not the blocks, and a page's own class names on a block are held to iii's rules, not to `@shadcn/lint`'s. |
| `landmines` | ultracite's preset **not used** | 6 | 53 | 8.3.2's preset loads entry points landmines 0.2 dropped, so it cannot load 0.4; the fix is on ultracite's main ([ultracite#895](https://github.com/haydenbleasel/ultracite/pull/895)) and in no 8.3 release. 0.4.0 is registered directly (next section). |
| `vitest`, `jest` | off | — | — | Tests run on Vitest and assert with `node:assert`; the `vitest` preset is a decision of its own. |
| `js-plugins` (sonarjs, github, react-doctor) | off | — | — | Not adopted: three more dependencies, and core already holds the rules of theirs we use. |
| Effect | not a preset | — | — | Ultracite documents two routes. Its recipe patches the installed `oxlint` and `oxlint-tsgolint` binaries and pins their versions; that one is not used, because it patches binaries. The other, documented since [ultracite#903](https://github.com/haydenbleasel/ultracite/pull/903) (merged as `b1683c3`), runs Effect's diagnostics in the type checker without patching anything, and that is the one here: `pnpm typecheck` runs `@effect/tsgo`'s Effect-patched tsrs beside `tsc`, `tsc` is the gate, and Effect's diagnostics at error or warning fail the run (`tsconfig.effect.json`, AGENTS.md). None run in `pnpm check`. |

### Lint: `@interfere/landmines`

[landmines](https://github.com/interfere-inc/landmines) 0.4.0, Oxlint rules against the shortcuts that make a check green without making it true. It runs in `pnpm check` from `oxlint.config.ts`, so every worker and every new copy of a template gets it with no wiring of its own. Ultracite does not ship the rules. 8.3.2 ships an opt-in `ultracite/oxlint/landmines` preset: configuration for a plugin you install yourself, written for landmines 0.1 (it loads `@interfere/landmines/testing` and three other entry points that 0.2 dropped), turning on 10 rules including `no-comments` and `no-explicit-return-types`. The one rule of ultracite's own with the same aim, `vitest/no-conditional-expect` in its `vitest` preset, works only under Vitest. So the plugin is a dependency either way. 0.4.0 is registered directly because ultracite's preset for 0.4 is on its main ([ultracite#895](https://github.com/haydenbleasel/ultracite/pull/895)) and in no release. With that preset in `extends`, our list would keep only where we differ from it: the `allow` counts, `colocated-tests` (iii's layout puts tests in `tests/`), `no-comments` (comments here say why) and `no-explicit-return-types`. Counts are exact: a file's count fails when it grows and when it shrinks, so the list only goes down.

Our tests run on Vitest. Node tests assert with `node:assert/strict` and browser tests use Vitest’s `expect`. Checked with a fixture each way: `no-fixed-sleep` (a `setTimeout` promise, `timers/promises`), `no-flake-masking` (`{ timeout }`), `no-unsignaled-poll` (a deadline loop), `no-shared-signal`, `no-cold-start-in-test`, `no-cold-import-in-test` and `no-imported-mutation` see the tests under either runner; `no-test-doubles` sees Vitest's `vi.spyOn` and `vi.fn`, and a global replaced with `Reflect.set`, but not `node:test`'s `mock`; `no-conditional-expect` and `no-elapsed-time-bound` read `expect` only, so they guard nothing `node:assert` does (`assert.ok` under an `if`, `assert.ok(Date.now() - start < …)`).

| Rule | Set | Here | Why, findings |
| --- | --- | --- | --- |
| `no-conditional-expect` | correctness | on, **sees nothing of `node:assert`** | Reads `expect` only, so it guards nothing while the tests assert with `node:assert`. |
| `no-silent-catch` | correctness | on | 3 fixed: the gateway page swallowed unexpected rejections; they go to `reportError` now. |
| `strict-msw`, `no-stale-render-assertion`, `no-project-max-workers`, `no-self-container-query` | correctness | on | Nothing here uses them yet. |
| `no-test-doubles` | suspicious | on | Sees Vitest's `vi` and a global replaced with `Reflect.set` (one test does that on purpose and has the rule off). |
| `no-fixed-sleep` | suspicious | on | 1 counted: a window in which nothing may happen, with no event to wait for. |
| `no-flake-masking` | suspicious | on | 5 counted: 3 in Effect's own suite, ported as it is; 1 bound on a test that hangs without a backoff; and `vitest.config.ts`'s `testTimeout` of 30 s, the one ceiling for every test (`node:test` had none, and `waitFor` gives up at 30 s). A test over 5 s is printed as slow (`slowTestThreshold`) and listed by CI, to be made faster. |
| `no-cold-start-in-test` | suspicious | on | 32 counted: the process is what those tests test (git, tar, a worker's exit code, its shutdown on SIGTERM). Its premise is Vitest's 5 s default budget; the ceiling here is 30 s, and a test over 5 s is printed as slow. |
| `no-cold-import-in-test` | suspicious | on | 2 fixed (static imports), 2 counted: the import runs after the test sets the environment it reads. |
| `no-imported-mutation` | suspicious | on | 3 counted: workflows under test read a switch the test flips. |
| `no-elapsed-time-bound` | suspicious | on, **sees nothing of `node:assert`** | Reads `expect` only, so `assert.ok` on `Date.now()` passes it. |
| `no-unsignaled-poll`, `no-shared-signal`, `no-parameter-branch`, `no-styling-class-assertion`, `no-clipboard-read-text` | suspicious | on | No findings. |
| `package-exports` | restriction | on | Explicit entry points, as `./contracts` is. No findings. |
| `no-github-scripts` | restriction | on | CI calls `pnpm` scripts, never code under `.github`. No findings. |
| `no-inline-hex-encoding` | style | on | No findings. |
| `max-file-lines` | pedantic | **off, undecided** | 10 files over 500 lines. Its `allow` is an exact line count, so every edit to `connect`'s `contracts.ts` would fail lint until the count is changed in the same pull request. Agrees with "reassess a file's boundary near 300 lines", not with "never split by count alone". |
| `max-exports-per-module` | pedantic | off | 285 findings: `contracts.ts` exports every contract of a worker on purpose. |
| `max-files-per-directory`, `no-prefix-cluster` | pedantic | off | A worker's `src/` is one file per concern (`view-spec.ts`, `view-client.ts`); no convention says otherwise. |
| `declared-test-inputs` | pedantic | off | For Turbo; we have none. |
| `padding-between-statements` | style | off | Layout is the formatter's (oxfmt). |
| `no-explicit-return-types` | style | off | 1030 findings; an annotated return type on an exported function is part of its contract. |
| `no-comments` | restriction | off | We keep comments that say why (AGENTS.md). |
| `colocated-tests`, `test-file-names`, `test-dir-only-cross-functional` | restriction | off | iii's layout puts every worker's tests in `tests/` (its SOP requires the folder). |
| `no-scripts-directory`, `package-scripts` | restriction | off | `scripts/` holds this repository's own tools, run as `pnpm` scripts on purpose. |

### Things we built that iii also has

| iii | Ours | Kind | Why, or what to do | Evidence |
| --- | --- | --- | --- | --- |
| `@iii-dev/helpers/observability`: `Logger`, `safeStringify`, `redactAndTruncate`. | `iii-effect`'s wide event does its own JSON-safe copy, cap and path stripping. | rebuilt | Keep: the helpers write a record per call, not one per invocation, and keep host paths. Nothing to switch to. | source |
| `iii-sdk/state`: types of the state worker's payloads. | `iii-effect/state`: contracts with schemas. | rebuilt | Keep: the types carry no schema and no typed call. | source |
| Contract of `engine::functions::list`: none exported. | Defined twice (`door`, `reader`) and used in `iii-effect`. | accident | Export one from `iii-effect`. | source |

## `pnpm check:worker` against iii's own checks

iii has no worker linter of its own. iii-hq/workers' CI runs `.github/scripts/validate_worker.py` on each worker a pull request changes, `deployment_compiler.py compile-index` on every manifest, and `collect_worker_interface.py --assert-typed-schemas` on the functions a worker registers; `iii build` checks a bundle's `deploy`, `scripts`, base image and size. Each rule of `pnpm check:worker` (the table in AGENTS.md) is one of three kinds:

- **iii enforces it**: their CI fails a worker of theirs that breaks it.
- **iii's convention**: written in iii's guidelines (`DOCUMENTATION_GUIDELINES.md`, `worker-readme.md`, the SOPs) but not failed by their CI. [iii-hq/workers#2178](https://github.com/iii-hq/workers/pull/2178) (open) has `validate_worker.py` warn on the skill-doc and README ones.
- **ours only**: iii has no such rule.

Their checks run only in their repository, so every rule stays in `pnpm check:worker`, the ones iii enforces included.

| Rule of `pnpm check:worker` | Kind | In iii |
| --- | --- | --- |
| `iii.worker.yaml`, `README.md` and a non-empty `tests/` exist | iii enforces it | `validate_worker.py` |
| `package.json` exists | iii enforces it | the file `manifest:` names must exist |
| `skills/SKILL.md` and `iii-permissions.yaml` exist | ours only | both optional in iii (48 and 49 of 94) |
| `src/contracts.ts`, `src/index.ts`; `package.json` exports `./contracts` | ours only |  |
| Name: the folder | iii enforces it | `validate_worker.py` |
| Name: not a stock worker's, not a bare noun left for layers | ours only |  |
| Manifest: `name`, `language`, `deploy`, `manifest` set, with a known language and deploy | iii enforces it | `validate_worker.py` |
| Manifest: `iii_engine_version` is a semver range | iii enforces it | `validate_worker.py`; ours also requires the SDK's minor |
| Manifest: non-empty `tags` | iii enforces it | `validate_worker.py` |
| Manifest: `scripts.start` set, no `scripts.setup` | iii enforces it | `validate_worker.py` and `iii build` |
| Manifest: `license` and `description` set | iii enforces it | `deployment_compiler.py compile-index` fails a published worker without them; one line is ours |
| Manifest: `repo` | iii's convention | the publishing page's example has it; the manifest page does not, and sandbox-libkrun refuses it when a worker starts from a local path, until [iii-hq/workers#2177](https://github.com/iii-hq/workers/pull/2177) |
| Manifest: no keys iii does not know | iii enforces it | sandbox-libkrun refuses an unknown key when a worker starts from a local path, not in CI |
| `package.json` version is `MAJOR.MINOR.PATCH` | ours only | iii's CI fails a version lower than the base branch's |
| Every function: a description and typed request and response schemas | iii enforces it | `collect_worker_interface.py --assert-typed-schemas` |
| Every function id under `<worker>::`, kebab-case, outside a stock worker's namespace (a `provider-<id>` worker also serves `provider::<id>::` under llm-router's own names) | ours only | iii's ids follow it mostly; nothing checks |
| `iii-permissions.yaml`: `version: 1`, rules naming only the worker's functions | iii's convention | not checked |
| `iii-permissions.yaml` denies `on-config-change` and event functions | iii's convention | the configuration SOP; not checked |
| `skills/SKILL.md`: front matter `name` and `description`, `# <worker>`, the sections in order, no JSON block, under 120 lines | iii's convention | `DOCUMENTATION_GUIDELINES.md`; warned by #2178 |
| `skills/SKILL.md` lists every function | iii's convention | `DOCUMENTATION_GUIDELINES.md`; not checked (it needs the registered functions) |
| README: `# <worker>`, `## Install` with `iii call compose::add worker=<worker>`, a quickstart, `## Configuration`; no link out of the worker folder | iii's convention | `worker-readme.md`; warned by #2178 |
| README and skill name only functions the worker registers | iii's convention | "Before you ship" in `DOCUMENTATION_GUIDELINES.md`; not checked |
| Inside a loop, a `call(…)` whose failure is swallowed (`Effect.ignore`, a bare `Effect.option`, a `catch…` handing back only a value) says it first or says why not (`scripts/swallowed-loops-scan.ts`) | ours only | a poll that fails on every turn and says nothing is never seen |
| A file-level `oxlint-disable` is on line 1 | ours only | iii's Node workers use Biome |
| A service's description says where a person gets what its sign-in asks for, or `connecting.not_yet` (`scripts/connection-sources.ts`) | ours only | a row of the Connections page never asks for something its person cannot find |
| `package.json`'s `connections.needs` says what the worker needs to be connected, matches its imports and settings, and reaches `layer()` (`scripts/connections-needs.ts`) | ours only | iii 0.27 has no worker-level metadata to carry it, so `layer()` serves it as `<worker>::connections`; held so a worker built is never missing from the Connections overview |

## Keeping this true

- `pnpm check:worker` runs in CI and fails a worker that departs from a ✔ row.
- When iii ships a new worker or changes a convention, update this page in the same change as the code that follows it.
- [docs/upstream.md](upstream.md) holds what we would ask iii to change.
