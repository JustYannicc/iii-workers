# iii-workers

Workers for [iii](https://iii.dev) that make an engine useful for a person's own services and knowledge work: reading links, mail, calendars, tasks, files, the accounts they sit behind. They are built for Signalbox and run on any iii engine.

## What it is built with

- **[Effect](https://effect.website) 4** for every worker, through [`packages/iii-effect`](packages/iii-effect): a function is a contract with typed input, output and failures, and its handler is an Effect.
- **[evlog](https://evlog.dev)**: one wide event per call, in the call's trace on the engine.
- **[Ultracite](https://www.ultracite.ai) on [oxlint and oxfmt](https://oxc.rs)**, with its anti-slop, gdp and react presets (and shadcn's in `examples/shadcn-atoms`) and [landmines](https://github.com/interfere-inc/landmines). Its hooks lint what an agent edits and what a commit stages. `pnpm install` turns them on by setting git's `core.hooksPath` to `.githooks`; when that setting already holds something else, it leaves it and says how to turn them on.
- **pnpm, strict TypeScript and [Vitest](https://vitest.dev)**, with [`@effect/vitest`](https://www.npmjs.com/package/@effect/vitest) for Effect tests and `node:assert/strict` for assertions.
- **Templates and checks that make a new worker start correct.** `pnpm new-worker` and `pnpm new-service` copy [`workers/greeter`](workers/greeter) and [`workers/sample-service`](workers/sample-service); `pnpm check:worker` holds the shape iii's own workers have; CI scaffolds a fresh copy of each template and runs every check on it.

## How they fit iii

- **iii's stock workers are the layer.** These workers sit behind or beside them: they call `state`, `secrets`, `http`, `browser` and the rest, and never stand in for one. [docs/iii-way.md](docs/iii-way.md) maps every stock worker and where each of ours fits.
- **Where a stock worker lacks a seam, the change goes upstream.** [docs/upstream.md](docs/upstream.md) lists what we would ask of iii, evlog and Effect, with the evidence.
- **Accounts connect once.** A person signs in to a service through [`connect`](workers/connect), and every service worker uses that account by name.

## Built with

The templates (`workers/greeter`, `workers/sample-service`) use every one of these, so a worker started from them does too.

- **[iii](https://iii.dev)**: each worker is an iii worker on the Node SDK, `iii-sdk`, pinned to the engine's minor version.
- **[Effect](https://effect.website) 4**: a function is a contract of Effect Schemas and a handler that returns an Effect, through [`iii-effect`](packages/iii-effect). Effect's stores, schedules, queues and workflows run on the engine through [`iii-effect-adapters`](packages/iii-effect-adapters), [`iii-effect-workflow`](packages/iii-effect-workflow) and [`iii-effect-flow`](packages/iii-effect-flow). The whole repository is on one Effect version.
- **[evlog](https://evlog.dev)**: each function invocation is one wide event, with what the handler learned on it.
- **iii's console, with Dashboard Blocks**: a worker's page in iii's console sits in iii's own frame (`@iii-dev/console-ui`) and is drawn inside it with Dashboard Blocks' free blocks and shadcn's components, through [`console-blocks`](packages/console-blocks), built by iii's driver with the blocks' sheet scoped to the page and themed by the console. Its state, reads and calls are Effect atoms, through [`iii-effect-ui`](packages/iii-effect-ui).
- **[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)**: a function's result can carry a view that an MCP host draws, served through [`mcp-apps`](workers/mcp-apps).
- **Tooling**: pnpm, TypeScript, [Ultracite](https://www.ultracite.ai) on oxlint and oxfmt, and Node's own test runner.

## Workers

<!-- pnpm readme: from here -->

### Workers of our own

Layers and tools beside iii's own workers.

| Worker | What it does |
| --- | --- |
| [access](workers/access) | Verify private client keys and count team enrollment. |
| [agent-activity](workers/agent-activity) | What the agents' chats did in a stretch of time, and what waits on the person. |
| [agent-guard](workers/agent-guard) | Keeps every agent session away from the functions on its list, through the agent harness's pre-call hook. |
| [anki](workers/anki) | Anki flashcards kept by the engine, with decks, notes, cards, reviews, media, stats and sync with your own Anki sync server. |
| [apple-health](workers/apple-health) | Imports an Apple Health export into the health worker and reads what it has no kind for from the export. |
| [capture](workers/capture) | Keep original text and voice captures for later processing. |
| [chat-history](workers/chat-history) | Searches and reads your past conversations with AI assistants, starting with ChatGPT. |
| [chat-history-chatgpt](workers/chat-history-chatgpt) | Brings your ChatGPT conversations into chat-history from ChatGPT's data export. |
| [connect](workers/connect) | Connects accounts of outside services by sign-in, keeps them renewed, and sends requests as them. |
| [dictionary](workers/dictionary) | One list of a person's own words - spellings, the mishearings they replace and how to say them - shared by dictation, spelling checks and speech. |
| [disk-warning](workers/disk-warning) | Warns the person when a volume is running out of space and reports which folders grew. |
| [events](workers/events) | Makes the engine's wide events searchable by any field. |
| [flights](workers/flights) | Finds flight offers on Kiwi.com and builds a Google Flights link for the same trip. |
| [gateway](workers/gateway) | The model front door in front of CLIProxyAPI. Relays model traffic and records each turn, and reads accounts with their limits, models and usage. |
| [github-runner](workers/github-runner) | Runs the GitHub Actions jobs of your private repositories on your own machine, each in a fresh virtual machine. |
| [health](workers/health) | Health and body data from every source as one set of primitives, kept in the engine and synced, with samples, daily summaries, sleep, workouts and what changed since. |
| [inbox](workers/inbox) | Questions for a person and what waits across agent sessions. |
| [ledger](workers/ledger) | Record private pooled model usage and compare it with historical API prices. |
| [markdown-notes](workers/markdown-notes) | A folder of Markdown notes as a Git repository the engine holds, with search, links, tags, writes, history and sync with Obsidian on a person's devices. |
| [mcp-apps](workers/mcp-apps) | Offers each app's functions that have a view to MCP hosts, one MCP address per app. |
| [media](workers/media) | Gets video and audio from a link - its details, the file, its captions and its speech put into words. |
| [messages](workers/messages) | One door to a person's own chats on every network, with each network a backend behind it. |
| [narration](workers/narration) | Turns script lines into audio files with exact durations and word timings, one clip per line, in one voice. |
| [notify](workers/notify) | Tells the person something on a chat they already read, with a title, a body, how urgent it is, a link and actions. |
| [onepassword](workers/onepassword) | Keeps the values of iii's secrets worker as 1Password items, as its vault backend. |
| [onepassword-app](workers/onepassword-app) | Offers the person's website logins from the 1Password app on their own computer to iii's browser, unlocked by them for each sign-in. |
| [outgoing](workers/outgoing) | Puts a file of an agent's own chat or browser tab where another worker can send it. |
| [package-updates](workers/package-updates) | Explains pending registry and engine updates from a deployment's update report. |
| [photos](workers/photos) | One photo library for every caller, whatever library is behind it. |
| [podcasts](workers/podcasts) | Follows podcast feeds, public and private, keeps their episodes, and says when a new one is out. |
| [pools](workers/pools) | Serves team model traffic for Account Pools on a private socket, behind the ordinary Gateway. |
| [provider-edge](workers/provider-edge) | Microsoft Edge's online read-aloud voices as a speech provider behind llm-router's router::speak. |
| [provider-nemo](workers/provider-nemo) | Transcribe speech with a local NeMo-Speech.cpp recognizer. |
| [provider-sherpa](workers/provider-sherpa) | Local text-to-speech and speech-to-text on sherpa-onnx behind the model router. |
| [reader](workers/reader) | Reads a link and returns what it says as text - pages, PDFs, office files, video and audio, posts on X. |
| [rules](workers/rules) | Rules a person can read, answering continue, deny or hold for a call about to run, as the policy of approval-gate for agents and of the guard for everyone else. |
| [smart-home](workers/smart-home) | One place for a home whatever runs it (areas, devices, states, actions, history, change events, scenes, media, vacuums, appliances), with backends such as home-assistant behind it. |
| [swiss-open-data](workers/swiss-open-data) | Switzerland's public data as functions, from open-data catalogues and public transport in real time to weather warnings, addresses, holidays and waste collection. |
| [watch](workers/watch) | Track shared model capacity, forecast shortfalls and report incidents. |
| [watching](workers/watching) | One place for everything a person watches across services, with their lists, subscriptions, what is new, progress and a watch history of their own. |

### Services

One outside product each, reached as the accounts a person connected through `connect`.

#### Atlassian

| Worker | What it does |
| --- | --- |
| [confluence](workers/confluence) | Every operation of Confluence Cloud's REST APIs as a function, with pages, blog posts and comments read and written as text, for any Atlassian account connected through connect. |
| [jira](workers/jira) | Jira Cloud for any Atlassian account connected through connect. Issues, comments, worklogs, attachments, filters, boards, sprints, dashboards and projects, and every documented Jira and Jira Software operation as a typed function. |
| [jira-service-management](workers/jira-service-management) | Jira Service Management for any Atlassian account connected through connect, as a customer or an agent, with every operation of its REST API, Assets and Operations API as a typed function. |

#### Google

| Worker | What it does |
| --- | --- |
| [gmail](workers/gmail) | Everything a person does in Gmail, for any Google account connected through the connect worker. Search, read, organise, snooze, block, write, schedule and send, and manage filters, labels and settings. |
| [google-admin](workers/google-admin) | Administers a Google Workspace (users, groups, org units, domains, roles, devices, printers, rooms, audit and usage reports, data transfers) for an administrator's Google account connected through the connect worker. |
| [google-calendar](workers/google-calendar) | A person's Google Calendar across every connected Google account, with the agenda and busy times, events with their recurrence and Meet links, invitations, calendars, sharing and settings. |
| [google-contacts](workers/google-contacts) | Reads and changes the people a person keeps in Google Contacts, their groups and their organization's directory, for any Google account connected through the connect worker. |
| [google-docs](workers/google-docs) | Reads, writes and reviews a person's Google Docs, comments and suggestions included, for any Google account connected through the connect worker. |
| [google-drive](workers/google-drive) | Finds, reads and manages files in a person's Google Drive (sharing, comments, approvals, versions, shared drives), across every Google account connected through the connect worker. |
| [google-forms](workers/google-forms) | Reads, creates and changes a person's Google Forms, publishes or closes them and reads their answers, for any Google account connected through the connect worker. |
| [google-health](workers/google-health) | Fitbit and other data in Google's health platform as functions to read, and that source of the health worker, for any Google account connected through the connect worker. |
| [google-meet](workers/google-meet) | Reads a person's Google Meet conferences, recordings, transcripts and notes, and makes and manages meeting spaces, for any Google account connected through the connect worker. |
| [google-photos](workers/google-photos) | Google Photos behind the photos layer, and what only Google has, such as picking photos and videos, albums with enrichments and the person's Takeout archives, for any Google account connected through the connect worker. |
| [google-sheets](workers/google-sheets) | Reads and writes a person's Google Sheets, cells, tabs, structure and developer metadata, for any Google account connected through connect. |
| [google-slides](workers/google-slides) | Reads and edits a person's Google Slides presentations, for any Google account connected through the connect worker. |
| [youtube](workers/youtube) | Reads and changes a person's YouTube subscriptions, playlists and liked videos, and serves YouTube behind the watching layer, for any Google account connected through the connect worker. |

#### Others

| Worker | What it does |
| --- | --- |
| [apps](workers/apps) | Shows every app on the engine in one place, with what each does, what starts it, what reacts to it and a diagram. |
| [asvz](workers/asvz) | ASVZ, the university sports association, as functions - the timetable, a member's enrolments, enrolling and withdrawing at a person's pace, and events for followed lessons. |
| [audible](workers/audible) | A person's Audible library, listening progress, catalogue, wishlist, membership and purchases, playable copies of their books in storage, and events for new books and wishlist sales. |
| [audiobook-feed](workers/audiobook-feed) | Your audiobooks as private podcast feeds, one per book and one for the whole library, served from the engine and kept up to date. |
| [aws](workers/aws) | AWS accounts through IAM Identity Center, with the account and role picker, production marks and AWS's managed MCP server, for a sign-in connected through Connect. |
| [browser-hints](workers/browser-hints) | Points agents to installed functions when they open a website, while leaving the browser available. |
| [client-auth](workers/client-auth) | Checks a client's key for rbac-proxy and says which functions it may call. |
| [cloakbrowser](workers/cloakbrowser) | Supplies CloakBrowser, CloakHQ's patched Chromium, to iii's browser worker as its Chromium provider. |
| [command-line](workers/command-line) | Runs vendors' own command-line tools as accounts already connected in iii, without giving a tool the sign-in. |
| [dropout](workers/dropout) | Read Dropout's series, episodes and search, and My List and Continue Watching for connected accounts through watching. |
| [exa](workers/exa) | Exa's web search, answers with citations and page contents as functions, for any Exa key connected through connect. |
| [firecrawl](workers/firecrawl) | Searches the web, maps and crawls whole sites, and pulls structured data out of pages, through Firecrawl, for any Firecrawl key connected through connect. |
| [gitlab](workers/gitlab) | GitLab merge requests, pipelines and job logs, issues, repositories and search as functions, for any GitLab instance and account connected through Connect. |
| [google-cloud](workers/google-cloud) | Finds and creates Google Cloud projects, keeps the APIs our Google services need switched on and guides Google Sign-In setup through Connect. |
| [google-maps](workers/google-maps) | Everything a person does in Google Maps as functions - places, reviews, photos, addresses, routes with traffic, tolls and fares, weather and air quality through the Maps Platform API, the rest named with its route. |
| [grafana](workers/grafana) | Grafana dashboards, data source queries, alerts and annotations as functions, for any Grafana instance connected through the connect worker. |
| [home-assistant](workers/home-assistant) | Home Assistant as a backend of the home layer, over its WebSocket API. |
| [linkedin](workers/linkedin) | A person's own LinkedIn profile, read and edited through their own signed-in web session. |
| [luma](workers/luma) | Luma events from both sides, as a guest and as a host - events, registrations, tickets, guests, check-in, and changes raised as events - for any Luma account connected through Connect. |
| [messages-bridges](workers/messages-bridges) | A person's own chats on WhatsApp and other networks, through bridges running on this machine, as a backend of messages. |
| [migros](workers/migros) | Migros's online shop as functions, from catalogue and the usual items through cart, slots and checkout behind approval to orders and Cumulus. |
| [miro](workers/miro) | Miro boards and what is on them as functions, for any Miro account connected through the connect worker. |
| [nebula](workers/nebula) | Read Watch Later, saved episodes and followed creators from a connected Nebula account through watching. |
| [npm](workers/npm) | Publish packages to npm, move their tags and deprecate versions, each on your approval, and read what is there, as any connected npm account. |
| [patreon](workers/patreon) | A patron's Patreon memberships, tiers and the creators they support, as functions and behind the watching layer. |
| [planetscale](workers/planetscale) | PlanetScale's organizations, databases, branches, metrics and Query Insights as functions, for any PlanetScale account connected through connect. |
| [plex](workers/plex) | A person's own Plex Media Server and Plex account, with On Deck, the watchlist, history, progress and plays as they happen. |
| [sbb](workers/sbb) | A person's own SBB account, read as SBB's website shows it, from tickets and travelcards to companions and payment methods. |
| [simplelogin](workers/simplelogin) | SimpleLogin email aliases as functions, including an alias for a website in one call, for any SimpleLogin account connected through the connect worker. |
| [spotify](workers/spotify) | Spotify search, library, playlists, listening and playback control as functions, for any Spotify account connected through connect. |
| [todoist](workers/todoist) | Todoist's tasks, projects, sections, labels, comments, reminders and filters as functions, for any Todoist account connected through the connect worker. |
| [trello](workers/trello) | Trello boards, lists, cards and what is on them as functions, for any Trello account connected through Connect. |
| [twitch](workers/twitch) | Followed channels, who is live, new broadcasts, clips and sending chat from a person's own Twitch account, behind the watching layer. |
| [vercel](workers/vercel) | Vercel projects, deployments and their build logs as functions, for any Vercel account connected through connect. |
| [web-sessions](workers/web-sessions) | Acts as a person on a website that has no API for their account, in a browser already signed in, without any caller holding the login. |
| [withings](workers/withings) | Withings sleep mats, scales and watches as functions, and the Withings source of the health worker, for any Withings account connected through the connect worker. |
| [zendesk](workers/zendesk) | Zendesk Support tickets, their conversations, views and search as functions, for any Zendesk account connected through the connect worker. |
| [zoho-people](workers/zoho-people) | Attendance, time logs, leave and holidays in Zoho People as functions, for any Zoho account connected through the connect worker. |

### Templates

`pnpm new-worker` and `pnpm new-service` copy these; they are never published.

| Worker | What it does |
| --- | --- |
| [greeter](workers/greeter) | Proves a worker can register with the engine and be called. |
| [sample-service](workers/sample-service) | Sample Service's items as functions, for any Sample Service account connected through the connect worker. |

### Packages

Shared code the workers are built on; each is bundled into the workers that use it.

| Package | What it does |
| --- | --- |
| [address-guard](packages/address-guard) | Keeps a worker that opens links from being used to reach what only its host can reach. |
| [approval-receipt](packages/approval-receipt) | Checks that an answer given in approval-gate's name is the gate's. |
| [atlassian](packages/atlassian) | What the Atlassian suite's service workers share. |
| [console-blocks](packages/console-blocks) | Dashboard Blocks' free blocks and the shadcn/ui components under them, for a worker's page in iii's console, with the build that makes them work there. |
| [container-job](packages/container-job) | A worker can share work between calls and, when needed, run tools in rootless Podman. |
| [device-contracts](packages/device-contracts) | These are schemas and pure functions for describing devices and evaluating their reports. |
| [google-suite](packages/google-suite) | What every Google service worker (`gmail`, `google-drive`, `google-sheets`, `google-calendar` and the rest) shares beyond connect's kit. |
| [health-contract](packages/health-contract) | Watch and Gateway share the team Health panel's contract without importing each other's runtime. |
| [iii-effect](packages/iii-effect) | Write iii workers in Effect 4, with one evlog wide event per function invocation. |
| [iii-effect-adapters](packages/iii-effect-adapters) | Parts of Effect 4.2.1 that run on an iii engine. |
| [iii-effect-flow](packages/iii-effect-flow) | An automation as a declared **flow**. |
| [iii-effect-ui](packages/iii-effect-ui) | A worker's page in iii's console, written in Effect. |
| [iii-effect-workflow](packages/iii-effect-workflow) | Effect workflows (`effect/workflow`) that outlive the worker running them. |
| [item-pages](packages/item-pages) | What a worker needs to give a page its pull requests and issues (`<worker>::items::*`), beside the questions to its own service. |
| [linked-items](packages/linked-items) | What a worker needs to answer iii's harness about the pull requests, issues and tickets linked to a chat (`<worker>::linked-items::read` and `::find`) when a person has several accounts on several hosts. |
| [managed-contract](packages/managed-contract) | The ordinary Gateway and the managed worker share these definitions without importing each other's runtime. |
| [person-approval](packages/person-approval) | "A person approved exactly this". |
| [pool-restore](packages/pool-restore) | Compare an isolated PostgreSQL restore with a signed cutoff retained outside the database. |
| [pool-routing](packages/pool-routing) | Use `select` for a single authorized provider and canonical model. |
| [@justyannicc/pools](packages/pools-cli) | Use an existing private model gateway from Codex, Claude Code or T3 Code. |
| [@iii-workers/pools-tools](packages/pools-tools) | Optional counters for completed MCP calls. |
| [removed-accounts](packages/removed-accounts) | What a worker keeps about a connected account goes when the person removes that account on Connections. |
| [service-logos](packages/service-logos) | The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services. |
| [ui-sdk-effect](packages/ui-sdk-effect) | ui-sdk's components rendered by Effect UI (`effect/ui`, Effect's renderer in `effect` 4.2), through `@ui-sdk/effect`, for pages of ours that are not in iii's console. |
| [unix-peer](packages/unix-peer) | Verify both ends of a Linux Unix-domain stream before handing the connection to an application. |
| [zoho-suite](packages/zoho-suite) | What every Zoho service worker shares beyond connect's kit. |

<!-- pnpm readme: to here -->

## Run one

```sh
pnpm install
pnpm engine                        # a scratch engine of the pinned iii, on loopback; writes III_URL into .env
pnpm --filter greeter dev
pnpm call greeter::greet '{"name":"Ada"}'   # payload keys, the result, and the call's trace id on stderr
pnpm call secrets::set --payload-file ./secret-payload.json
pnpm engine stop
```

`pnpm call` prints payload key paths instead of values. Use `--payload-file <path>` for a secret-bearing input; it accepts only a regular file owned by the current user with mode 0600, and never prints its contents. Non-empty inline payloads are refused for `secrets::set`, `*::sign-in::step`, `connect::steps::step`, and contracts with a `writeOnly` input field. An omitted payload or `{}` is still allowed.

Full results print only when the function has a resolvable workspace contract, does not mark `returnsCredential`, and belongs to no service with `api.secret_answers`. The `secrets::*`, `*::sign-in::*` and `connect::steps::*` routes always show key paths. Contract and service metadata are the evidence that a result is safe to show; protected or unresolved functions print key paths and fixed errors. This hides every stock function without a workspace contract, except the two engine reads the proof steps use, `engine::logs::list` (a call chain's wide events, which carry no private content) and `engine::functions::list`, which print in full. `--show-payload` requires terminal stdout, shows only inline payloads for unprotected inputs, and never exposes protected results or errors. An agent never passes `--show-payload` or puts a secret value in a command; values come from a mode-0600 file written by a person or the secret card. A payload file replaced by a named pipe between its check and its opening makes `pnpm call` wait on the pipe: it reads nothing it did not check, but it can hang.

A worker's `dev` and `pnpm call` refuse any engine but this checkout's scratch engine; `III_ALLOW_SHARED_ENGINE=1` is for whoever applies merged code to a shared one. `pnpm engine --with <worker>` adds more of iii's stock workers.

For a published version, use `iii call compose::add worker=<name>` on a compatible engine. Registry bundles normally run in a VM and need a [supported host](https://iii.dev/docs/using-iii/compose). Check the worker’s README for required services and host access. For an unpublished worker, see [greeter’s local install](workers/greeter/README.md#install).

Configuration examples assume the default Compose namespace and a container named after its worker. Use the active `III_CONFIG_NAME` for reads and writes. Compose uses `<namespace>-<container-key>` unless you set `config_name`. A standalone worker without `III_CONFIG_NAME` uses its own name.

## Start one

```sh
pnpm new-worker inbox "What it does, in one sentence."
pnpm new-service notion Notion   # a service behind connect
```

Each starts as a renamed copy of a template that passes every check. [AGENTS.md](AGENTS.md) holds the conventions and says which page to read for what, [docs/check-worker.md](docs/check-worker.md) every rule `pnpm check:worker` enforces; [CONTEXT.md](CONTEXT.md) says what the words mean here; [docs/effect-on-iii.md](docs/effect-on-iii.md) says what each part of Effect becomes on an engine; [docs/publishing.md](docs/publishing.md) covers the registry. The tables above are written by `pnpm readme` from the workers themselves, and CI reruns it after every merge.

Apache-2.0. Some tests are copied or ported from [Effect](https://github.com/Effect-TS/effect) under its MIT licence; [NOTICE](NOTICE) names them, the largest being `packages/iii-effect-workflow/tests/effect-suite/`.
