# rules

Rules a person can read, answering continue, deny or hold for a call that is about to run, whoever makes it. iii's `approval-gate` asks them about an agent's call (`rules::check`, as its `policy`), and the guard in our own workers asks them about every other caller (`rules::decide`). Each rule is a sentence, examples that run as its tests, and settings.

## Install

```sh
iii call compose::add worker=rules
```

For agents, `approval-gate` needs its `policy` set to `rules::check`; that setting is in the fork offered upstream as [iii-hq/workers#2116](https://github.com/iii-hq/workers/pull/2116). Other workers ask through the guard once they provide it ([`iii-effect`, Guard](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect#guard)).

## Quickstart

```sh
iii call rules::check --json '{"function_id":"mail::send","session_id":"s1","args":{"to":"a@example.com"}}'
# { "decision": "needs_approval", "reason": "no rule answers this call, and a call from an AI agent that no rule answers is stopped for a person (whenNoRuleApplies.agent)" }

iii call rules::list
# { "mode": "on", "rules": [{ "id": "never-run", "sentence": "Nobody may run the functions on this list, whoever asks.", … }, …], … }
```

With `mail::purge` in `never-run`'s `functions`, `rules::check` for it answers `deny`, naming the rule.

## Configuration

Entry `rules` in iii's configuration worker (under Compose, `default-rules`). Change it with `configuration::set`; the next decision uses it, without a restart. Nothing personal has a default: account names and lists are set on the engine.

| Setting | Default | What it does |
| --- | --- | --- |
| `lookupMilliseconds` | `1200` | How long everything looked up about one call may take together before a person is asked instead; 3500 at most. |
| `mode` | `on` | `on`: the rules decide. `watch`: every call the guard asks about continues and the reason says what would have happened. `off`: the same, with no rule asked. In both, `approval-gate` asks a person about every agent's call it leaves to the rules. In every mode, while the rules are not running, the guard runs only `runWhenRulesAway`, and the gate denies what it would have asked. |
| `decidedByGate` | `harness` calling from `harness::*` | Calls approval-gate decided before they were made. A rule that refuses still refuses them; what a rule or a default would hold goes ahead, because the gate decided it: it asked a person, or let the call through by its own mode, grants or patterns. Emptied, an agent's call a person approved there is refused by the guard when a rule holds it. The caller is recognised by its connection (see "Who the harness is" below). With approval-gate down the harness does not wait for it either: then such calls get only the refusals. |
| `callerKinds` | `harness`, `mcp-server`, and any worker calling from `mcp-apps::mcp` (what mcp-apps forwards for an MCP host): agent. `http`: web. `queue`, `cron`, and `iii-engine` calling from `cron::*`: schedule. `iii-workers-call-*`: program. | Which kind each caller name is, first match first. A call no line fits that `approval-gate` runs itself after a person's yes is `approved` (see "A call a person approved" below), so a list stored before this kind needs no new line. A line of yours that fits the gate's name comes first: `{ "worker": "*", "kind": "unknown" }`, or one that makes `approval-gate` an `agent`, holds the approved call. A line that says `approved` fits only a call that carries the gate's session. A name no line matches is `unknown`; a call with no caller name is `unidentified`. |
| `whenNoRuleApplies` | agent: `hold`. unknown: `hold`. unidentified: `deny` (try again). approved: not set, so `deny` where unknown or agent is `deny`, otherwise `continue`; it takes only those two. worker, automation, schedule, web, program: `continue`. | The answer when no rule answers, per kind of caller. Workers have plain names: add a `callerKinds` line for each of your workers that calls guarded functions, or their calls are unknown and held. |
| `runWhenRulesAway` | `[]` | Functions the guard still runs, with no rule asked, while this worker is stopped, starting, or not answering, whoever calls them, an agent whose call reaches the function included. `approval-gate` does not read it and denies the calls it would have asked about. The guard reads this list itself, from this entry. It overrides `never-run` while the rules are away, so list exact names. The guard finds this entry as the deployment names it (`default-rules` under Compose, else `rules`). |
| `rules` | each rule's own | `rules["<id>"].mode` (`on`, `watch`, `off`) and `functions`, plus the rule's own settings. A rule in `watch` or `off` settles nothing: with `reads-go-ahead` so, an agent's read waits for a person by default, and with `plays-from-own-storage` so, no stored file plays. |

```json
{
  "id": "rules",
  "value": {
    "rules": {
      "never-run": { "functions": ["mail::purge"] },
      "held-account-writes": {
        "openAccounts": ["work"],
        "heldAccounts": ["main", "home"]
      }
    },
    "runWhenRulesAway": ["mail::read"]
  }
}
```

`main` and `home` are one account here: calls know it as `main`, and Connections shows it as `home` since it was renamed. List both, because a call may give either.

## Who asks

- **iii's `approval-gate`, for an agent's call.** The gate is the agent harness's pre-call hook: it holds an agent's call in its turn until a person answers, keeps the list of what waits (`approval::list-pending`), and has inline patterns of its own. A call none of its patterns match it asks `rules::check` (its `policy` setting), and holds it when the answer is `needs_approval`. The `policy` setting is in the fork of `approval-gate` offered upstream as [iii-hq/workers#2116](https://github.com/iii-hq/workers/pull/2116) ([`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/tree/main/docs/upstream.md)).
- **The guard, for every other caller.** A function served with [`iii-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect#guard)'s `guard()` asks `rules::decide` before its handler runs: for another worker, a queued delivery, a `cron` tick, a web request, a program, and an agent reaching in through MCP. It is off unless a worker provides `guard()`. A call from the agent harness was decided by the gate: the rules still refuse what a rule refuses, and let through what a rule would only hold, because the gate already asked the person (`decidedByGate`).

**For agents, one place decides: `approval-gate`.** These rules do not sit beside it; they are its last step, asked only about a call that none of the gate's own lines settled, and never in mode `full` or for a function the session was granted. So `never-run` is not how to keep a function from agents: whatever no agent may ever call goes in the gate's `never` list, which no mode or grant lifts. `never-run` is the list for every caller the gate does not see, through the guard; an agent meets it only where the gate leaves the call open. This repository's [`agent-guard`](https://github.com/JustYannicc/iii-workers/tree/main/workers/agent-guard) is a pre-call hook of its own that refuses a fixed list to every session. It stands in for that `never` list on an engine whose `approval-gate` has none (stock 1.1.13), and goes once the gate's floor runs there: one of the two, not both, so a function is kept from agents in one place.

**Who the harness is.** `decidedByGate` matches the caller's worker name. `guard()` hands the rules that name only for a caller recognised by its connection, as the worker of that name in the function's own namespace ([`iii-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect), Who may call it). The engine port is for trusted workers alone. What would carry further is an identity the engine vouches for, per connection, and the agent's mark carried along a call chain ([`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/tree/main/docs/upstream.md), "Propagate the agent's mark through a call chain", and the worker identity in the secrets items).

**A call a person approved.** `approval-gate` can keep a call from a client outside iii's chats and, after the person's yes, run it itself. The guarded function then sees `approval-gate` as its caller. Such a call is of kind `approved`: a rule that refuses still refuses it, what a rule would hold goes ahead, because the person was asked about exactly this call, and where no rule answers it runs, unless `whenNoRuleApplies` refuses unknown callers or agents and does not say `approved: "continue"`. Unless a line of `callerKinds` says so, it is neither `agent`, which would be held a second time with nobody left to ask, nor `unknown`.

What the kind rests on is two things the call says, and no proof: the engine names the caller `approval-gate`, and the call's metadata carries the gate's session (`__approval_session`) and not the harness's too. An observer's delivery never counts: whoever creates an observer writes the metadata of what it delivers, though the engine makes that call in its own name. The name alone gains nothing: without the session the caller is `unknown`, as before. The kind can lift a hold, never a refusal: not a rule's, and not a default that refuses unknown callers or agents, unless a person set `approved` to `continue`. `guard()` hands the rules a caller's name only when the engine has the caller's connection as that worker in the function's own namespace ([`iii-effect`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect), Who may call it); a caller it does not is `unidentified`. The rules do not ask the gate for its receipt: a receipt is spent once, by the function that needs it. So a function that must not run without the person's yes (it spends, sends or acts in the physical world) asks for that receipt itself ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), whatever the rules said.

## The rules

Each rule is one file in `src/rules/`: a sentence, the functions it looks at, its own settings, examples that run as its tests, and an answer for one call. A rule answers `continue`, `deny`, `hold`, or `skip` when the call is not its business.

| Rule | Its sentence | Its settings |
| --- | --- | --- |
| `never-run` | Nobody may run the functions on this list, whoever asks. | `functions`: the list. Empty by default. |
| `held-account-writes` | Sending, changing or deleting in a held account is stopped for a person, whoever asks, and so is a write that leaves the account out while any account is held. Reads of an open account go ahead. | `heldAccounts`, `openAccounts`: every name each account goes by, written exactly: the one calls use, and the one Connections shows after a rename (capitals count, `*` does not work). The rule compares only the name in the call, so an account called by a name not listed is not held. Empty by default; a name that matches no account protects nothing. `functions`: which functions it checks, `mail::*` by default; a held account is not protected from any other function. |
| `reads-go-ahead` | Anything that only reads goes ahead, whoever asks, unless another rule refuses or holds it. Only reads means the function marks itself read-only. | `functions`: which functions it lets through when they only read, every one (`*`) by default. |
| `made-up-addresses` | An AI agent that opens a web address with text of its own packed into it is stopped for a person, since the site gets that text; an address from the person or from something the agent read is left alone. | `addressCharacters` (100), `siteCharacters` (600), `chatCharacters` (2000), `afterYes` (2000), `outsideConversations` (`hold` or `continue`), `fields`, `sources`, `notSources`, `publicSources`, `reads`, `functions`. See [Web addresses](#web-addresses). |
| `outside-documents` | An AI agent that writes into a Google document strangers can read, or into somebody else's that this account never edited, is stopped for a person; one strangers can read stops it every time. | `functions`: Google Docs, Sheets and Slides by default. `fields`: where they take a document's id. See [Documents](#documents). |
| `plays-from-own-storage` | Allow these buckets and players through this rule. Home also requires an exception for every player in `sensitive.withoutAsking`. | `buckets`: storage bucket names, `players`: home's player ids (`ha:media_player.kitchen`), exact, both empty by default. `functions`: `smart-home::media::play-from-storage`, the only function it answers for. |

With `reads-go-ahead` on, every read goes ahead, a held account's included: holding an account stops its writes, not its reads. `openAccounts` matters only for functions `reads-go-ahead` does not cover, or with it off.

Whether a call only reads is the function's own word: its contract's `readOnly`. The guard reads it from the contract; `rules::check` reads it from the engine, where `iii-effect` registers it as `read_only` metadata. A function that does not say it only reads counts as a write. The account is the call's `account` argument, where the function has one; a write that leaves it out goes to the service's default account, so while any account is held `held-account-writes` holds it too.

### Web addresses

Opening an address tells its site everything written in it, so an agent tricked by a page it read can pass on what it knows in one. `made-up-addresses` compares each address with the conversation the call comes from and measures the part that is the agent's own:

- **Not its own:** an address the person wrote or a function read, the parts of its path, and what a site was told before.
- **Its own:** everything else, the host, a name before it, the query, what follows `#` and unusual `headers` included.

What a function answers proves an address only when the function reads what others wrote (`sources`: the web, mail, messages, documents, tickets), and only while it cannot be the agent's words coming back:

- A function that hands back what it was asked: on a site the call itself named, however spelled, only plain words the agent did not give it are the function's, and what it holds of other scripts beyond what the agent gave in them.
- Any other function proves nothing, since it may put text together, keep it for a later call or spell it otherwise: a shell, a model, a log, the browser's tools for HTML. Neither do the few that only reshape text (`notSources`), a deep Exa search, a call that writes, an error, a sub-agent's task or report, another agent's message and the first message of an automation's run.
- Once an agent wrote something down anywhere, in the chat or one it started, only what is read from the public web proves an address (`publicSources`, and no page whose name or number shows that it is of this machine or its network). In a chat an agent started this holds from the beginning. A long link from a mail read after that asks. A call counts as writing unless its function marks itself read-only or stands in `reads`.

Which functions open an address, and the names of the arguments that hold one, are the lists in `src/openers.ts`, which other workers import as `rules/addresses`. A deployment changes its own copy in the settings `functions` and `fields`; a function on neither list is not looked at. What stands inside an argument named `schema` only describes the answer a caller wants, so no address is looked for there.

The call waits for a person when

- more than `addressCharacters` of one address are its own, more than `siteCharacters` over one site, or more than `chatCharacters` over all sites. The chats an agent starts count together with the chat they came from. A refused address does not count, one that failed does;
- its own part holds a code or a number of six digits or more (a day and a time aside), also one the person had typed, since that may be a secret, a long run of letters and digits, or text in base64 or hex, whatever its length;
- the request sends more than an address: a body, cookies or parameters of its own, or another method than GET or HEAD;
- a credential stands in it, which the gate takes out before anyone sees it;
- it is no web address, such as a `mailto:` or an app's own link opened on a simulator, the conversation cannot be read, or the call comes from outside iii's conversations, unless `outsideConversations` is `continue`.

Once a person lets an address through that this rule stopped, that host may get `afterYes` characters more in that chat before the next question.

**What it does not stop:** what an agent types, also an address it types into a browser it has open, on a simulator too; plain words below the limits, up to 2000 characters in one chat as shipped; short codes, such as four digits or `hunter2`, and longer ones with letters, words or dates between their digits; an address picked from many on a page or among those already opened, or one of the usual header values picked at each request, to spell something out; text that one of the `sources` gives back in another form, such as decoded or without its accents, or keeps from an earlier call that did not count as writing; an address inside a Sheets formula, such as `=IMAGE("…")` in `google-sheets::spreadsheets::batch-update` (the other writing functions of `google-sheets` refuse such formulas themselves); and text an agent wrote down in an earlier chat, before it set up an automation that reads it, or in a chat it started that never opened an address. When a chat is read again because a message in it was edited, a yes to a call that waited then gives its site no more room; a restart forgets every yes, and the count goes on with each chat's own addresses, and with those of the chats its agent started once one of them opens an address again.

It reads the conversation with `session::messages`, asks the engine which of the functions it called only read, and keeps the addresses in memory, for the 256 conversations asked about last. No event carries an address or a word of the conversation. Only a question from `approval-gate` is looked up; for any other caller the answer is as for a conversation that cannot be read.

### Documents

`outside-documents` asks Google Drive who can read the document (`google-drive::files::readers`) at every write, since a document can be opened up between two edits. The write waits for a person when

- strangers can read the document, through its link or because it is published to the web: every time, also when it is the person's own;
- it is not the person's own and this account never edited it. The question says that agents may write there afterwards, since an edit by an agent counts as one by the account. A shared drive makes no difference: anybody can add an account to theirs;
- Google says too little about it, or the `google-drive` worker does not answer in time.

If Google's own tools leave a question open, refuse the lookup or cannot say who can read the document, the write waits for a person's approval.

Reads are not its business. The reason the person reads names the document; events do not.

### How often they stop a call

Per day (UTC) and for each of the two rules, `rules::counts` answers how many judged calls it looked at, how many it had something against and why, and how many of those a person let run or refused (counted on the day of the call), so that one can see whether the limits fit. The answers come from `approval::on-pending-resolved`. A restart forgets which calls were waiting, so their answers are not counted.

The numbers are a guide, not an exact count. A question asked before there is a call counts too: `approval::evaluate` for a coding agent outside iii's chats, or `agent-guard`'s before each call of a function it classifies as `asks`, when that function opens addresses. So whoever may ask `approval::evaluate` can raise the numbers, and with a thousand questions make the worker forget which calls wait. An answer goes to the newest call of that function in that chat that these rules stopped and nobody answered yet. When several wait at once, or another list held a later call, it can count for the wrong one. A no counts as the person's also when the gate itself refused the held call, such as one put in its `never` list meanwhile.

The numbers are kept in iii's `state` (scope `rules-counts`) for the last 60 days with entries; nothing else is: no address, document, chat or function. Counting never holds up a call, and a number that cannot be written is lost.

### Nothing found is no permission

Both rules only ever stop a call; "nothing found" says nothing about the rest of it, such as sharing the document. The gate asks about a function in mode `full` only when its `always_judge` list names it, and says so with `judged: true`. Then `rules::check` answers `allow` when something was looked up and nothing was found, and the gate goes on as if the function were not on that list. For any other question the default for an agent decides, as before.

All lookups of one call together take at most `lookupMilliseconds` (1200). Keep that below the time the gate waits for its policy (2000 as shipped), or the gate decides without an answer.

`rules::list` gives each rule's sentence with its examples, so a person can check that the rule means what it says. Each example states what happens to the call with the other settings at their defaults.

How the answers combine:

1. Every rule whose `functions` match the call is asked, unless its `mode` is `off`.
2. The strictest answer of the rules that are `on` wins: any `deny`, otherwise any `hold`, otherwise `continue` if one said so. Order plays no part, and no rule can lift another rule's deny or hold. An exception belongs inside the rule that holds, as one of its settings.
3. When every rule skipped or none looks at the function, the default for that kind of caller decides (`whenNoRuleApplies`). For the gate, the caller is always an agent.
4. A rule in `watch` mode is asked and its answer recorded (`evaluated: ["never-run:deny (watch only)"]`), but it changes nothing. A new rule whose defaults would act on something should start there.
5. A rule that fails to answer counts as a deny, so the call does not run on a guess; the reason says it failed and to try again, and does not quote its sentence.

For unattended playback, add the players to [Home’s exceptions](https://github.com/JustYannicc/iii-workers/tree/main/workers/smart-home#configuration) as well. The storage rule only covers the address. For `smart-home::media::play-from-storage`, home plays a stored file only when the guard's decision is this rule's `continue`, so the rule off, its lists empty, the rules away or a continue by any default or other rule all refuse the call. Its refusal is a `deny`, never a `hold`, so a call the agent harness makes (whose holds `decidedByGate` lifts) cannot pass it either; the reason identifies which list failed without logging player ids, bucket names or keys. For that reason a continue keeps its rule under `decidedByGate`, and in `mode: watch` a rewritten refusal names its rule in the reason only, never as the rule that decided.

A rule protects something without asking who calls: every write to a held account stops, whether an agent or a timer makes it. Who is asking matters only to the defaults, and the defaults are not a protection: a program picks its own name when it connects, and a call that passes through another worker counts as that worker.

## Where this sits beside iii's own layers

- **`iii-permissions.yaml`**, in every worker, is the author's posture for agents: which functions an agent may call, may not, or only with approval. It is fixed per worker. These rules are a person's, for one deployment, changed in settings.
- **The agent harness's function lists** decide what an agent session may call at all. They come before the gate.
- **`approval-gate`** decides an agent's call in this order: its human-only floor, its `never` and `always_ask` lists (in the fork: no mode lifts them), the session's mode and grants, its inline patterns, then these rules through `rules::check`. A hold waits in the agent's turn and shows wherever its pending list is shown.
- **The guard** covers what the gate cannot see. It holds nothing: with no turn to wait in, a held call is refused and says a person is needed.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `rules::check` | `{ function_id, namespace?, session_id, args, judged? }`, as approval-gate sends it, arguments redacted | `{ decision: allow \| deny \| needs_approval, reason?, rule_id? }` |
| `rules::counts` (internal) | `{}` | `{ days: [{ day, counts: { addresses, documents } }] }`, each `{ looked, stopped, allowed, denied }`: see [How often they stop a call](#how-often-they-stop-a-call) |
| `rules::decide` | `{ function, input, caller: { worker?, function?, observer? }, facts: { effect?, account? }, metadata? }` | `{ decision, reason, rule?, sentence?, evaluated }` |
| `rules::list` | `{}` | `{ mode, rules: [{ id, sentence, examples, function, functions, mode }], whenNoRuleApplies, runWhenRulesAway }` |
| `rules::never-run`, `rules::held-account-writes`, `rules::reads-go-ahead`, `rules::plays-from-own-storage`, `rules::made-up-addresses`, `rules::outside-documents` | the call as the rules saw it, with its caller's kind | `{ answer, reason }` |

`rules::decide` is iii-effect's `decide` contract; the guard is its caller. While the rules are in `watch` or `off`, `rules::check` answers `needs_approval`, so the gate asks the person, as it does with no policy, rather than letting the call through; a call the gate only wants judged (`judged: true`) gets `allow`, and the gate goes on without them. It looks up whether a function only reads once per function and namespace for ten seconds. Until this worker has read its stored settings once since it started, `rules::decide`, `rules::check` and `rules::list` fail with `RulesNotReady` instead of answering on their defaults, which are looser than what a person set: the guard treats that as the rules being away, and the gate denies the call. Each rule is a function of this worker, asked in-process; each has its own wide event in the same trace.

## A new rule

1. A person says it in a sentence.
2. A file in `src/rules/` declares it with `defineRule`: the sentence, the functions it looks at by default, its settings (each with a default, a title and a one-sentence description), the help and mode texts the settings form shows, examples a person can check against the sentence, and `decide`. It is added to `src/rules/index.ts`, to `RULES` in `src/evaluate.ts` and to `src/settings.ts`.
3. Its examples run as tests (`tests/rules.test.ts`). The worker is put on the engine as every worker is; a new rule is a restart of this worker, and while it restarts the guard refuses except for `runWhenRulesAway`, and the gate denies what it would have asked.

## Permissions

Agents may call `rules::list`, `rules::check`, `rules::decide` and the rules: none of them runs anything. Agents may not call `rules::on-config-change` or change this worker's settings entry; the gate's `never` list keeps agents out of `configuration::*`.

## Observability

Each decision is one wide event: `action: "rules::decide"` in the trace of the guarded call, or `action: "rules::check"` with the agent's session. They carry `rules.{function, caller or session, facts, mode, decision, rule, reason, evaluated}`, never the call's input, arguments or metadata. The guarded function's own event carries `guard.{decision, rule, reason, evaluated, ms}`.

## What proves it

- Tests: `tests/addresses.test.ts` (what counts as made up), `tests/looks.test.ts`, `tests/sources.test.ts`, `tests/limits.test.ts` and `tests/documents.test.ts` (the lookups through `rules::check`, with a stand-in conversation and stand-in answers from Drive), `tests/rules.test.ts` (every rule's examples, the combining, the defaults, watch and off, a failing rule, refusing before the settings are read, `rules::check` with the engine's read-only mark, the harness's calls left to the gate), `tests/approved.test.ts` (a call approval-gate runs after a person's yes, against a guarded function: held calls run, refused ones stay refused, by a rule or by a default that refuses strangers or agents, the name or the session alone changes nothing) and `packages/iii-effect/tests/guard.test.ts` (the guard, the redaction, the away and unreadable cases).
- On the engine: `live/guard.ts` starts this worker and a throwaway guarded worker and shows, each with its wide events:
  - `never-run` refuses a program, another worker, a queued delivery, a cron tick and a web request;
  - through the harness, an agent's call on the `never-run` list is still denied, and a send the rules would hold goes ahead, the gate having asked;
  - `rules::check` denies, holds and allows as the gate would ask it;
  - a changed setting changes the next decision without a restart;
  - with this worker stopped, a guarded function refuses while one in `runWhenRulesAway` runs.

  `live/guard.ts bench` measures the cost per call. The script puts the rules' settings back as they were when it ends.
