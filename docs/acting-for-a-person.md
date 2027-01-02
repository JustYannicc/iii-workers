# A function that acts for a person

How a function that changes something is marked, and what a marked one must do. [`person-approval`](../packages/person-approval)'s README is the package's reference; [check-worker.md](check-worker.md) lists what the check holds of this.

## Asking the person

**A function that acts in a person's name keeps to [`person-approval`](../packages/person-approval).** Mark its contract with `onBehalf`: `"spends"` (their money), `"sends"` (anything to someone else as them), `"acts_physically"` (anything it does in the physical world: unlocking a door, opening a garage, turning on a heater, which is neither money nor a message but needs the person as much) or `"deletes_for_good"` (it reaches nobody else, but the person cannot get back what it takes) runs only on the person's approval of exactly that call, once: put `NeedsPersonApproval` among its failures, ask with `yield* requirePersonApproval(spec)` (or a quote store's `spend`, for a price that can move) before its handler does anything that reaches anyone, keep the amount among its arguments, give it a describe line (`approvalDescribe`) saying what, which account and how much, and put it in the deployment's approval-gate `always_ask`. Stock approval-gate keeps no receipt of a person's decision, so such a function refuses (`gate_without_receipts`, or `no_gate`) on every engine where a receipt-issuing gate is not running.

## Which mark

Every function not marked as above that is not an event (`private`) is `readOnly: true`, says `byNameOnly` in its place ([below](#a-read-that-runs-by-name-only)) or carries `onBehalf`; `internal` and `visibility: ["app"]` hide a function, they let any caller in, so they exempt nothing: `"nobody_else"` when it changes only the person's own things or the worker's own state, and nothing the person cannot get back, or something shared in a way that can be taken back, costs nothing, reaches nobody and shows nobody anything new; `"sends"` when it cannot tell whom it reaches, and `"deletes_for_good"` when it cannot tell whether what it takes comes back.

Which mark: `"nobody_else"` is the person's own data and settings (their tasks, playlists, notes), a change to something they share that others may notice and that can be taken back (renaming a shared list, adding or rewording an entry of a shared to-do list that is assigned to nobody by it, ticking a box, a checklist, a label, a due date, moving a card within its board, archiving), following a channel, a calendar, a show or an artist, and the worker's own state;

`"sends"` is anything that reaches a person or lets others see what they could not see before (a message, a comment, a like or reaction, an invite, an assignment or a mention, a calendar event with guests, a share, a file on a board others see, a page in a shared space, following a person, copying or moving a card or a list to another board, making a board public, reopening a board others see or moving a board to another workspace, although archiving it is not a send) or takes something away from others (deleting for good what they share, removing a person or their access), and a function that cannot tell whom it reaches is `"sends"`.

New content inside something that is already shared (a row, a paragraph, an entry assigned to nobody) is not a send; giving more people access, or putting a page or a file where others see it for the first time, is.

Something can be taken back when the service itself gives it back whole, from an archive or a bin; what only somebody's own copy could restore (a deleted branch) is gone for good.

A notice the service sends on its own to those who follow a thing does not make a change a send, except in a tool a team or its customers work in (an issue tracker, a wiki, a code host, a service desk, an HR system), where a change that gives anybody a notice is `"sends"`; a board or to-do app such as Trello or Todoist is not one of these.

A mark stricter than this is not wrong, and is loosened only in a change of its own.

`"deletes_for_good"` is a write that reaches nobody else and takes from the person what they cannot get back: deleting without a bin, losing something nothing restores (when a card is due, when a song was saved), swapping a whole collection for another, which always asks, also where the service keeps the old one for a while; any other write is not one when a bin, an archive or a version history gives back whole what it takes, nor is taking one thing off a list it can be put back on, nor anything that takes from others, which stays `"sends"`; a function that cannot tell whether what it takes comes back is `"deletes_for_good"`. Its describe line names what goes, not only ids, and a name among its arguments is checked against the service first.

Where no agent can call it, it asks nobody and says `calledBy: "<who calls it, and why not an agent>"` (only beside this mark, never beside an approval; the metadata carries it as `called_by`): `check:worker` takes it with `callers: "app"`, or when its id is in agent-guard's `DEFAULT_DENY` and denied by a `!<id>` rule before anything allows it in its worker's `iii-permissions.yaml`. **A send may say it too, for a person's own click on the worker's page:** then `callers: "app"` and both denies are required together, since it reaches others, and `serve` refuses everybody but the worker and a page. The engine says only that a page of the console called, not whose or who sat at it, so such a function is off until the person turns it on, checks the caller once more itself and keeps a line of each call (`gitlab::items::change` shows it). For a deletion, what then keeps agents out is agent-guard on the engine, its deny list and its refusal of every function with `called_by`, not the function: a deployment without them opens it.

A write whose name sounds like a deletion (`delete`, `remove`, `clear`, `forget`, `replace`, the words in `scripts/keeps.ts`) and that is `"nobody_else"` says why nothing is lost for good, `keeps: "<one sentence>"` ("the service gives it back for 30 days"), which swapping a whole collection never does; the name is only a hint, and one that deletes for good under another name is marked all the same.

`"spends"` is anything that charges the person. Model tokens a worker spends through iii's router are the operator's cost, not a purchase in the person's name, so `greeter::compose` is `"nobody_else"`.

An admin action on another person's account (making them an admin, wiping their device, turning off their two-step verification) is never `"nobody_else"`: it changes someone else's things. It waits in the backlog until it gets a value of its own or a person's approval, and never takes `"nobody_else"` to shrink the list. A report about someone else to a platform (a phishing report, a reported video or file) is a send.

## A read that runs by name only

A read an agent may not make everywhere, such as one that shows a person's pictures, says `byNameOnly: "<why not>"` in place of `readOnly: true`. Agent-guard opens every function a reviewed worker marks `readOnly`, so such a read would be open from the moment it is installed. With `byNameOnly` the engine is told of no mark, and the guard refuses it in mode `default_deny` until the deployment names it in `reads`, `asks`, `personChats` or `personTurns`; its metadata says why as `by_name_only`. It keeps agents out, no worker: whoever reaches the engine can call it. A backend's function behind it says the same, since `internal` only hides.

## Signed answers

The gate signs its answer, and where a deployment gives the worker the key's public half (the file `APPROVAL_RECEIPT_KEY_FILE` names, else `approval-receipt.pub` in its working directory) an approval without a valid signature refuses as `receipt_unsigned`.

## A write whose route is not built

A write that cannot act yet (its route is not built) declares what it would be, any of the seven marks, plus `refuses: "…"` saying why, and is served by person-approval's `refusing(<contract>, (input) => <the refusal>)` and nothing else, which `implement` holds at run time (it throws for any other handler, `serve` fails for an implementation `implement` did not build, and `markRefusing`, the mark `refusing` sets, is exported only from `iii-effect/refusing-mark`, which no worker names or imports and no package but person-approval imports, `check:worker` and `check:imports` holding it; a test serves a route written ahead on `asBuilt(<contract>)` from `person-approval/testing`, which `src/` never imports, its own testing entry included); `readOnly` never takes `refuses` (`defineFunction` throws). A spend, send, physical act or deletion for good keeps its `NeedsPersonApproval` failure and describe line.

### What a refusing handler may do

`refusing` answers the refusal (`NotOffered`, `NotPossible` or `NeedsAnotherRoute`, built purely from the input) and does nothing else, and may put the worker's own fields on the wide event through an optional note, an inline arrow or a const of the worker's that, followed through the worker's helpers, runs, yields or reaches nothing; once the route is built, `refuses` goes and what the mark requires is required again.

### Refusing without saying `refuses`

**A function that always refuses without saying `refuses` is one of three kinds, and only the first is finished.** A marked write that refuses every call is a write whose route is not built: it says `refuses` and is served by `refusing`, so `implement` holds it, never a helper of the worker's that fails.

What may refuse without `refuses`: a read (`readOnly` never takes it; a refusing read reaches nobody, so a helper serves it); a function whose refusal is a run-time answer, given for some inputs or accounts only (`linkedin::profile::open-to-work::set` turning it off, anki's bridge refusing what Anki's library cannot do), or by a layer's backend for a feature its service lacks (`<backend>::watching::list-items::add` of a service with no lists), its contract being the layer's own, shared with backends that do it; and an unmarked write still in its worker's `scripts/on-behalf/<worker>.json`, which cannot say `refuses` until it is marked, since `refuses` declares what the write would be.

That last kind refuses through a local helper today in asvz, audible, gitlab, gmail, google-admin, google-calendar, google-contacts, google-forms, google-maps, google-meet, grafana, jira, jira-service-management, zendesk and zoho-people: when its mark is decided (a spend, send, physical act or deletion for good with its `NeedsPersonApproval` failure and describe line), it takes `refuses` and `refusing` in the same change.

## Administers

`"administers"` is a write no single approval bounds (running arbitrary code with an account's rights, `aws::script::run`; replacing a whole system's setup, `smart-home::backups::restore`; changing who else may use a system, `smart-home::users::manage`), since one describe line cannot tell the person what they agree to: it is never reachable through an agent, and until a decider's own call can be told apart from one an agent released it always refuses (`defineFunction` throws without `refuses`; `requirePersonApproval` refuses it as `administers_not_for_agents` and spends no receipt). It keeps `NeedsPersonApproval` and a describe line, is served by `refusing` alone, and its id is in agent-guard's `DEFAULT_DENY` and denied by a `!<id>` rule before anything allows it in its worker's `iii-permissions.yaml`.

## Before the approval

Before the approval a handler may do only what reaches nobody: take the wide-event logger and write to it (`yield* EvlogLogger`, `log.set`, `log.info`, `log.warn`, `log.error`), log through Effect (`Effect.log…`, `Effect.annotateCurrentSpan`), bind consts from the input or from those, decode or encode its own input with a `Schema`, and check its input with a function the worker defines whose arrow body, every `return` and every branch (ternary arms, `if` returns) is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`, the only calls in it, in a condition, a const, a template or a failure's arguments alike, being of the worker's own helpers that, followed through the helpers they call, run, yield or reach nothing and call nothing the worker does not define; anything else before it acts, yielded or not: any call of another worker, any client, any other `yield*`, and any code between the handler's arrow and its `Effect.gen`.

## After the approval

Nothing may follow the approval call in its statement but `.pipe(Effect.tap…(…))`, and a tap on the refusal (`tapError`, `tapCause`, …) may only log it (`Effect.log…`, `Effect.annotateCurrentSpan`, `Effect.sync(() => log.set(…))` on the logger the handler took): anything else (a recovery such as `ignore` or `catch…`, a `flip`, a fork, a `when`, a timeout, a race) can let a refused call go on, so it fails, whether or not the proof's type would also stop it. A handler without a generator may follow it only with taps and what runs on its success (`andThen`, `flatMap`, `map`).

## What the check sees

The check enforces this by reading every handler `implement(<contract>, …)` in the worker's source, comments and strings left out, statement by statement up to the approval (a handler without a generator must start with it), and a refusing handler must hold no call of another worker, a client, `thePerson` or an approval. It reads text, not control flow: what a helper the handler calls does out of sight is not seen; its tokenizer takes strings and comments out by pattern, so a regex literal holding `"` or `//` can hide or fake code until a parser reads the source; and it sees only contracts `src/contracts.ts` exports, so the worker's own functions are defined there.

## Events, and backends behind a hub

An event (`private`) carries no mark; when it sends or spends, the public function that leads to it carries the mark and the approval. A backend's send, spend, physical act or deletion for good that only its hub calls (a Messages backend's `messages-<backend>::send` behind `messages::send`) cannot ask, because the hub already spent the person's approval: its contract carries the same mark and `approvedBy: "<hub function's full id>"` (`defineFunction` throws on any other mark, or a blank one), its handler starts with `yield* fromHub(…)` (`messages/hub-only`), which refuses every caller but the hub's worker, with only what reaches nobody before it, it calls no `requirePersonApproval` itself, and its worker's `iii-permissions.yaml` does not offer it to agents (a `!<id>` deny, or no rule allowing it). The hub must be defined in this repository, carry the same mark and ask first. The caller is the engine's name for the calling worker: workers on the engine are trusted to be who they say.

## To the person themselves

`"sends_to_person"` sends only to the person themselves and needs no approval: it takes the recipient from `thePerson(...)`, the account's own identity in Connect, from `theOwnChat(…)` (the person's own chat, `messages/own-chat`), or by calling a function marked `"sends_to_person"` through its imported contract, never from an argument. A worker that wants to tell the person something calls `notify::send`.

## The list of unmarked writes

The unmarked writes from before every write had to carry a mark are listed in one file per worker, `scripts/on-behalf/<worker>.json`, so pull requests about different workers never touch the same file; the lists only shrink: those that reach another person or spend money under `sendsOrSpends`, each with why (`check:worker` prints how many on every run), the rest under `backlog`. Mark a worker's writes and run `node scripts/on-behalf-baseline.ts`, which only removes; never add to it. `--all` admits every unmarked write into the file: only the integrator runs it, and `--since` fails a pull request whose baseline gained an entry.

One kind of write may join it: a function that carries whatever another worker asks of a service, so that only its caller knows whether it sends. Its whole id is named in `scripts/on-behalf-accepted.json`, with why its contract cannot say it, by a change that lands before the one that lists it under `sendsOrSpends`; the line goes when the id leaves the list, or its function is there without being on it. A new worker declares its writes and never enters the baseline.

Pull-request CI runs it with `--since` against the merge base: it fails on an entry that appeared, and on a write that left either list other than by being marked `"spends"`, `"sends"`, `"acts_physically"`, `"deletes_for_good"`, `"administers"` or `"sends_to_person"` (with or without `refuses`), whether it was marked `"nobody_else"` or `readOnly`, made an event, renamed or deleted, unless the same change adds a line for it to its worker's file under `exits` (`{ "id", "to", "why" }`, one per line: `to` is `nobody_else`, `readOnly`, `private`, `renamed:<new id>` or `deleted`, and must be what the code now says). Only a line the change itself adds counts, and a line added for a write that did not leave in that change fails. The exits only grow: a removed or changed line fails; they are what a reviewer reads. `node scripts/on-behalf-baseline.ts --split` moves the two single files a branch from before the folder still has (`scripts/on-behalf-baseline.json`, `scripts/on-behalf-exits.json`) into it. Every run prints each write that left and how. The change that adds the baseline has no base to compare, so `--since` passes it.

## The proof, and testing it

`requirePersonApproval` (and a quote store's `spend`, as `approval`) returns the proof, `PersonApproved<typeof contract>`: a kit that performs a spend or send takes it as an argument, so the type holds the pairing of approval and act, and checks it with `approvalOf`, which answers only for a proof that process issued; `check:worker`'s source check is what is left for a function that sends or spends directly. Test it with `person-approval/testing`'s stand-in for the gate: `allow` when the person says yes, `decide("person_denies", …)` when they say no, which refuses as `not_allowed`, the reason a real engine gives and the same as a hold's, since the gate's answer cannot tell them apart. `workers/sample-service` shows it.

## Who calls it

**A function that acts on who calls it says `callerBound: true`.** approval-gate can keep a call from a client outside iii's chats and run it itself after the person's yes, and the function then sees `approval-gate` as its caller. One that refuses callers by name, keeps its caller's name with what it stores (`health::ingest`'s provider) or answers each caller with its own would refuse such a call, or act for the wrong one, so the gate never holds it: the mark is `caller_bound: true` in the function's metadata.

`callers: "app"` and `approvedBy` say it by themselves.

While the engine does not say who called, such a call fails before its handler starts. `answersUnnamed: true` beside the mark starts the handler after the same wait instead, for a caller that takes every failure for a call that may have done something. The handler then reads `knownCaller`, never `callerName` or `callerIs`, and does nothing for `unanswered`. It goes with `callerBound: true` alone, not with `callers: "app"`, and behind `guard()` the call still fails.

A handler that reads the caller (`callerName`, `callerIs`, `callerConnection`, `CurrentInvocation`'s `caller` or `observer`, `_caller_worker_id`, `fromHub`, `fromLayer`, `fromConnect`) without being bound to it says `callerBound: { no: "<why>" }`, and is listed with that reason in `scripts/caller-bound-no.json`, where a reviewer reads it. `requirePersonApproval` is no such read: it takes the gate's own call by its receipt. The package README's [Who may call it](../packages/iii-effect/README.md#who-may-call-it) has the details.
