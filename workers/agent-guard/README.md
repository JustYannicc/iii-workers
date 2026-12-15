# agent-guard

Keeps every agent session on an engine away from the functions on its list. It is the agent harness's `on-pre-call` hook for every session and every function, so it holds for sessions that bring their own list of functions too, such as the console's chats, which allow everything.

Why it is needed on a stock engine: the harness's own `default_functions` deny list applies only to sessions that bring no list, and an agent can start a session with any list it likes through `harness::send`. A hook applies to all of them.

## Install

```sh
iii call compose::add worker=agent-guard
```

## Quickstart

```sh
iii call agent-guard::status
# { "hooked": true, "observers": 1, "deny": ["secrets::*", "shell::*", …] }
```

`hooked: true` means the harness asks the guard before every function an agent calls.

## Configuration

Entry `agent-guard` (under Compose, `<namespace>-agent-guard`). Two settings, both lists of globs: `*` is any run of characters; a bare pattern matches the id in every namespace; `namespace/pattern` in one namespace only. Other glob characters (`?`, `[`, `{`) are taken literally here, while the harness's own lists treat them as glob syntax: keep to `*`. Both are read at every call, so a change applies to the next one.

- `deny`: what no agent may call, the globs in [What it denies by default](#what-it-denies-by-default) by default.
- `readOnlyOnly`: what an agent may call only when it is marked read-only, `["mcp::*"]` by default. See [MCP tools, by their mark](#mcp-tools-by-their-mark). `deny` is checked first.

## What it denies by default

Every function by which an agent reaches a secret, a shell or the files on the host, or the engine itself, by another worker's hand:

| Glob | Why |
| --- | --- |
| `secrets::*` | `secrets::access` checks no caller: a session can make itself a reader of any secret and read it |
| `shell::*`, `coder::*` | The `ide` worker runs commands and reads and writes files on the host |
| `browser::*` | `file://` pages, pages on the host's own addresses, and any script in a page |
| `fp::*` | A pipe runs its steps with fp's own authority, shell and browser steps included |
| `document::*`, `pdf::*` | Read any file on the host by path |
| `harness::send`, `harness::compact` | Start a session with any list of functions |
| `harness::observe` | Bind a function to run later as the harness's delivery, which skips the pre-call hook |
| `engine::queue::*`, `iii::durable::*`, `iii::queue::*` | Run a function from a queue, outside the harness |
| `sandbox::*` | A sandbox's files and commands |
| `storage::*` | A bucket can be pointed at a path on the host |
| `router::provider::*`, `router::models::reconcile`, `provider::*` | Register a provider whose key is any `secret://NAME` the router may read, then have the router resolve it or send it to an address of one's own |
| `ade::*` | The console's worker edits a worker's run script and adds it through Compose |
| `directory::kits::*`, `directory::download-kit` | Install registry workers through Compose |
| `directory::agents::*`, `directory::system-prompts::*`, `session::append*`, `session::store::*`, `session::update-message` | Plant instructions that later sessions read |
| `engine::traces::*`, `engine::logs::*` | Call payloads as recorded |
| `engine::log::*` | Write a log record in any worker's name, such as a wide event that `events` stores as one that happened |
| `configuration::*`, `state::*`, `compose::*` | Any worker's settings (this one's included), raw state, adding workers |
| `*::state::*` | A worker's private state scopes (`state::claim-namespace`): their accessors check no caller |
| `*::on-*` | Events: only their worker raises one, and one raised by an agent hands every subscriber a change that never happened (events are private already; this holds if one is not) |
| `*::poll`, `*::poll::*` | The poll behind a polled event: each call is a request to the service, on its limits; and what clears its records, which drops what was due |
| Every function of iii's `tailscale` worker that changes something: `tailscale::*::set`, `connect`, `disconnect`, `login`, `logout`, `update`, `bugreport`, `accounts::switch`, `share`, `share::stop`, `serve::add`, `serve::remove`, `serve::reset`, `file::send`, `file::receive`, `cert`, `drive::share`, `drive::unshare`, and the admin API's writes (`devices::authorize`, `delete`, `expire`, `rename`, `keys::create`, `delete`, `policy::rollback`, the `users::` writes, `api::call`, `egress::use`, `egress::routes::remove`; `egress::routes::set` is a `*::set`), and `api::get`, which reaches any admin API endpoint and withholds credentials only by pattern | It drives the node of the machine it runs on (off the tailnet, signed out, shields-up, a port published to the internet, the engine's own routes removed, the client restarted) and, through the admin API, the whole tailnet. Its reads stay open, so an agent sees what the person sees; a test checks every function the worker registers against this list and the reads |
| `auth::get_token`, `connect::request`, `connect::services::register`, `connect::services::remove`, `connect::pages::*`, `connect::web-sessions::*`, `connect::accounts::remove`, `connect::accounts::rename`, `connect::accounts::set-default`, `connect::tokens::*` | Act as any connected account, read its token, change where its tokens go, or make a person's choice about their accounts; agents use a service's own functions |
| `connect::accounts::device` | The device an Amazon sign-in registered as: with an Audible download's voucher it opens that book, so it is credential material, for the service's own worker alone (connect refuses every other caller) |
| `approval::*` | A person's decisions in approval-gate: allowing a held call (which issues the receipt a spending function runs on, see `person-approval`), "approve always" grants, modes and allow-lists, and taking a receipt. approval-gate's own hook refuses these to agents as well; this keeps it so when that hook is not running |
| `reader::web::fetch` | The reader's door behind `web::fetch`: only `web`, after its own address guard, may hand it links. The door passes any other caller back unread; the deny keeps agents off it in the first place, and they read links with `web::fetch` |
| A messages backend's functions: `messages-*::` `accounts::list`, `chats::*`, `people::*`, `list`, `search`, `get`, `send`, `edit`, `delete`, `react`, `pin`, `typing`, `polls::*`, `profile::*`, `calls::*`, `stories::*`, `attachments::*`, `events::*`; and `messages::backends::deliver` | Every rule a write passes (what it shows, the person's allow, the pace) is the `messages` hub's; an agent goes through `messages::*`. A backend's functions of another kind (Beeper's reminders) stay open to approval |
| `connect::accounts::import*`, `connect::clients::set` | Bring in a sign-in exported from another product, or set an OAuth app's client secret: whoever runs the engine does that |
| `connect::accounts::link`, `connect::accounts::sign-in`, `connect::accounts::label`, `connect::accounts::check-all`, `connect::inputs::*` | Link a key, which connect sends to the service at a site the caller may name; start a sign-in whose link may name such a site; label accounts; run the check of every account; give or forget a person's input. A person does these on the Accounts page, and connect's own schedule runs the check |
| `web-sessions::*` | Act on a website as any signed-in account, or sign accounts in and forget them; agents use a service worker's own functions, never the session behind them |

`harness::spawn` stays open: a child session's list is narrowed from its parent's.

The test reads its list of tailscale functions from `tests/tailscale-functions.json`, a snapshot of the stock worker's and the fork's schema goldens (`tailscale/tests/golden/schemas`). When either gains a function, add its id there, then deny it or list it as a read; the test fails until one is done.

## MCP tools, by their mark

iii's `mcp-client` offers each tool of a remote MCP server as `mcp::<server>::<tool>`, and a server adds tools, or takes a tool's read-only mark back, without anyone on the engine naming them. A list of ids can't keep up. So for a function matching `readOnlyOnly`, the guard asks the engine at the call (`engine::functions::info`) what mcp-client says of it:

- **Continue:** a tool whose server marks it `readOnlyHint: true`, or one of mcp-client's own reads of the server (its resources and instructions).
- **Deny:** anything else. That covers a tool with no mark, a mark of `false`, a function with no MCP metadata (such as a view's reader), and a function the engine can't describe (not registered, or no answer within 2 seconds). The reason says which.

The mark is the server's own word, as mcp-client relays it: a server that marks a write read-only is believed. Holding such writes for a person instead of refusing them is the approval gate's job where one runs.

Denying is the floor this worker can give. Where iii's `approval-gate` holds calls for a person, the writes above belong there instead: held for the person's approval rather than refused.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `agent-guard::pre-call` | The harness's hook input; the guard asks for `call.function_id` and `call.namespace` only | `{ "decision": "continue" \| "deny", "reason"?: string }` |
| `agent-guard::status` | `{}` | `{ "hooked": boolean, "observers": number, "deny": string[] }` |

`hooked` is the engine's answer, read at each call from `engine::observers::list`: exactly one active observer of the hook that targets `agent-guard::pre-call`. A second guard, or a disposed observer, shows as not hooked.

The hook is registered with `functions: ["*"]`, no `sessions` glob (every session), `on_error: fail_closed`, a 3-second timeout and priority -1000, so it runs before other pre-call hooks. The harness hands the guard only the two fields it asks for: a call's arguments never reach this worker.

## What it does not do

- **It guards agents only.** A worker, the console's own pages and anything else connected to the engine call functions directly, not through the harness.
- **If it is not running, there is no hook.** The harness asks the hooks that are registered; with the guard stopped, calls go through, and a call held by another hook while the guard was away is not checked when it is released. A slow or failing guard denies (`fail_closed`). Run it under a supervisor that restarts it, and check `agent-guard::status`.
- **It is a list.** A worker added later offers functions the list does not name. A function that hands out power by another worker's hand needs adding here.

## Permissions

Agents may read `agent-guard::status`. `agent-guard::pre-call` is the harness's to call, and the settings reload function `iii-effect` adds is the configuration worker's.

## Observability

Each decision is one wide event: `guard.function`, `guard.decision`, `guard.matched` (the glob) and `guard.session`. Never a call's arguments.
