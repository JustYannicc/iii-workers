# agent-guard

Keeps every agent session on an engine away from the functions on its list, and in mode `default_deny` away from every function nobody classified for agents. It is the agent harness's `on-pre-call` hook for every session and every function, so it holds for sessions that bring their own list of functions too, such as the console's chats, which allow everything.

Why it is needed on a stock engine: the harness's own `default_functions` deny list applies only to sessions that bring no list, and an agent can start a session with any list it likes through `harness::send`. A hook applies to all of them.

## Install

```sh
iii call compose::add worker=agent-guard
```

## Quickstart

```sh
iii call agent-guard::status
# { "hooked": true, "observers": 1, "deny": ["secrets::*", "shell::*", …], "readOnlyOnly": ["mcp::*"],
#   "trustedMcpServers": [], "mode": "list", "registry_loaded": true, "unclassified": 212 }
```

`hooked: true` means the harness asks the guard before every function an agent calls. `unclassified` counts the functions an agent cannot call in mode `default_deny` until the person classifies them; `agent-guard::functions` lists them.

## Configuration

Entry `agent-guard` (under Compose, `<namespace>-agent-guard`):

| Setting | Default | What it does |
| --- | --- | --- |
| `deny` | the globs in [What it denies by default](#what-it-denies-by-default) | Functions no agent may call, in every mode. `*` is any run of characters; a bare pattern matches the id in every namespace; `namespace/pattern` in one namespace only. Other glob characters (`?`, `[`, `{`) are taken literally here, while the harness's own lists treat them as glob syntax: keep to `*`. |
| `readOnlyOnly` | `["mcp::*"]` | Functions an agent may call only when they are marked read-only. See [MCP tools, by their mark](#mcp-tools-by-their-mark). `deny` is checked first; in mode `default_deny` the mark only ever refuses, and a function that `asks` or the person's choice holds for approval needs none (what that allows is in [Default deny](#default-deny), 9). |
| `trustedMcpServers` | `[]` | MCP servers (mcp-client's server names) whose own read-only marks the guard believes, by name or as `<service>-*` for every account of one service. A tool of any other server is refused as unmarked, since a server can mark a writing tool read-only; a newly imported server is not believed until a person names it here. mcp-client's own reads of a server (resources, instructions, views) need no trust. |
| `rateLimits` | `judge::evaluate`: 20 a minute, 500 a day | How often agents may call a function, a minute and a day: see [Limits on agents' calls](#limits-on-agents-calls). A function no entry names has no limit. |
| `mode` | `list` | `list`: an agent may call whatever `deny` does not name. `default_deny`: see [Default deny](#default-deny). |
| `reviewedWorkers` | `[]` | Workers whose marks the deployment reviewed, as `name` or `name@version` (the version `engine::workers::list` reports; with one, only that version is trusted). In mode `default_deny` their marked functions need no classification. |
| `reads` | `[]` | Functions the deployment lets run without a question, by exact id or `namespace/id`: reviewed reads of other workers, and changes of a reviewed worker that carry no mark. Also one tool on every account of an MCP service, as `mcp::<service>-*::<tool>`: see [One tool on every account](#one-tool-on-every-account). |
| `asks` | `[]` | Functions of other workers the deployment reviewed as needing the person's approval of each call, named as in `reads`, or every tool of an MCP service, as `mcp::<service>-*::*`: see [One tool on every account](#one-tool-on-every-account). |
| `holdServersAlsoIn` | `[]` | Where the gate has more than one list of functions that ask, the others to add the pattern to. |
| `personChats` | `[]` | Functions agents may call only in a chat a person started, by exact id or `namespace/id`, in mode `default_deny`: see [Only in chats a person started](#only-in-chats-a-person-started). |
| `personTurns` | `[]` | The same, and only in a turn nothing from outside began or joined. A function in both lists needs this too. |
| `personHarnesses` | `[]` | The harnesses whose chats count for both, by the name the harness gives them, such as `claude-code`. With none, no chat counts. |
| `personAnyHarness` | `[]` | Of the functions in `personChats` and `personTurns`, those for which the chats of every harness count. One that `personTurns` names goes by the turn alone in iii's own chats, since who opened them is known of new ones only. It opens nothing by itself. |
| `limitedToTurns` | `[]` | What agents may call only in a turn that goes back to a person, in the chats of every harness `unlimitedHarnesses` does not name. Patterns, as in `deny`: see [Less in the chats of other harnesses](#less-in-the-chats-of-other-harnesses). |
| `limitedNever` | `[]` | What agents in those chats may never call. Patterns, as in `deny`. |
| `unlimitedHarnesses` | `[]` | The harnesses free of these two lists, by the name the harness gives them, such as `iii` for iii's own chats. With none, both hold in every harness. |
| `ownSessionReads` | `[]` | Session reads kept to the chat they are called from, in either mode: see [A chat's own files and messages](#a-chats-own-files-and-messages). It only refuses; what opens a read is the rest. |
| `changesNeedGate` | `false` | While approval-gate is away, let agents only read, or in mode `list` nothing: see [While approval-gate is away](#while-approval-gate-is-away). |

Every setting is read at each call, so a change applies to the next one. Until the stored settings have been read once at start, the guard refuses every call.

## Default deny

In mode `default_deny` the guard decides each call from what is registered, not from a list of what someone thought of. It reads the engine's functions (`engine::functions::list`, internal ones included) at start, again each time the engine says its set changed (`engine::on-functions-changed`), and again whenever the connection comes back. Until it has read them once, and the person's choices with them, it refuses every call. A call goes on when the first of these that applies lets it:

1. `deny` names it: refused, in every mode. A call naming no namespace is refused when `deny` holds in any namespace the function is registered in. The guard's own writes (`agent-guard::classify`, `agent-guard::registry::refresh`, `agent-guard::servers::hold` and `agent-guard::servers::release`) are refused to agents in every mode whatever `deny` holds, since a list stored before they existed does not name them.
2. Its metadata says who calls it (`called_by`, iii-effect's `calledBy` on a deletion for good): refused, whatever anyone chose for it: in every mode once the guard has read the function from the engine. Before its first read, and for a function registered since the last one, `default_deny` refuses every call, while `list` lets on whatever `deny` does not name. So a deployment in `list` names such a function in `deny`, unless its worker refuses every other caller itself (`callers: "app"`). Such a function asks for no approval itself, because its worker says that no agent calls it, so one yes at the gate would run it. It is believed of any worker, reviewed or not, since it only refuses.
3. The person classified it with `agent-guard::classify`: `reads` goes on, `never` is refused, and `asks` goes on only by the person's yes: while approval-gate holds the call for them, or once they approved the function for that chat, which takes two answers that agree at each such call: the gate's own probe (`approval::evaluate`, for the call's session and namespaces) says it would hold the call, or that it would allow it while the person chose "Approve always" for exactly this function in this chat (`approval::get-settings`), so what counts is the configuration the gate runs, not only what is stored; and the gate's floor puts the function in `always_ask`, which no allow rule lifts (the probe sees no arguments, so an allow rule constrained on them could let the real call through). In mode `full` the gate lets through anything else, so the guard refuses an `asks` the gate would allow for any other reason, and one it cannot ask about. Classifying a function `asks` adds its id to the gate's stored `always_ask`.
4. `personChats` or `personTurns` names it: it goes on only from a chat a person started ([Only in chats a person started](#only-in-chats-a-person-started)). This is a condition on top of the rest: neither the person's `reads` nor the setting's opens it to another chat, and one that is on `asks` as well still asks.
5. The settings `reads` and `asks` name it: as the person's choice, which wins over them. `asks` wins over `reads`, and either naming it wins over an `asks` of its whole MCP service. With `changesNeedGate` a reviewed worker's change that `reads` names is still a change ([While approval-gate is away](#while-approval-gate-is-away)).
6. Connect held the MCP server for the person. Its other tools ask for approval, including tools added later. See [Holding one server](#holding-one-server).
7. Its worker is in `reviewedWorkers`: a function it marks `read_only`, or `on_behalf` `nobody_else`, `sends_to_person`, `spends`, `sends`, `acts_physically` or `deletes_for_good`, goes on (the gate holds the last four). One it marks `administers`, or a write without a mark, is refused.
8. Anything else is refused, from the moment its worker registers it, with a reason that says it is not open to agents now and that the person decides with `agent-guard::classify`.
9. A call one of these let through that `readOnlyOnly` names is refused after all unless the function is marked read-only (an MCP server's tools): in this mode the mark never opens a function nobody classified. One that goes on as `asks`, by the person's choice or the setting, needs no mark. There the person's yes decides instead: to that call, or, with "Approve always" at the gate, to every later call of that function in that chat, whatever its arguments, as for every function on `asks`.

**What is trusted.** Only a mark that a reviewed worker's build checks (this repository's `check:worker` holds every function to `readOnly` or an `onBehalf` mark), the deployment's own `reads` and `asks`, and the person's choice let a call through. What a worker nobody reviewed says of itself is `says_it_reads` in `agent-guard::functions` and decides nothing: `read_only` in its metadata is a convention nothing verifies, an `iii-permissions.yaml` that allows a function says nothing about whether it writes (kanban's allows `ticket::create`), and an MCP tool's `readOnlyHint` is self-reported. A worker is trusted by its name, and with `name@version` by its version too: only `compose::add`, which agents may not call, brings a worker onto the engine. Two copies of one name on different versions hold no version, so a `name@version` entry and the person's `reads` and `asks` choices do not hold for them; a bare `name` still does.

**The person's choices** are kept in iii's state, scope `agent-guard-classes`, not in the settings, so a deployment that sets the guard's settings at every start never wipes them. Only the guard writes them, when the person calls `agent-guard::classify`. In mode `default_deny` a `never` keeps refusing the function, whichever worker or version registers it, until the person changes or clears it. A `reads` or `asks` holds for the worker and the version that registered the function when it was made (`engine::workers::list` gives the version): a worker updated in place, or another worker registering the same id, offers it unclassified again, and `agent-guard::functions` shows the earlier choice as `earlier_choice`. A worker connected twice on different versions holds no version: no `reads` or `asks` holds for it, one chosen while it was so is not recorded (`classify` answers those in `several_versions`), and one recorded so never holds later. A `never` is recorded then too.

**Which version.** The version is the string the worker reports when it connects, not the package version a deployment pinned: the guard cannot see Compose's lock. So a `reads` or `asks` choice lapses when that string changes, not on every package move, and a `name@version` entry in `reviewedWorkers` names the reported string; a deployment whose own workers only move through its definition can list them by bare name. iii's stock workers report one release behind the release they ship in (the binary of harness 1.22.0 reports 1.21.0), so a stock worker one release behind in `engine::workers::list` is the current one, not a stale binary.

**Reads that reach any session.** The session manager's reads (`session::read-attachment`, `session::messages-tail`, `session::get` and the rest) take any `session_id`, so classifying one of them `reads` lets an agent read every conversation's entries or attachments through it, unless `ownSessionReads` keeps it to the calling chat. The harness tells agents to call `session::read-attachment` for every file a person attaches, and a side chat reads its conversation with `session::messages-tail` and `session::get`, so those three are the ones agents need.

### While approval-gate is away

Before a call that needs the person's yes goes on, the guard checks that approval-gate is in place: its hook is active, on every function and every chat, and refuses on failure, and the hook, the gate's connection and the harness's are at least five seconds old. Otherwise the call is refused with "The approval gate is away. Nothing ran. Try again in a minute." The engine is asked at each such call. A gate that is only just starting doesn't count yet.

With `changesNeedGate`, every other change needs the gate too, and agents can only read meanwhile. What counts as a read is what the person classified as one, what a reviewed worker marks `read_only`, and what `reads` names of any other worker. A reviewed worker's function that `reads` names without that mark is a change: it runs without a question while the gate is there, and is refused while it is away. A tool that `reads` names on every account of an MCP service stays a read, also when `mcp-client` is reviewed, since its server's mark is checked at each call. In mode `list` nothing is known to be a read, so every call is refused while the gate is away.

## Only in chats a person started

Some functions are fine where a person is at work and not where a mail, a page or a workflow started the chat: writing to another chat, starting a helper, setting a timer. `personChats` and `personTurns` name them, one by one (`*` is no pattern here), and in mode `default_deny` they run without a question there and are refused everywhere else.

The harness says where a call comes from, in the pre-call hook's input: `harness`, the name of what runs the chat, and `by_person`, `{ "chat": true, "turn": true }`. `chat` is whether the chat goes back to a person, `turn` whether everything that started this turn or joined it does, without a break: their own message, or a timer, a helper's report or another chat's message out of such a turn. The guard takes this from the harness's own call, and only a plain `true` as yes. A harness that says nothing, and one that `personHarnesses` doesn't name (but for what `personAnyHarness` lists), are no, so with a harness that doesn't know these fields such a function stays refused.

- **It goes by who started the turn, not by what the agent reads in it.** It holds back a chat or a turn that a mail, a page or a workflow started. It doesn't stop an agent that does what a page it reads tells it in a turn a person started: that is what the chat's sandbox is for.
- **The refusal tells the agent what to do:** say so to the person at once and not look for another way. Where only the turn came from outside, the person's next message makes it possible again.
- **`deny` still wins**, so a deployment that opens a function this way takes it off its `deny`, and off what approval-gate refuses or asks about. In mode `list` the three settings do nothing.
- **They count as changes**, reads among them: with `changesNeedGate` they are refused while approval-gate is away.
- **A held call is looked at again when it runs,** where the harness asks a second time (`resume_after`): a yes may come hours later, and what holds then decides. A limit in `rateLimits` counts the call once.
- `agent-guard::functions` marks them `only_in_persons_chats`.

## Less in the chats of other harnesses

An agent that runs in another harness has tools and files of its own beside iii's functions, so a deployment may want to give its chats less than it gives every other agent. `limitedToTurns` names what its chats may call only in a turn that goes back to a person, and `limitedNever` what they may not call at all. A function both name is never open there. Both hold in every harness but those `unlimitedHarnesses` names, such as `iii` for iii's own chats, so an agent installed later, or found while the engine runs, is held to them from its first call.

- **They only refuse.** They come right after `deny`, in both modes and before anybody's choice, and open nothing: what they let through is decided as for every agent.
- **Whose turn it is comes from the harness,** as [above](#only-in-chats-a-person-started): `by_person.turn`, and only a plain `true` as yes. Who opened the chat is not asked.
- **Chats of the harnesses named there, and agents outside a chat, are not limited.**
- **What is not known counts as limited:** a call of which the engine doesn't say who makes it, and one of the harness that doesn't say what runs the chat. So with a harness from before these fields, what the two lists name is refused in every chat, iii's own among them.
- **It goes by the function that is called.** Name the functions that call others, such as pipes, workflows and scripts, in the lists as well.

## A chat's own files and messages

`ownSessionReads` names session reads an agent may use only on the chat it is calling from: `session::read-attachment`, `session::get-attachment`, `session::list-attachments`, `session::messages`, `session::messages-range` and `session::get-message`, the reads whose binding to a session is known here (the setting takes no other id). For a read it names, a call goes on only when its `session_id` argument is the calling session's id, as the harness gives it; any other session, none, or a value that is not a string is refused with "reads another chat's files or messages … Open it in that chat or paste it here.".

- **`session::read-attachment` is checked by its file.** The session manager takes its `session_id` only as a hint and finds a file by its `attachment_id` in any session, so the guard also asks `session::list-attachments` of the calling session whether the file is one of its own. A file of another session is refused; when the session manager does not answer within 2 seconds, the call is refused with "could not check with Session Manager that the file is this chat's".
- **Own is the calling session only.** A sub-agent or a side chat reading its parent's files or messages is refused: the pre-call hook names the calling session and not its parent. `session::messages-tail` and `session::get`, which a side chat uses on its parent, are not among the reads the setting takes.
- **It only refuses.** A read it names still needs what opens it (`reads`, the person's choice, or mode `list`); one the list or the person refuses stays refused for the calling chat too.

The hook reads two fields of a call's arguments for this, `session_id` and `attachment_id`, and nothing else of them.

## Limits on agents' calls

`rateLimits` bounds how often agents may call a function, in either mode: entries of `{ functions, perMinute?, perDay? }`, `functions` a function id or a glob like `deny`'s; the first entry that matches a call is its limit, and all functions one entry matches share its count.

- A call counts when the guard lets it through, after every other rule has: one the guard refuses does not count, and one that then fails does. A call one limit refuses gives back what another counted.
- The counts are per engine, kept in iii's state beside the person's choices (`rate/minute/<glob>` and `rate/day/<glob>`), so a restart of the guard keeps the day's count. A minute and a day are UTC: the day starts at 00:00 UTC.
- Past a limit the call is refused with a fixed phrase naming the function, the limit, the entry and when it resets ("…reached its limit of 500 calls a day for agents (agent-guard rateLimits: judge::evaluate); it resets at 00:00 UTC.").
- When the count cannot be read or written (the state worker away), the limited call is refused; a function no limit names goes on as before.

`agent-guard::daily-usage` lets Connect read the current day’s counters for registered functions. Each matching rule appears once with the workers that share it. A worker that can reach a rule only on calls without a namespace appears with it unless the count is known to be zero. The shared counter cannot say which worker used it. The settings link uses the configuration entry this worker runs with. An unreadable count is unknown. The read never takes a call or creates a counter.

The default limits `judge::evaluate` to 20 calls a minute and 500 a day. One evaluation is one model request over the state it is given, paid from the operator's model accounts: a typical judgment is about a hundred tokens in and ten out, and the hub allows up to 8 MiB and five minutes. Someone who has agents use TypeSafe for every bounded judgment makes dozens an hour on a busy day, a few hundred at most; 20 a minute and 500 a day leave that alone and stop a runaway loop within a minute. It is a setting: change it on the settings page.

## What it denies by default

The list is `src/default-deny.json`, each glob with why, so a deployment can compare its own list against it without reading code.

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
| `router::chat`, `router::complete`, `router::abort`, `router::route` | Ask a model past the harness, outside the conversation's budget and under any session's id, stop another conversation's request, or preview the router's own choice of provider |
| `router::on_*` | The router's own notices, which `*::on-*` misses for their underscore: make it read its settings again, or drop a key it holds |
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
| `connect::site-icons::*` | Icons for the Connections page, refreshed by Connect |
| `auth::get_token`, `connect::request`, `connect::services::register`, `connect::services::remove`, `connect::pages::*`, `connect::web-sessions::*`, `connect::accounts::remove`, `connect::accounts::rename`, `connect::accounts::set-default`, `connect::tokens::*` | Act as any connected account, read its token, change where its tokens go, or make a person's choice about their accounts (a rename changes only the name one is shown by, and is still the person's); agents use a service's own functions |
| `connect::request-exact` | A read as any connected account by its id: for a service worker that has checked its own caller |
| `connect::request-secret` | Answers that hold key material, such as an Audible download's voucher, at the paths a service's description names in `api.secret_answers`: for the service's own worker and its SDK, unobservable, never an agent |
| `connect::git-relay::*`, `gitlab::relay::*` | A port through which Git fetches a repository as a connected account: for the service's own worker, and the `ide` worker, once the person asked for that repository |
| `connect::call-tool` | A call of a service's own tools as any connected account, a send included: for the service's own worker, which asks the person first |
| `connect::accounts::device` | The device an Amazon sign-in registered as: with an Audible download's voucher it opens that book, so it is credential material, for the service's own worker alone (connect refuses every other caller) |
| `agent-activity::list` | Activity across sessions includes other sessions' pending approvals. |
| `approval::*` | A person's decisions in approval-gate: allowing a held call (which issues the receipt a spending function runs on, see `person-approval`), "approve always" grants, modes and allow-lists, and taking a receipt. approval-gate's own hook refuses these to agents as well; this keeps it so when that hook is not running |
| `reader::web::fetch` | The reader's door behind `web::fetch`: only `web`, after its own address guard, may hand it links. The door passes any other caller back unread; the deny keeps agents off it in the first place, and they read links with `web::fetch` |
| A messages backend's functions: `messages-*::` `accounts::list`, `chats::*`, `people::*`, `list`, `search`, `get`, `send`, `edit`, `delete`, `react`, `pin`, `typing`, `polls::*`, `profile::*`, `calls::*`, `stories::*`, `attachments::*`, `events::*`; and `messages::backends::deliver` | Every rule a write passes (what it shows, the person's allow, the pace) is the `messages` hub's; an agent goes through `messages::*`. A backend's functions of another kind stay open to approval |
| `connect::accounts::import*`, `connect::clients::set` | Bring in a sign-in exported from another product, or set an OAuth app's client secret: whoever runs the engine does that |
| `connect::accounts::link`, `connect::accounts::sign-in`, `connect::accounts::label`, `connect::accounts::check-all`, `connect::accounts::check`, `connect::inputs::*` | Link a key, which connect sends to the service at a site the caller may name; start a sign-in whose link may name such a site; label accounts; run the check of every account, or of one with its token; give or forget a person's input. A person does these on the Accounts page, and connect's own schedule runs the checks |
| `connect::mcp-accounts::*` | The accounts of MCP servers that mcp-client keeps for connect: adding one approves it there, and signing one in or out, naming and removing it are the person's, on the Connections page |
| `connect::mcp-servers::add`, `connect::mcp-servers::remove`, `connect::mcp-servers::dismiss` | Adding an MCP server, removing one and turning a suggestion down are the person's, on the Connections page. `connect::mcp-servers::propose`, which only suggests one, stays open |
| `connect::accounts::report` | A service's own worker reports whether its account works, which sets the account's state; connect refuses every other caller, and agents are kept off it before that |
| `web-sessions::*` | Act on a website as any signed-in account, or sign accounts in and forget them; agents use a service worker's own functions, never the session behind them |

`harness::spawn` stays open: a child session's list is narrowed from its parent's.

The test reads its list of tailscale functions from `tests/tailscale-functions.json`, a snapshot of the stock worker's and the fork's schema goldens (`tailscale/tests/golden/schemas`). When either gains a function, add its id there, then deny it or list it as a read; the test fails until one is done.

## MCP tools, by their mark

iii's `mcp-client` offers each tool of a remote MCP server as `mcp::<server>::<tool>`, and a server adds tools, or takes a tool's read-only mark back, without anyone on the engine naming them. A list of ids can't keep up. So for a function matching `readOnlyOnly`, the guard asks the engine at the call (`engine::functions::info`) what mcp-client says of it:

- **Continue:** a tool whose server is in `trustedMcpServers` and marks it `readOnlyHint: true`, or one of mcp-client's own reads of the server: its resources, its instructions, and its views (`mcp::<server>::ui::read`, which mcp-client marks `views: true`), which the `mcp-apps` door reads to draw a server's view. The views mark counts only on that id, internal, as mcp-client registers it; another function claiming it is not believed, and a server's tool is judged as a tool whatever else it carries.
- **Deny:** anything else, except in mode `default_deny` a tool that `asks` or the person's choice holds for approval. That covers a tool of a server `trustedMcpServers` does not name (whatever it marks), a tool with no mark, a mark of `false`, a tool whose metadata names another server than its id, a function with no MCP metadata (such as an app's view reader, `<worker>::ui-read`), and a function the engine can't describe (not registered, or no answer within 2 seconds). The reason says which.

The mark is the server's own word, as mcp-client relays it, and it is read again at each call, so it can change after anyone looked. A trusted server that marks a write read-only is believed, which is why no server is trusted until a person names it in `trustedMcpServers`. In mode `default_deny` the mark never opens a function by itself. Holding such writes for a person instead of refusing them is the approval gate's job where one runs.

### Holding one server

Only Connect can hold or release a server. Give its exact name, such as `notes-work`, with up to 24 lowercase letters, digits or dashes, starting with a letter or digit. In `default_deny`, a hold means `asks` for every tool mcp-client registers for that server in any namespace. The guard still checks `deny`, the person's choices and the definition's `asks` and `reads` first. A previous approval for the chat cannot stand in for approval of a call under this hold. If the gate would allow it on that grant, the guard refuses it. The hold never opens instructions, resources, prompts or views. It leaves the guard's checks in `list` mode alone.

The guard adds `mcp::notes-work::*` to the gate's stored `always_ask` and the lists named in `holdServersAlsoIn`. The gate's pattern can still catch a tool classified separately as a read. The guard remembers which lists it changed in state under `server/notes-work` in `agent-guard-classes`. Release first forgets the person's `reads` and `asks` for single tools of that server, so that a server added again under the name starts without them; a `never` stays. Then it forgets the record, and last it removes just the pattern it added to each list. Without the record the server's tools are refused, as before the hold. Holding a held server again only puts back a pattern the gate has lost; releasing one that isn't held changes nothing. A hold can still be released once the settings name the server.

Before each write, `agent-guard::servers::hold` and `agent-guard::servers::release` read the gate's settings again. They check the result and try up to three writes if another change undoes theirs. iii replaces the whole entry without a compare-and-set, so a change between the last read and the write can still be lost.

Both calls can fail as `ServerNotHeld`. Check its `code`:

- `not_connect` means something other than Connect asked.
- `name_invalid` means the name is missing, a pattern or otherwise invalid.
- `named_already` means the settings cover the server or service already. A whole server in `deny`, `reads` or `asks` counts, as does a service in `trustedMcpServers`. A service pattern reserves the bare service name too. One tool or an exact trusted server name leaves room for a hold.
- `gate_unavailable` means the guard could not read or save the settings or the hold. If only the gate's pattern remains, the gate can still ask.

`agent-guard::functions` and `agent-guard::status` list active holds in `held_servers`. When the settings later cover a server, they take precedence and its name drops out of both answers.

### One tool on every account

Connect names an account's server `<service>-<label>`, so the accounts of one service share their tools' names. In mode `default_deny`, `reads` and `asks` take one glob for them: `mcp::<service>-*::<tool>`, such as `mcp::notion-*::notion-search`, with the tool written out. `namespace/` before it keeps it to one namespace. The `*` stands for one account's part of the server's name: never empty, and never past the `::`. An account added later is covered; a tool the server adds later is not. Any other entry with a `*` in these two settings names nothing, except a whole service in `asks`, below.

- **It names only tools that iii's `mcp-client` registered.** The same id from another worker stays closed.
- **A read needs its name and its mark.** An entry in `reads` opens the tool only while the engine says, at that call, that mcp-client registered it, that it is a tool of the server in its id, that `trustedMcpServers` names the server, and that the server marks it `readOnlyHint: true`. Anything else, or no answer within 2 seconds, refuses the call, also when `readOnlyOnly` does not name the tool.
- **The service is read off the server's name.** A server called `notion-archive-work` also fits `notion-*`, whichever service it belongs to. Before adding an entry, check that no other service's id begins with this one's and a dash.

`asks`, and only `asks`, also takes a whole service: `mcp::<service>-*::*` holds every tool of its accounts for approval, tools added later included, except those `reads` or `asks` names, so a named read that its server stops marking is refused, not asked about. It works only while the gate's own `always_ask` covers those tools, and the same pattern there also holds the service's named reads, since the gate's list knows no exceptions: use the whole-service form for a service with no named read, and name the tools one by one otherwise. It does not cover what mcp-client itself offers for a server (`instructions`, `resources::…`, `prompts::…`, `ui::read`).

In `agent-guard::functions` a function that a call would still need a mark for has `needs_read_only_mark: true`. It follows the mode: in mode `list` that is what `readOnlyOnly` names, whatever `reads` and `asks` say.

Denying is the floor this worker can give. Where iii's `approval-gate` holds calls for a person, the writes above belong there instead: held for the person's approval rather than refused.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `agent-guard::pre-call` | The harness's hook input; the guard asks for `call.function_id`, `call.namespace` and `call.implicit_namespace` only | `{ "decision": "continue" \| "deny", "reason"?: string }` |
| `agent-guard::status` | `{}` | `{ "hooked": boolean, "observers": number, "held_servers": string[], "deny": string[], "readOnlyOnly": string[], "trustedMcpServers": string[], "ownSessionReads": string[], "changesNeedGate": boolean, "gate": "standing" \| "settling" \| "away", "mode": "list" \| "default_deny", "registry_loaded": boolean, "unclassified": number }` |
| `agent-guard::functions` | `{ "only"?: "unclassified" \| "classified" \| "all" }` | The engine's functions as agents meet them: each with its worker, its own description, where it stands (`denied_by_list`, `reads`, `asks`, `never`, `reviewed_mark`, `reviewed_unmarked`, `unclassified`), who decided, whether its worker says it reads, for `asks` whether the gate holds it now, and `needs_read_only_mark: true` where a read-only mark still decides at each call |
| `agent-guard::servers::hold` | `{ "server": string }` | `{ "server": string, "held": true, "added_to_gate": boolean }` |
| `agent-guard::servers::release` | `{ "server": string }` | `{ "server": string, "held": false }` |
| `agent-guard::classify` | `{ "functions": [{ "function_id", "namespace" }], "class": "reads" \| "asks" \| "never" \| "clear" }` | `{ "classified": number, "not_registered": string[], "several_versions": string[], "held_by_gate": string[] }`. The person's choice; fails as `GateUnavailable` for `asks` with no gate to hold it, or where the guard cannot read `never` and `always_ask` in the gate's stored settings, or finds none stored: then nothing is written. iii replaces a whole entry at once, so a change somebody else makes to the gate's settings in the same moment can be lost; denied to agents |
| `agent-guard::registry::refresh` | `{}` | `{ "functions": number }`. Reads the engine's functions again, ignoring its input; the target of the guard's observer of `engine::on-functions-changed`. A change after a quiet moment is read at once, those that follow within a second share the next read, and reads never overlap; until it is done, mode `default_deny` refuses a function that is not in the last list |

`hooked` is the engine's answer, read at each call from `engine::observers::list`: exactly one active observer of the hook that targets `agent-guard::pre-call`. A second guard, or a disposed observer, shows as not hooked.

The hook is registered with `functions: ["*"]`, no `sessions` glob (every session), `on_error: fail_closed`, an 8-second timeout and priority -1000, so it runs before other pre-call hooks. The harness hands the guard only the fields it asks for: the call's function id and namespaces, and of its arguments `session_id` and `attachment_id` (for `ownSessionReads`); nothing else of a call's arguments reaches this worker.

## What it does not do

- **It guards agents only.** A worker, the console's own pages and anything else connected to the engine call functions directly, not through the harness.
- **If it is not running, there is no hook.** The harness asks the hooks that are registered; with the guard stopped, calls go through, and a call held by another hook while the guard was away is not checked when it is released. A slow or failing guard denies (`fail_closed`). Run it under a supervisor that restarts it, and check `agent-guard::status`.
- **In mode `list` it is a list.** A worker added later offers functions the list does not name, and agents may call them. Mode `default_deny` refuses those until the person classifies them.
- **It sees no other arguments.** Apart from the session reads `ownSessionReads` keeps to their chat, a function that reaches another session, account or file by an argument is allowed or refused as a whole.

## Permissions

Agents may read `agent-guard::status` and `agent-guard::functions`. `agent-guard::pre-call` is the harness's to call, `agent-guard::classify` the person's, `agent-guard::registry::refresh` the guard's own observer's, and the settings reload function `iii-effect` adds is the configuration worker's. The default list denies `agent-guard::classify`, `agent-guard::registry::refresh` and `agent-guard::servers::*` to agents.

## Observability

Each decision is one wide event: `guard.function`, `guard.decision`, `guard.basis` (what decided: `list`, `starting`, `not_registered`, `person`, `definition`, `called_by`, `reviewed_mark`, `reviewed_unmarked`, `persons_chat`, `not_persons_chat`, `not_persons_turn`, `unclassified`), `guard.mode`, `guard.matched` (the glob), `guard.gate` (`standing`, `settling` or `away`) for a call that needs approval-gate, `guard.gate_holds` when an `asks` was refused because the gate would not hold it, `guard.from` (the harness, and whether a person started the chat and the turn) for a function only a person's chats may use, `guard.again` for a held call that is looked at again as it runs, `guard.own_session` (`own` or `refused`) for a read `ownSessionReads` names, and `guard.session`. Never a call's arguments.
