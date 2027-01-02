# person-approval

"A person approved exactly this": for a function that spends a person's money or sends something in their name (an order, a ticket, a credit, a paid registration, a message to someone), so it runs only after that person allowed this very call, with these very arguments, once.

It rests on iii's `approval-gate`, as the agent harness's pre-call hook:

1. The function is in the gate's `always_ask`, so an agent's call of it waits for the person in every mode, `full` included.
2. The person allows it in the console's approval card. The gate keeps a receipt for exactly the arguments it held, for that call's session.
3. The handler starts with `yield* requirePersonApproval(spec)`, which spends that receipt through `approval::receipt::consume`, checks the gate's signature on the answer ([below](#signed-receipts)), then acts.

A call from a client outside iii's chats takes a second way, once the gate has it: the gate keeps the call and, after the person's yes, runs it itself ([below](#two-ways-in)). The handler is the same.

What `requirePersonApproval` returns is the proof of it ([below](#the-proof)).

Stock `approval-gate` keeps no receipts yet: `approval::receipt::consume` is the change listed in [`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/tree/main/docs/upstream.md) ("a receipt for a person's allow, spent once"). Until it is merged upstream, every call that needs a person's approval is refused with `reason: "gate_without_receipts"` (or `"no_gate"` where no gate runs).

Mark such a function's contract `onBehalf: "spends"` or `"sends"`; `pnpm check:worker` then holds its handler to this: every handler of it asks with `requirePersonApproval` (or a quote store's `spend`) before it does anything that reaches anyone. Before the approval a handler may do only what reaches nobody: take the wide-event logger and write to it (`yield* EvlogLogger`, `log.set`, `log.info`, `log.warn`, `log.error`), log through Effect (`Effect.log…`, `Effect.annotateCurrentSpan`), bind consts from the input or from those, decode or encode its own input with a `Schema`, and check its input with a function the worker defines whose arrow body, every `return` and every branch (ternary arms, `if` returns) is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`, the only calls in it, in a condition, a const, a template or a failure's arguments alike, being of the worker's own helpers that, followed through the helpers they call, run, yield or reach nothing and call nothing the worker does not define; anything else before it acts, yielded or not: any call of another worker, any client, any other `yield*`, and any code between the handler's arrow and its `Effect.gen`. Nothing may follow the approval call in its statement but `.pipe(Effect.tap…(…))`, and a tap on the refusal (`tapError`, `tapCause`, …) may only log it (`Effect.log…`, `Effect.annotateCurrentSpan`, `Effect.sync(() => log.set(…))` on the logger the handler took): anything else (a recovery such as `ignore` or `catch…`, a `flip`, a fork, a `when`, a timeout, a race) can let a refused call go on, so it fails. That holds even where [the proof's](#the-proof) type would stop it compiling, since most handlers never use the proof. A handler without a generator may follow it only with taps and what runs on its success (`andThen`, `flatMap`, `map`). So a refused call can still say on its wide event what was refused. The check enforces it by reading the handlers' source, comments and strings left out, statement by statement up to the approval; it reads text, not control flow, so what a helper the handler calls does out of sight is not seen, and a regex literal holding `"` or `//` can hide or fake code until a parser reads the source. An event (`private`) carries no mark: when it sends or spends, the public function that leads to it carries the mark and the approval. A function that acts in the physical world (unlocking a door, opening a garage, turning on a heater) is `onBehalf: "acts_physically"`: neither money nor a message, it takes the same approval, describe line and `always_ask`. So does one that takes from the person what they cannot get back, `onBehalf: "deletes_for_good"` ([below](#deleting-for-good)). A message to the person themselves is `onBehalf: "sends_to_person"` and needs no approval ([below](#to-the-person-themselves)). A write is `onBehalf: "nobody_else"` when it changes only the person's own things, the worker's own state, or something shared in a way that can be taken back, costs nothing, reaches nobody and shows nobody anything new; when it cannot tell, it is `"sends"`. Examples both ways:

| Mark | For | Such as |
| --- | --- | --- |
| `"nobody_else"` | The person's own data and settings, when nothing is taken that they cannot get back; a change to something they share that others may notice and that can be taken back; the worker's own state | Their tasks, playlists and notes; a label in their mailbox; a feed the worker keeps; following a channel, a calendar, a show or an artist; renaming a shared list, adding or rewording an entry of a shared to-do list that is assigned to nobody by it, ticking a box, a checklist, a label, a due date, moving a card within its board, archiving |
| `"sends"` | Anything that reaches a person, lets others see what they could not see before or takes something away from them, and a function that cannot tell whom it reaches | A message, a comment, a like or reaction, an invite, an assignment or a mention, a calendar event with guests, a share, a file on a board others see, a page in a shared space, following a person, copying or moving a card or a list to another board, making a board public, reopening a board others see, moving a board, deleting for good what others share, removing a person or their access, a mail filter that can forward |
| `"spends"` | Anything that charges the person | A purchase, a paid membership or a change to it, a fee |
| `"acts_physically"` | Anything it does in the physical world | Unlocking a door, opening a garage, turning on a heater |
| `"deletes_for_good"` | What reaches nobody else but takes from the person what they cannot get back, and a function that cannot tell whether it comes back | Deleting where there is no bin, forgetting when each card is due, taking a song out of a library that keeps no old dates, swapping a whole collection for another (also where the service keeps the old one for a while) |
| `"administers"` | What no single approval bounds: one describe line cannot tell the person what they agree to. Never reachable through an agent, and always refusing for now ([below](#administers)) | Running arbitrary code with an account's rights, replacing a whole system's setup, changing who else may use a system, or how the person's own account is signed in to (its password, its two-step verification) |

Model tokens a worker spends through iii's router are the operator's cost, not a purchase in the person's name: a function that only asks a model, such as `greeter::compose`, is `"nobody_else"`. A report about someone else to a platform (a phishing report, a reported video or file) is a send.

New content inside something that is already shared (a row, a paragraph, an entry assigned to nobody) is not a send; giving more people access, or putting a page or a file where others see it for the first time, is. Something can be taken back when the service itself gives it back whole, from an archive or a bin; what only somebody's own copy could restore (a deleted branch) is gone for good. A notice the service sends on its own to those who follow a thing does not make a change a send, except in a tool a team or its customers work in (an issue tracker, a wiki, a code host, a service desk, an HR system), where a change that gives anybody a notice is `"sends"`; a board or to-do app such as Trello or Todoist is not one of these. A mark stricter than this is not wrong, and is loosened only in a change of its own.

An admin action on another person's account (making them an admin, wiping their device, turning off their two-step verification) is never `"nobody_else"`: it changes someone else's things. It waits in the backlog until it gets a value of its own or a person's approval, and never takes `"nobody_else"` to shrink the list.

The marks are required: every function that is not `readOnly: true` carries one of the seven, and the check fails one that carries none. Only an event (`private`) is exempt; `internal` and `visibility: ["app"]` hide a function, they let any caller in, so they exempt nothing (the writes from before that rule are listed in one file per worker, `scripts/on-behalf/<worker>.json`, which only shrinks).

A write leaves the baseline only by being marked `"spends"`, `"sends"`, `"acts_physically"`, `"deletes_for_good"`, `"administers"` or `"sends_to_person"`. Any other way (marked `"nobody_else"` or `readOnly`, made an event, renamed, deleted) needs a line under `exits` in its worker's `scripts/on-behalf/<worker>.json` saying where it went (`nobody_else`, `readOnly`, `private`, `renamed:<new id>` or `deleted`, as the code now says) and why, added in the same change; only a line that change adds counts. That file only grows: a removed or changed line fails, and pull-request CI (`node scripts/on-behalf-baseline.ts --since`) fails an exit without a line.

Any write whose route is not built yet answers its refusal before it asks anyone. It declares what it would be, any of the seven marks, plus `refuses`: a spend, send, physical act or deletion for good keeps its failure and describe line, and one that would be `"nobody_else"` once built says so plus `refuses`. `readOnly` never takes `refuses` (`defineFunction` throws), and `check:worker` accepts only `refusing(<contract>, …)` as the handler of a function that says `refuses`. Say why in the contract, `refuses: "Ordering is not offered yet"`, and serve it with `refusing`, which puts why on the wide event as `refused` and answers the refusal, nothing else. The refusal is `NotOffered`, `NotPossible` or `NeedsAnotherRoute` (never `NeedsPersonApproval`), and the function that builds it is pure: it makes the failure from the input and does nothing else. A third argument, optional, notes the worker's own fields on the wide event, such as the account a refused call was for: `refusing(spec, refusal, (input) => Effect.succeed({ shop: { account: input.account } }))`; it may read (a setting, say), and reaches nothing. Pass it as an inline arrow or a const the worker defines: `check:worker` follows it through the worker's own helpers and fails a note that runs, yields or reaches anything there, or calls what the worker does not define.

```ts
export const placeOrderLive = implement(
  placeOrder,
  refusing(placeOrder, () => new NotOffered({ route: "the shop's checkout" }))
);
```

`implement` holds the same at run time: `refusing` marks the handler it builds for its contract, and `implement` throws for any other handler of a contract that says `refuses`, a wrapper of `refusing`'s handler or one built for another contract included; `serve` fails for an implementation of one that `implement` did not build. The mark is kept inside `iii-effect` (`markRefusing`), off its main entry on `iii-effect/refusing-mark`, which only this package imports: `pnpm check:worker` fails a worker that names `markRefusing` or imports that entry, and `pnpm check:imports` any other package that imports it, tests included. It stops a mistake, not code that means to get past it: anything in the process could still import the entry.

`pnpm check:worker` accepts no other handler for it, and fails one whose source calls another worker (`call`), `thePerson`, an approval or a backend client (`service.send`, `fetch`, `HttpClient`, `session.run`, …). It reads the handler's own text, so it catches what the handler does directly, not what a function it calls does out of sight. It keeps its mark, its `NeedsPersonApproval` failure and its describe line, so building the route means removing `refuses` and adding the call, which the check then requires. The check fails a function that has both. `refuses` stays in the source: the engine's registration shows the mark (`on_behalf`), not the refusal, which the function answers when called.

The guard holds only what says `refuses`, so a marked write that refuses every call says it, rather than failing from a helper of its worker's. Three kinds may refuse without it: a read, which never takes `refuses`; a function whose refusal is a run-time answer, for some inputs or accounts only, or a layer backend's answer for a feature its service lacks (the contract is the layer's, shared with backends that have it); and an unmarked write still in its worker's on-behalf backlog, which takes `refuses` in the change that marks it. [docs/acting-for-a-person.md](../../docs/acting-for-a-person.md#refusing-without-saying-refuses) names the workers that still have the last kind.

## Deleting for good

A write that reaches nobody else but takes from the person what they cannot get back is `onBehalf: "deletes_for_good"`: deleting where there is no bin, losing something nothing restores (when each card is due, when a song was saved), swapping a whole collection for another. Swapping a whole collection always asks, also where the service keeps the old one for a while: one call takes everything in it. Any other write is not one when a bin, an archive or a version history gives back whole what it takes, or when it takes one thing off a list it can be put back on; one that takes from others is `"sends"`. A function that cannot tell whether what it takes comes back is `"deletes_for_good"`. It asks as a spend does, with the same failure, describe line and `always_ask`. Its line names what goes, not only ids: take the name as an argument and check it against the service before anything is deleted.

**Where no agent can call it.** Only a call through the agent harness can carry an approval, so a function the person reaches by a button on the worker's page, or that another worker calls once the person decided there, would refuse every call. It keeps the mark, asks nobody and says `calledBy: "<who calls it, and why not an agent>"` in its contract. `defineFunction` throws when that is blank, sits on any mark but `"deletes_for_good"` and `"sends"`, or stands beside `approvedBy`, and `pnpm check:worker` fails it beside an approval, and unless agents are kept from it one of two ways:

- `callers: "app"`: `serve` refuses every caller but the worker and its console page;
- its id is in agent-guard's `DEFAULT_DENY`, and its worker's `iii-permissions.yaml` denies it with a `!<id>` rule before anything allows it.

A `"sends"` write says `calledBy` only for a person's own click on the worker's page, and needs both at once: it reaches others, so `defineFunction` throws without `callers: "app"`, and `pnpm check:worker` wants the two denies as well.

In the second case the function itself refuses nobody. What keeps agents out is agent-guard on the engine it runs on: its deny list, and its refusal of every function whose metadata says `called_by`, which carries the sentence. A deployment without agent-guard, or with one from before that refusal and the id off its list, opens the function to agents, and nothing asks the person. A listing of the engine's functions tells such a one from one the gate has to ask about by the same `called_by`.

**A name that sounds like it.** A write whose name says that something goes (`delete`, `remove`, `clear`, `forget`, `replace`, the words in `scripts/keeps.ts`) and that is `"nobody_else"` says in one sentence why nothing is lost for good: `keeps: "The service gives it back for 30 days"`. `pnpm check:worker` fails one without it, and `defineFunction` throws when it is blank or on any other mark. A write that swaps a whole collection takes none: it is `"deletes_for_good"`. A name is only a hint: a function that deletes for good under another name is marked all the same.

## Administers

Some writes cannot be bounded by any approval of one call: running arbitrary code with an account's rights (`aws::script::run`), replacing a whole system's setup (`smart-home::backups::restore`), changing who else may use a system, other people's accounts (`smart-home::users::manage`), changing how the person's own account is signed in to (`gitlab::user::password`). Showing the person one describe line does not tell them what they agree to. Such a write is `onBehalf: "administers"`:

- it is never reachable through an agent, whatever the receipt: its id is in agent-guard's `DEFAULT_DENY`, and its worker's `iii-permissions.yaml` denies it with a `!<id>` rule before anything allows it;
- until a decider's own call can be told apart from one an agent released, it always refuses: `defineFunction` throws when it lacks `refuses: "…"`, and it is served by `refusing(<contract>, …)` alone, which `implement` and `serve` hold at run time as for any `refuses` (above);
- `requirePersonApproval` on it fails with `NeedsPersonApproval`, `reason: "administers_not_for_agents"`, before it asks the gate, so it spends no receipt, even with `GateStandIn` set to allow;
- like a spend, send, physical act or deletion for good, it keeps `NeedsPersonApproval` among its failures and a describe line (`approvalDescribe`), so the gate can show it once it may be asked.

`pnpm check:worker` holds all four; `defineFunction`, `implement`, `serve` and `requirePersonApproval` hold the second and third at run time.

## The proof

Once the receipt is spent, `requirePersonApproval(spec)` returns `PersonApproved<typeof spec>`: `decidedAt` (when the person decided, as the gate says it), `contract` (`{ id, onBehalf }`) and `arguments`, the arguments the receipt was taken for. With a contract, `arguments` is the payload the gate saw, decoded by the contract, so it is typed as the contract's input; with a bare `{ id }` it is that payload as JSON, without the engine's `_caller_worker_id`. The proof and its arguments are frozen. A handler that ignores it works as before.

A kit that performs a spend or a send can take the proof as an argument (`approvedWrite(proof, …)`), so only a handler that got the person's approval of that contract can reach the act: the type holds the pairing "the approval, then the act". Type that parameter `PersonApproved<typeof spec>`, for the contract the kit serves: `approvalOf` takes the structural `Approval`, which any object of that shape is, so a parameter typed `Approval` lets the compiler pass a forgery or another contract's proof, and only the run-time check is left. The type is branded with a symbol only this package holds, so an object literal is not one; a copy (`{ ...proof }`) still type-checks, so the kit checks at run time too. `approvalOf(value)` returns `Some({ contract, arguments, decidedAt })` only for a value `requirePersonApproval` issued in this process, and `None` for a forged object or a copy. A kit compares `contract.id` with the function it serves and `arguments` with what it is about to send. `pnpm check:worker`'s source check is what is left for a function that sends or spends directly, not through such a kit.

A quote store's `spend` returns the offer with the same proof as `approval`, handed back only once the quote is spent too.

## Two ways in

A call a person decided reaches the handler in one of two ways, and `requirePersonApproval` takes both by the same rules (the receipt, its signature, the arguments, `shown_whole`), except that the second needs the deployment's [receipt key](#signed-receipts):

| Way | Who calls, as the engine names it | The session, on the call's metadata |
| --- | --- | --- |
| A call from one of iii's chats, which the gate held in its turn and the harness then released | `harness` | `__harness_session`: the chat's |
| A call from a client outside iii's chats, which the gate kept and runs itself, once, after the person's yes | `approval-gate` | `__approval_session`: one of the gate's own, for that call alone |

The name and the stamp have to belong to the same way. The gate's name alone, a stamp alone, the harness with the gate's stamp, the gate with the harness's, and a call with both stamps are all refused as `not_through_harness`, before the gate is asked. And both together only say which session to ask about: what proves the person's yes is an answer signed by approval-gate, and a worker without the key cannot check one. It refuses a call that comes the second way as `receipt_unsigned`, before anything is asked. Calls the agent harness makes are handled as before. Give every worker the key. The gate drops a receipt when its one call has ended.

The second way needs an approval-gate that keeps calls from outside; one that does not never makes such a call. Its wide event says which way an approved call came (`personApproval.through`).

A function that acts on who calls it (one that stores its caller's name, say) cannot be run by the gate in a client's place: it would see the gate. Its contract says `callerBound: true` ([`iii-effect`, Who may call it](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect#who-may-call-it)), and the gate never holds a call of it. Asking for approval is no such thing: `requirePersonApproval` takes the gate's call by its receipt.

## What it refuses

`requirePersonApproval` fails with `NeedsPersonApproval`, and the handler does nothing. Its `reason` says which case it is, in words for the person and the operator (the message says it too). A worker treats every reason the same: refused, nothing done. It never branches on which one, since what a reason may mean changes as the gate does:

| `reason` | Call | Why |
| --- | --- | --- |
| `not_allowed` | Held and still waiting, or let through by an "always allow" grant, an allow rule, the policy or mode `full` | Only a person's allow leaves a receipt |
| `allow_used` | Made again with the same arguments | The receipt was spent by the first run |
| `arguments_changed` | Made with arguments other than the ones the person allowed | The receipt is for the arguments the gate held, compared by digest |
| `not_through_harness` | Neither of the [two ways in](#two-ways-in): not made by the agent harness or approval-gate (another worker, a schedule, a program), or made by one of them without its own session stamp, with the other's, or with both | Only a call that came one of those ways was held for the person. The caller's name is the one the engine gives its connection, which a worker chooses, so this is defence in depth, not a boundary. The reason keeps its name from when the harness was the only way |
| `caller_unnamed` | Carries a session stamp (the harness's or the gate's), but the engine did not say who made it, though it was asked again for some seconds | It proves nothing either way, so nothing is approved and the person's approval is not used. The same call can be made again |
| `arguments_unreadable` | Its payload is not JSON | It cannot be compared with what the person allowed |
| `not_shown_in_full` | Its arguments hold more than approval-gate's card shows, or its line can leave names out (below) | No allow says the person was shown all of it |
| `gate_without_receipts` | approval-gate runs, but keeps no receipts | Stock approval-gate, before the change above |
| `no_gate` | No approval-gate runs on the engine | Nothing asked a person |
| `gate_unavailable` | approval-gate did not answer | Nothing is approved without it; trying again may work |
| `receipt_unsigned` | The gate's answer is not signed by the deployment's receipt key: no signature, a signature that does not verify, or a key file that cannot be read as an Ed25519 public key, or no key file at all and a call approval-gate runs itself | Whoever answered `approval::receipt::consume` may not be the gate ([below](#signed-receipts)) |
| `administers_not_for_agents` | Any call of a function marked `onBehalf: "administers"`, whoever makes it and whatever the gate holds | No approval of one call bounds it ([below](#administers)); refused before the gate is asked, so no receipt is spent |

A function served in a named engine namespace is not supported yet: the invocation does not say which namespace it runs in, so the receipt, kept for the held call's namespace, is not found. Serve such functions in the default namespace.

The arguments compared are the call's payload as it arrived, before the contract decoded it: what the gate saw. The describe line is built from the decoded arguments, so a default the contract adds is part of what the person reads.

The receipt is spent before the handler acts, so the action happens at most once per approval. It is used up from then on, whatever comes of the action. What a failure after that says of the action itself is the handler's to tell:

- **Nothing was done**, for certain: the service refused the request, or it was never sent. The function says so, and the person can approve again.
- **It may have been done all the same**: the answer was lost, the time ran out, the service failed with an error of its own, or the worker stopped. The failure says that too, never that nothing was done, and asks to look first. The handler does not make the action again by itself, and the person is asked again only once a look shows that nothing happened. A worker that sends through connect tells the two apart with `wasNotSent` (`connect/service`), and connect's own failures say it in their reason.

## Trust

Anything connected to the engine can call `approval::resolve`, which records a person's decision, and so approve a held call: the gate checks who calls it only against an agent (an agent's call of any `approval::*` function is refused by the gate's own hook, and by agent-guard's default list). That is the engine's boundary, not this package's: run it on an engine only trusted workers can reach, and let agents use the spending functions, never `approval::*`. Within that, this package lets a function act only on a person's allow of exactly its call, once, and nothing in an agent's reach makes one.

What binds a decision to a person today is the console they decide in, reached over the tailnet: whoever has that console decides. A check that a person is at the device (a passkey) is what would make it a person rather than a session; neither the gate nor this package has one.

What the trust covers, concretely:

- **A worker can approve a call itself.** `approval::resolve` is what a console calls when a person decides, and nothing checks who calls it, so a worker can allow a held call and the gate issues its receipt. A worker can also call `approval::gate` itself to put a call of its own making in the inbox.
- **A worker can spend a receipt first,** so the real call is refused (`allow_used`).
- **A worker can register `approval::receipt::consume` itself** on an engine where no gate runs, and answer anything, unless the deployment has a receipt key: then only an answer the gate signed approves ([below](#signed-receipts)).

What it does not cover: the state worker. Records there can be rewritten by anything, so the gate keeps its own copy of each held call in memory. It takes the digest and the description from the call it intercepted, issues a receipt only from that copy, and shows the person that copy (`held_by_gate`). A record rewritten in the state worker changes neither what the receipt covers nor what the person reads. A gate that restarted has lost its copies: a call held before the restart can be denied, or released without a receipt, never released with one.

## What the person sees

approval-gate's card shows an excerpt of a call: strings up to 256 characters, objects and arrays up to 64 levels deep, and values under keys it reads as credentials (`password`, `token`, `api_key`, `secret`, `auth`, …, or ending in `_` and one of them) hidden. The receipt covers the whole arguments. So for a call whose arguments hold more than the card shows, `requirePersonApproval` asks the gate for an allow by someone who was shown the call whole (`shown_whole`): the surface they decided on read the whole arguments, named exactly those in its decision, and nothing of them was hidden. Any other allow refuses as `not_shown_in_full`, and so does a gate that does not know the question. So does a worker without the deployment's [receipt key](#signed-receipts), before it asks, since anyone could then answer that the call was shown whole: a person never allows a message whose end they did not see. Short, plain arguments (an amount, an id, a slot) can be allowed anywhere, so keep what matters in them and let the describe line say it. The same reason stands for a call whose line fitted and got longer than 256 characters once every value in it was written out ([below](#a-value-is-written-out-whole)), or for whose line `firstShown` found no room: it has to be shown whole too. This check copies the gate's own rule for what its card shows (its limit in code points, its depth, the keys it hides); if the gate's rule changes, the copy must follow, and the tests hold the gate's own examples.

## Saying what the call would do

The approval card shows the call's arguments. A one-line description reads better: "Order 12 items from the shop, delivered Friday 18-20, USD 84.30". Declare one per function:

```ts
// contracts.ts
export const placeOrder = defineFunction({
  approvalDescribe: describeId({ id: "shop::orders::place" }),
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: "shop::orders::place",
  // …
});
export const describeOrder = describeContract(placeOrder);

// functions.ts
export const placeOrderLive = implement(placeOrder, (input) =>
  Effect.gen(function* () {
    yield* requirePersonApproval(placeOrder);
    // …spend or send
  })
);
export const describeOrderLive = implementDescription(
  describeOrder,
  (input) => `Order ${input.quantity} of ${input.item}`
);
```

approval-gate calls the function `approvalDescribe` names with `{ arguments }` when it holds the call, and shows the line with it. It answers `{ summary, refused? }` and changes nothing. Say what, which account, and how much: keep the amount among the arguments, so the person approves it too.

The gate shows 256 characters of a line. `person-approval/line` writes one that fits, and makes its author say of every value what may happen to it: `cut` for words that may be shortened where it can be seen (a title), `cutSized` for a text whose length matters too (`"See you at lu…" (1,204 characters)`, the length only when it was cut), `exact` for what two of may differ only in what would be left out (a file's name, a person, a tag), and `address` for a mail or web address the person judges by ([below](#addresses)). A text that is cut never ends inside a link, a host or a mail address, since the start of one can read as another: it ends before that, so of one that begins with a host the line may have room for nothing but `"…"`. `cut` and `cutSized` say when links stand in what is left out, `"The notes are at…" (a link follows)` and `(1,204 characters, 3 links follow)`; where a line has no room at all otherwise, those words go last. A line that says itself where the links lead puts such a text into `linksNamed(…)`, which leaves them out. An address the person decides by is `address`, which is never shortened. `asked` holds the function to that line: its `input` refuses a field the function does not take, inside its lists and objects too, what a third argument says no approval helps, and a call whose `exact` values do not fit ([unless its line has totals](#a-call-that-names-more-than-fits)). The person can be asked about such a call before it is refused, so the describe function takes `described` and answers `line`, which then says that the call will be refused, and why:

```ts
import {
  address,
  approvalLine,
  asked,
  cutSized,
  line,
} from "person-approval/line";

// contracts.ts
const invite = asked(
  Schema.Struct({
    account,
    note: Schema.String,
    paid: Schema.Boolean,
    to: Email,
  }),
  ({ account, note, to }) =>
    approvalLine(line`Invite ${address(to)}, saying ${cutSized(note)}`, {
      account,
    }),
  // What no approval helps, in the worker's own words: the failure repeats them.
  ({ paid }) => (paid ? "a paid event has its own function" : undefined)
);
export const inviteGuest = defineFunction({ /* … */ input: invite.input });
export const describeInvite = describeContract({
  ...inviteGuest,
  input: invite.described,
});

// functions.ts
export const describeInviteLive = implementDescription(
  describeInvite,
  invite.line
);
```

### A value is written out whole

What nobody sees in a value stands in the line by its number: `"Road\u3164trip"`. A quote and a backslash in it are escaped. What is sent stays as it is. There are two rules, by these properties of Unicode and never a list of characters written by hand:

|  | For | By its number |
| --- | --- | --- |
| a name | what two things may differ in: a name, a title, a label, an id, an account, an address, a file | control and format characters, those that turn the direction, everything Unicode calls ignorable, every blank but the plain one, U+2800. An emoji's joiner and selector too, since many are drawn the same without: `"Team 👩\u200d💻"`. The flags of England, Scotland and Wales have their letters in one: `"🏴\u{gbeng} Choir"` |
| a text | a message, a note, a description | the same, but what is ordinary there stays: an emoji and a keycap whole, a joiner between two letters of a script that is written with it (Persian, Sinhala, Hindi), and another blank inside a line, such as the no-break one French has before `!` and `?` |

`exact`, `exactList`, `cutList`, `cutName`, `cutNameSized`, `bare`, `plainId`, `address` and the account go by the first, `cut` and `cutSized` by the second. Half a character is written out in both. A cut counts the characters as they are shown, and never ends inside a number. A name that is cut always has its first character, an emoji made of several whole: a line without room for that is refused, as any line without room.

A worker that still puts its lines together itself quotes with `quotedName(words)` and `quotedText(words)`, says an id with `idAsShown(id)` (bare as services write one, in quotes otherwise), and a value as JSON with `unseenInJson(json)`. It keeps no list of its own. Whatever it forgets, `firstShown` writes out before it measures a line, and `implementDescription` before the person reads one, by the text's rule. A line that fitted and is longer than 256 characters after that has to be shown whole: `requirePersonApproval` refuses the call as `not_shown_in_full` otherwise. `sameToThePerson` (`person-approval/testing`) says which of a few such characters leave two names reading the same in a worker's line:

```ts
const lineOf = (name: string) =>
  lineSaid(describeDeleteLabelLive, { id: "7", name });

assert.deepEqual(await sameToThePerson(lineOf), []);
```

`saidRaw` (`person-approval/testing`) holds all lines of a worker to it, a new one among them. It finds the describe functions its source exports, makes calls from their inputs in every form and with every word a field can have, and names each value that stands in a line as it was given, each name that is said as a text, and each function it had no call for (give one in `calls`). It does not see a value without quotes around it, a describe function the source does not export, or a field it had no value for, which `unfilled` lists (nothing for an input that names no fields):

```ts
const src = new URL("../src/", import.meta.url);

const { problems, untried } = await saidRaw({ src });

assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
```

### Addresses

Where the person judges by an address, who gets something or where it goes, say it with `address(…)`: a mail address, a host or a web address. A plain one reads as `exact` has it. Behind any other stands, in words, what is odd about it:

| In the call | In the line |
| --- | --- |
| `ada@example.com` | `"ada@example.com"` |
| the same with a Cyrillic letter | `"ada@exаmple.com" (CYRILLIC а)` |
| a letter known from ordinary names | `"ada@bücher.example" (with ü)` |
| a letter few people know | `"ada@gọogle.example" (ODD LETTER ọ)` |
| a sign of no alphabet it knows, or one nobody sees | `"https://example.com⁄in.example.org/" (ODD SIGN U+2044)` |
| a host in the form browsers send | `"https://xn--exmple-cua.com" (READS AS "exämple.com", with ä)` |
| another name before the host | `"https://example.com@example.org/in" (GOES TO "example.org")` |
| a backslash, or slashes missing | `"https:example.com" (CAN BE READ IN TWO WAYS)` |
| none a browser could go to | `"ada@a b.com" (LEADS NOWHERE)` |

The words stand outside the quotes, where nothing a caller wrote can. A web address is one of any kind that has `://`, such as `webcal://`.

What is said in small words is only a letter people know from ordinary names, such as ü, é, ø or š: `KNOWN` and `KNOWN_IN_NAMES` in `src/odd-address.ts` are the whole list. In a host a stroke through a letter or something small beneath it is easily missed, and the host decides where something goes, so there every letter with either is said in capitals, ł, ø, ç and ş among them (`"ada@paypał.example" (ODD LETTER ł)`), and before the @ these are not. A few rarer ones (ā, ė, ĺ) are said the same way.

Where a line has no other room left, an address takes less of it in two steps. A host the call has as `xn--…` is said once, in its letters and with what is odd about them (`"https://exämple.com" (with ä)`): it is the same host, and the letters are what a person can judge; the call itself keeps its form. Then the small words go. What is in capitals about the letters, and where an address goes instead, always stands, and a call without room for that is refused. In the line of a call that says all it names, an address is never shortened. In totals a long one is, never inside its host, and keeps what is said behind it.

- `addressList(addresses)` is `exactList` for them, and `bareAddress(host)` is `bare` (`38 at example.com`).
- `asAddresses(named(people, "invited", "invited"))` is a part of the totals. Those with something odd about them are named before all others, of whichever part, those in capitals first: `ODD: "ada@…" (CYRILLIC а)`, or `Note: ` where all have only letters such as ü. Where the whole has no room its host stands alone (`ODD: at "…"`), and where not even one of them has room the total says how many they are (`40 invited (1 WITH ODD LETTERS)`).
- `oddCount(addresses)` says how many are odd where a word for all of them stands in their place (`files (1 ODD)`), and `isOddAddress(address)` whether one is. What is read of an address is kept in the memory of the worker, of at most 10,000 of them and until it stops, and goes nowhere else. An address longer than any line is read all the same, and one longer than twenty lines before its path is odd for that (`TOO LONG TO READ`).
- `cutAddress(link)` is for a link whose path may be long and matters less than where it leads: cut like `cut`, but never before the end of its host and the sign behind it, with the same words behind it (`"https://exаmple.com/…" (CYRILLIC а)`). A link that decides something whole, such as where a webhook sends events, is `address`.
- `addressed(address)` gives the same as `address` as words, for a line a worker still puts together itself, `addressedOnce` and `addressedInFew` what it says in those two steps, and `ADDRESSED` holds the three in that order. A worker that tries texts of ever shorter lengths hands its ways to say a line to `firstShown([{ lengths, says }])` and says a piece in them with `atLength(piece, most)`: every way at every length comes first with all there is to say of an address, then again in each of those two steps, so no call is refused for a letter such as ü. A worker that walks through lengths of its own and starts to use `address` moves to `firstShown` in the same change: with `atLength` alone no word goes missing, but such a letter could refuse a call.
- **A person's name is no address.** Müller and Дарья are said with `exact` or `cut`, without a word about their letters. Where a service gives a mail address or, without one, a name, it is an address when it has an `@`.
- **What it does not say:** that an address looks like another one in plain letters, such as `rn` for `m`, `1` for `l` or `example-support.com`. An address without a word behind it has not been checked against anything. Of a web address it says nothing about the path, and it does not look for addresses inside a text.

`unmarkedAddresses` (`person-approval/testing`) swaps a letter in each address of the calls a test gives it and wants the line to say so:

```ts
assert.deepEqual(
  await unmarkedAddresses({
    calls: [one, manyPeople],
    contract: inviteGuest,
    // Fields that hold a host alone; mail and web addresses are found by themselves.
    hosts: ["domain"],
    lineOf,
  }),
  []
);
```

### A long text in a worker's own line

A worker that still puts its lines together itself cuts its texts with `startOfText(words, most, whole)`, and names and titles with `startOfName`. `whole` is how the worker writes a text out: `quotedText`, or `quotedName` for a name ([written out whole](#a-value-is-written-out-whole)), and `most` how many characters that may take, the `…` included. Both answer the start to show, or undefined for a text that has room whole. `startOfName`, and `startOfText` with `true` behind it, always keep the first character of a title, also an emoji that takes more than `most`. `fittingStart` is the same cut without a look at addresses. It never ends inside a link, a host or a mail address, since the start of one can read as another (`login.example.com` of `login.example.com.example.org`): it ends before that, and before a bracket or a sign that leads up to it, so it can be empty. A link with nothing before it is cut behind its host. `linksFollow(rest)` says of what is left out that links stand in it, `a link follows` or `3 links follow`, or undefined where none does:

```ts
const cut = (words: string, most: number) => {
  const start = startOfText(words, most, whole);
  if (start === undefined) {
    return whole(words);
  }
  const links = linksFollow(words.slice(start.length));
  return `${whole(`${start}…`)} (${words.length} characters${links === undefined ? "" : `, ${links}`})`;
};
```

> "Sign in to our timesheets here…" (88 characters, a link follows)

`startOfName` differs in one thing: a name that begins with a word that only may be a host, such as `report.final.pdf`, is cut inside it, since nobody could tell without it what is meant. A link with words of its own (`[our sheet](https://example.com/x)`, `[our sheet|https://example.com/x]`) counts once. Not counted is a host or a mail address without `://`, and where the links lead is not said. `packages/atlassian/src/words.ts` shows both.

### A call that names more than fits

A commit of thirty files or a change to a field that 28 projects use cannot be named in 256 characters, and the person could still do it themselves. `askedWithTotals` is `asked` for such a function: its line answers with `elseTotals(<the full line>, <its totals>)`.

```ts
const commit = askedWithTotals(
  Commit,
  ({ account, branch, changed, deleted }) =>
    elseTotals(
      approvalLine(
        line`Commit to ${exact(branch)}: change ${exactList(changed)}, delete FOR GOOD ${exactList(deleted)}`,
        { account }
      ),
      {
        actsFor: { account },
        always: line`Commit to ${exact(branch)}${deleted.length === 0 ? nothing : line`, deleting FOR GOOD`}`,
        parts: [
          named(deleted, "file deleted", "files deleted"),
          named(changed, "file changed", "files changed"),
        ],
      }
    )
);
```

> 1 file deleted, 9 files changed. Commit to "main", deleting FOR GOOD. More: open the whole call. Some of it: file deleted "state/live.tf"; files changed "infrastructure/production/0000.tf". As default account

- **The person reads the full line where it fits,** and the totals where it does not.
- **Every call of the function runs only when the person was shown the whole call,** one that fits too: `requirePersonApproval` asks the gate for `shown_whole`, as for a long text (above), and refuses with `not_shown_in_full` otherwise. The function's input says so, before any call, so nothing depends on what the line said. A place that shows the whole call is Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call).
- **With a gate that cannot say that a call was shown whole, or in a worker without the [receipt key](#signed-receipts), such a function refuses every call.**
- **Name everything in the full line, with `exactList`.** `cutList` would say "and 5 more"; beside totals it is taken for `exactList`, and where that does not fit the person reads the totals.
- **`always` is what the person has to read in the line itself:** what happens and where, who gets it, how much money, that it is for good. Write it with `exact`. A call without room for it is refused.
- **What of a line may change where room is short is marked where it stands,** and everything else stands in every form of it. `shorter(own("May deploy"), own("MAY DEPLOY"))` says the same in fewer words, side by side; nothing may be left out in them, since the line does not say that anything is missing. `mayGo(1, line` saying ${cut(message)}`)` goes where the short words have no room, before the shortest are tried, `mayGo(2, …)` when those have none either, and a third argument stands in its place. Only what the call holds may go, since the person finds it there. What a call sets off (a push may deploy) stands nowhere else and is never marked so. A part goes only from a line that says there is more to read: in `asked`, it always stands.
- **Whom a call reaches and what it sets off is one piece, in the full line and in `always` alike.** A fact that only the full line has is gone from the totals, and nobody notices: write `const follows = …` once and put it into both.
- **`named` counts what it is given,** so the total is the call's own. The parts stand in the order the worker writes them, the one that matters most first, and the names in each are sorted, each named once and cut at 60 characters. None is cut inside a host, since the start of one can read as another: an address is then cut before its `@`, and a bare host that is too long is counted but not named. A fourth argument picks those to read before any other, and the rest is said in fewer words where one of them then fits: `named(guests, "invited", "invited", isElsewhere)`. Names added to push another out of sight raise the total, and the line says that there is more to read.
- **Leave out only what the call holds.** A name the worker looked up and the call does not carry is on no page the person can open.
- **The contract's `input` is the one of `askedWithTotals`,** or holds it: in a struct, a list, an `Option`, a further step and so on. A schema that reads by it in code of its own (`Schema.declare(Schema.is(commit.input))`) does not show it, and a function whose line quotes this one's needs `askedWithTotals` itself. `Schema.flip` and `Schema.toEncoded` of the input, its `from` and its `to` have lost it, and so has one with an annotation that sets the mark itself to `false`.

Hold both lines to the contract with `unshownFields`: once with a `plain` call that fits, and once with one that does not, where `held` names the lists.

### A call that is refused whatever the person says

Some calls fail also after a yes: one with a field the function does not take, one whose line has no room, one of a function that always refuses. The person reads that in the line ("This will be refused: …"). Beside `summary` the describe function also answers `refused`: why, and what to do differently where the worker says so, on one line of at most 256 characters. It is there so that a gate can tell the agent that made the call, without asking the person. A gate that does not read it asks as before.

`implementDescription` answers it by itself, from what refuses the call, so what is said and what happens are the same:

- for a contract that says `refuses` and is described with `describeContract`, with that reason, of every call;
- for an input `takesOnly` made, of a call with a field too many, before what checks the worker added to it or hands over: `describeContract` reads such a call though the function does not, and the person reads "This will be refused: it takes no field …" in place of the worker's line. Not where the call could not be read without that field either, where the field stands in another input of `takesOnly` inside this one, and where the input is decoded further after `takesOnly`: such a call the describe function refuses as the function does, so the person is asked without a line;
- for an input `asked` or `askedWithTotals` made, of exactly the calls that input refuses, also where a worker puts words of its own around the line.

A worker that writes its lines without `asked` hands over what refuses the call in its own input where it makes the contract: `describeContract(send, whyNotSend)`, or `describeContract({ ...send, input: SendInput }, refusedBy(send))` where the describe contract takes calls the function does not, which asks the function's own input. One that serves its describe function itself, with `implement`, gets the text from `refusalSaid(contract, input)`, and for a call with a field too many the person's line from `strayLine(input)`, to answer in place of its own. The same function has to check the input, since a call that is said to be refused and is not would never reach the person. `toldOtherwise({ calls, contract, describe })` (`person-approval/testing`) tries that on the calls a test gives and on what is made of them at every depth, a field missing, one too many or a text too long, and answers where the two differ, or where the line tells the person otherwise; a test asserts there is nothing.

Of any other call it says nothing: where only the handler knows, or where it may be otherwise once the person has answered (a name that no longer holds, no receipt), the field is left out. The name of a field that could be somebody's words is not repeated, as in the function's own failure. A line written without either tells the person alone. A call the describe function cannot read at all fails there, as it does in the function.

### The input goes with its line

The contract takes `input` and its describe contract `described`, both of the same `asked` or `askedWithTotals`. `pnpm check:worker` names a contract where it is not so, and `implementDescription` throws for the line of one that did not make its contract's input. A worker that runs without that check is not stopped: with a plain struct for its input, nothing refuses a call that the line cannot say, and none has to be shown whole.

### Fields a function does not take

A function that runs without asking, or that asks with a line written without `asked`, takes `input: takesOnly(Schema.Struct({ … }))`, the same check alone: a struct drops a field it does not know in silence, and something else happens than the caller thinks. The failure names the field by its path (`guests[1].role`). A page bundles none of it (`#takes-only` in `package.json`): it only makes calls, by a contract that leaves out what it does not name, and the function refuses the rest. A part that is the service's own to name (a JSON body, custom fields) is open: `Schema.Json` or a record; a struct without fields takes none. A call is followed step by step, the way the function's own codec reads it: renamed keys, classes, defaults, transformations and another input of `takesOnly` or `asked` can stand in it. A schema by which a field could be lost without a word throws where the contract is written, and the error names the field, `part.*` for any:

- a part that is sent with more fields than it is read with: `Schema.Json`, a record or a wider struct with `decodeTo` a struct, a union with a member that has fewer fields and can read it, or a record that takes only some names;
- a record that changes its names (`Schema.Record(Schema.Trim, …)`), since two could become one;
- a struct without fields in a union, beside another member that takes an object.

A transformation written by hand can still leave out a field by itself: no check sees that, so look at what it does with each. A text that holds JSON (`Schema.fromJsonString` without a `reviver`) is followed like the rest, and a field too many in it is refused by its path (`x.zz`).

Every field that changes what the call does is in the line. `unshownFields` goes through the contract's input field by field, those inside its lists and objects too, so a test fails on a field the line does not say, until it does or the test names what holds it instead (a fingerprint the handler compares, a name the id has to have). For each field there have to be two calls that differ in it alone. Fields are named by their path: `guests[].name` in a list, `labels.*.color` in a record, whatever the entry is called, and `labels.(name)` for what it is called, which takes two calls that differ in an entry's name alone. A schema that contains itself is gone into twice (`text` and `and[].text`), and a field that can say one thing only is left out. It also fails when the contract's input is not the one `asked` made with that line, since nothing then holds a call to what the person read:

```ts
import { unshownFields } from "person-approval/testing";

const problems = await unshownFields({
  contract: inviteGuest,
  // The line as the worker's describe function answers it: `run` is the test's own, which runs an
  // Effect on `testLayer` with the worker's functions.
  lineOf: async (input) =>
    (await run(call(describeInvite, { arguments: input }))).summary,
  plain: {
    account: "work",
    note: "See you",
    paid: false,
    to: "ada@example.com",
  },
  // What makes the line a long one: each sample still has to show beside it.
  crowd: { note: "See you ".repeat(100) },
  samples: [{ account: "home" }, { note: "Bye" }, { to: "bob@example.com" }],
  held: { paid: "a call with it is refused" },
});
assert.deepEqual(problems, []);
```

A sample that says `undefined` leaves its field out. Every sample is a call the function takes: one that `wrong` refuses, or whose line does not fit, comes back as a problem that quotes the line. What the contract cannot let through at all belongs into `held`, as `paid` does here.

`workers/sample-service`, the service template, has a complete example (`sample-service::orders::place`).

## A price that can move: quote, then act

When the amount is only known from the service (a basket, a fee, a fare), offer a quote first and spend it on approval. `quotes({ scope, minutes })` keeps quotes in the worker's own state scope:

- `offer({ spec, account, shown, kept, total })` in a function that changes nothing returns `{ quote, expires }`. `shown` is what the person approves; `kept` is what only the worker needs (a cart's id, never a payment method).
- The spending function takes the quote id and the total among its arguments, so the person approves exactly that, and starts with `yield* store.spend(spec, input, shown)`: the person's approval first (`requirePersonApproval`), then the quote, offered to this function and account, unused, unexpired and unchanged, used up by compare-and-set. It returns the offer, with the person's approval's proof as `approval`. Otherwise `QuoteRefused` with `reason` `unknown`, `used`, `expired` or `changed` (naming the fields).
- Each quote is signed with a key that lives only in the worker's memory, `used` included, so a quote rewritten in the state worker (another cart, another total, a spent quote set back to unused) is `unknown`, never spent. The key is one process's: a restart forgets it, and a second copy of the worker has its own, so a quote is spent at the copy that offered it; quotes from before a restart, or from another copy, are `unknown`. Run one copy of a worker that quotes, or quote again.
- `sweep(limit)` forgets expired quotes, reading at most `limit` (500 unless given) per run. The state worker lists a scope's keys without paging, so that list is read whole.

Re-price right before acting and refuse on any change, as `workers/migros` does: the approval is spent by then, and the person approves again.

## To the person themselves

A message to the person whose account the function acts for (a reminder to their own inbox, a note in their own chat) reaches nobody else, so it needs no approval, as long as the recipient is the owner of the account the call itself acts for, never someone an argument names. `thePerson({ service })` reads that account from the call (its `account` argument, else the service's default account) and its owner from Connect's record of it: send to the returned `id`. It fails with `NoPerson` when the record names nobody. Mark the function `onBehalf: "sends_to_person"` and give it no recipient argument. `pnpm check:worker` checks that every handler of it takes its recipient from one of three places: `thePerson`; `theOwnChat(…)` from `messages/own-chat`, the person's own chat; or a call of a function that is itself `"sends_to_person"`, through the contract it imports (`yield* call(notesSend, { text })`), judged by that contract's mark and never by an id written as a string. A worker that wants to tell the person something calls `notify::send`, which is one.

Connect's record is as trustworthy as the state worker: any worker on the engine can rewrite it (Connect's README, Trust). Against an agent it holds.

## Approved at the hub

Some sends, spends, physical acts and deletions for good reach a service through a hub: the hub function asks the person, and a backend worker does the act. The person's approval is spent at the hub, so the backend cannot ask again (it would refuse with `not_through_harness`). Mark the backend's contract the same as the hub's, plus `approvedBy: "<hub function's full id>"`; `defineFunction` throws when `approvedBy` is blank or sits on any other mark. What keeps the backend safe is that nobody but the hub reaches it, so `pnpm check:worker` holds all of this:

- every handler of it starts with `yield* fromHub(…)` (`messages/hub-only`), which refuses every caller but the hub's worker, with only what reaches nobody before it and nothing but taps after it, as before an approval;
- it calls no `requirePersonApproval` itself;
- its worker's `iii-permissions.yaml` does not offer it to agents: a `!<id>` deny, or no rule that allows it;
- the hub function is defined in this repository, carries the same mark, has no `approvedBy` of its own and passes this check itself.

It needs no `NeedsPersonApproval` failure or describe line of its own: the person reads the hub's. The caller is the engine's name for the calling worker, compared exactly: workers on the engine are trusted to be who they say. iii-effect's `callerIs` answers whether a caller is allowed without refusing, so `yield* callerIs(…)` alone does not count. A contract a layer's factory builds and the backend re-exports (`export const { send, edit } = backendContracts("bridges")`) is read like any other, and so is a handler of it served as `implement(contracts.send, …)`.

## Signed receipts

approval-gate signs each approved answer with an Ed25519 key, so a worker that registers `approval::receipt::consume` before the gate does cannot approve anything, unless it can read the gate's private key. Each worker gets the public half as an SPKI PEM file (`-----BEGIN PUBLIC KEY-----`): the file `APPROVAL_RECEIPT_KEY_FILE` names, or `approval-receipt.pub` in the worker's working directory without it. It is read once, when the package loads, and kept for the process, so a new key takes a restart: a deployment that changes the key restarts its workers in the same step. Every function the worker registers then says in its metadata what was read, `receipt_key` (`signed`, `none` or `unusable`) and, for a key, `receipt_key_id` (the first 16 hex characters of the SHA-256 of its SPKI DER, `openssl pkey -pubin -in approval-receipt.pub -outform DER | sha256sum`), so a listing of the engine's functions shows a worker that holds no key, an unusable one or an old half. Nothing of the key is logged.

Each consume sends a fresh `nonce` (16 random bytes as 32 lowercase hex characters). An approved answer carries `consumed_at` and `signature`, standard base64 of the gate's signature over the UTF-8 bytes of the canonical JSON of:

```
{"v":1,"nonce":…,"session_id":…,"function_id":…,"namespace":… or null,"arguments_digest":"sha256:…","approved":true,"consumed_at":…}
```

For a call that had to be shown whole the text also holds `"shown_whole":true`, after `session_id`.

The worker rebuilds that text from what it sent, the digest included (`sha256:` and the hex SHA-256 of the arguments' canonical JSON, the engine's top-level `_caller_worker_id` left out), and takes only `consumed_at` from the answer. `decided_at` is not signed, so the proof's `decidedAt` is the answerer's word. Canonical JSON is the gate's `receipts::canonical_json`: keys sorted by their UTF-8 bytes, no whitespace, strings escaped as serde_json escapes them, an integral number within ±2^53 as an integer, a larger one as the plain digits JavaScript sends while they fit a 64-bit integer (`10000000000000000`), and any other number in serde_json's layout (`1e+21`, `1e-6`, `0.00001`).

- **With the key file:** an approved answer approves only with both fields and a signature that verifies. Anything else is refused as `receipt_unsigned`. A refusal (`approved: false`) needs no signature. The consume also says `signed_only`, so a gate that cannot sign (started without its key) refuses as `unsigned` before it takes the receipt, and the person's allow is kept; a gate from before `signed_only` takes it and answers unsigned, which is refused the same.
- **Without it** (no `APPROVAL_RECEIPT_KEY_FILE`, and no `approval-receipt.pub` in the working directory): a call approval-gate runs itself is refused as `receipt_unsigned`, before anything is asked. For a call the harness makes, answers are taken unsigned, as before signed receipts, and the wide event says `personApproval.receiptKey: "none"`, so a deployment without the key can be found. Of the harness's calls only one that has to be shown whole is refused, as `not_shown_in_full`, with its receipt kept.
- **With a file that is not an Ed25519 public key in SPKI PEM, cannot be read, or is named by `APPROVAL_RECEIPT_KEY_FILE` and not there:** every call is refused as `receipt_unsigned`, before the receipt is spent.

## Tests

`person-approval/testing` has `GateStandIn`, approval-gate with receipts standing in: serve its `consume`, and `gate.allow(spec, input, session)` when the test's person allows a call. When they say no, `gate.decide("person_denies", session, spec.id, args)`, with the arguments as the call carries them. A deny leaves no receipt, as at the gate (`approval::resolve` issues one only for an allow), so `approval::receipt::consume` answers `no_allow` and the function fails with `NeedsPersonApproval`, `reason: "not_allowed"`, and does nothing: the reason a real engine gives. The gate's answer cannot tell a deny from a hold still waiting (or a rule, a grant or mode `full`), so neither can a worker: `not_allowed` is all a test of "the person said no" can assert. On an engine a denied call does not reach the function at all: the harness hands the agent the denial instead. Calls go through the real `requirePersonApproval`, so an approved one returns a real proof. It behaves as the gate does: a hold, a person's deny, an allow rule, a grant and mode `full` leave no receipt (`gate.decide(mode, …)`), and it keys receipts by the gate's own digest of the arguments, so a test passes only if the gate would let the call through. The gate's own side is covered by its tests in the fork. Set `gate.signing = { key }`, with an Ed25519 private key the test generates (`generateKeyPairSync("ed25519")`, never a file), and it signs approved answers as the gate does; `signs` and `answers` change what it signs and what it answers, for a forged or altered answer. Point `APPROVAL_RECEIPT_KEY_FILE` at a file holding the public half for the check to run.

For the [second way in](#two-ways-in), `gate.runAfterYes(spec, input)` is the gate running a call itself after the person's yes: a session of its own, the stamp, and a receipt that is gone when the call ends (`{ shownWhole: true }` when the person was shown all of it). Run it on `testLayer({ caller: GATE_CALLER })`, so the call arrives as approval-gate's, and give the worker the receipt key, which that way needs: `onTestFinished(gate.holdKey())`, after `gate.clear()`, makes one, signs with it and puts its public half where the worker reads it.

A route that is written but not turned on yet (its contract still says `refuses`) is tested on `asBuilt(<contract>)`, the same contract without `refuses`, since `implement` takes only `refusing` for the contract as it is: `serve(implement(asBuilt(placeOrder), placeOrderOnceBuilt))`. Calls still go through the real contract (`call(placeOrder, …)`, same id). An administering write has no route to build, so `asBuilt` throws for one. A worker's own code never imports `person-approval/testing`, its own testing entry (`src/testing.ts`, which `pnpm check:worker` keeps out of the bundle) included, so the worker it serves stays refusing.

## API

| Export | What it is |
| --- | --- |
| `requirePersonApproval(spec)` | Succeeds once per person's allow of exactly this call, with its proof (`PersonApproved`); fails with `NeedsPersonApproval` otherwise |
| `approvalOf(value)`, `PersonApproved` | The proof's type, and `Some` of what it proves only for a proof this process issued |
| `NeedsPersonApproval`, `Reason` | The failure, with its `reason` and a message an agent can act on |
| `shownInFull(arguments)` | Whether approval-gate's card shows all of them |
| `quotes({ scope, minutes })`, `QuoteRefused`, `QuoteReason` | The quote half: `offer`, `spend`, `sweep` |
| `thePerson({ service })`, `NoPerson` | Who the account the call acts for belongs to, from Connect |
| `refusing(spec, refusal)` | The handler of a contract marked `refuses`: why on the wide event, then the refusal. Marked for `spec`, so `implement` takes no other handler for it |
| `GateStandIn`, `GATE_CALLER` (`person-approval/testing`) | approval-gate with receipts, signed when given a key, for a worker's tests; and the caller of a call it runs itself |
| `lineSaid(describe, call)`, `sameToThePerson(lineOf)` (`person-approval/testing`) | The line a describe function answers for a call; and which characters nobody sees leave two names reading the same in it, or push it past what is shown; a test asserts there are none |
| `saidRaw({ src, calls?, held?, lineOf? })` (`person-approval/testing`) | Each field of a worker's calls that stands in a line as it was given (`problems`), each function no call could be made for (`untried`), and each text no call had (`unfilled`). `held` names the fields that need none, each with why; `lineOf` answers a line for a worker whose describe functions are served and not exported |
| `consumeReceipt` | The contract of `approval::receipt::consume` |
| ``line`…` ``, `cut(words)`, `cutSized(words, unit?)`, `cutName(words)`, `cutNameSized(words, unit?)`, `exact(words)`, `address(address)`, `addressList`, `bareAddress`, `oddCount`, `isOddAddress`, `addressed`, `addressedOnce`, `addressedInFew`, `ADDRESSED`, `cutAddress`, `linksNamed(piece)`, `startOfText(words, most, whole, isFirstKept?)`, `startOfName`, `fittingStart`, `linksFollow(rest)` ([a worker's own line](#a-long-text-in-a-workers-own-line)), `quotedName(words)`, `quotedText(words)`, `idAsShown(id)`, `numbered(character)`, `unseenInJson(json)`, `unseenInText(words)` ([written out whole](#a-value-is-written-out-whole)), `firstShown(tries)`, `atLength(piece, most)`, `cutList`, `exactList`, `bare`, `joined`, `shorter`, `mayGo`, `shortestOf`, `nothing`, `own`, `count`, `moment`, `plainId`, `inRoom`, `approvalLine(what, { account, id? }?)`, `shown(line, { addresses? })` (`person-approval/line`) | The line itself. `line` takes no plain text among its values: each is `cut` (a text, shortened where it can be seen; `cutSized` says how long it is then; `cutName` and `cutNameSized` do the same for a title or a name) or `exact` (never shortened; the account is one always), or `address` ([addresses](#addresses)), or the worker's own (`own` and `count` take only what is a literal in the source, no template with a caller's words in it; the plural is given too where the word ends in s, x, z, y, ch or sh, a plain `s` included: `count(3, "entry", "entries")`, `count(3, "day", "days")`). `moment` says a full ISO time with a zone in UTC, and any other text as it was given. `bare` is `exact` without quotes where the words can only be read as one name (letters, digits and `-_./:@+#`, with one of those signs in it: `team/engine`, `@ada`), and with them otherwise, also for a name with a word of four or more capitals, as short lines have their own. `shortestOf` takes the shortest of several ways to say the same. `plainId` is an id without quotes, behind words that say it is one. `inRoom(piece, { most, words })` is the text of a piece for a line that a worker still puts together itself. Cut texts are shortened alike until all of it fits, the id is left out first (one that is not letters, digits, `-` and `_` stands in quotes), and `shown` answers undefined when the exact ones still do not fit. With `addresses: "all"` or `"once"` it also does when an address would have to take less room than that ([addresses](#addresses)): a line with several wordings is asked for each with `"all"` first, so that no note goes where a shorter wording has room for it. What nobody sees is shown by its number ([written out whole](#a-value-is-written-out-whole)). In a text the joiners inside a word and what an emoji is made of stay, but for the flags of England, Scotland and Wales, which show some numbers |
| `asked(struct, lineOf, wrong?, tooMuch?)` (`person-approval/line`) | `input`, `described` and `line`: the input of a function that asks, held to its line, the input its describe function takes, and the line itself. `tooMuch` says what to do about a call without room (`"name fewer people"`) |
| `leavesNamesOut` (`person-approval/line`) | The annotation for a check of an input whose line a package makes in its own way and that can count instead of naming (`atlassian`): every call of its function runs only when the person was shown the whole call |
| `askedWithTotals(struct, lineOf, wrong?, tooMuch?)`, `elseTotals(full, { always, parts, actsFor? })`, `named(names, one, others?, isFirst?)` (`person-approval/line`) | The same for a function whose calls can name more than fits, the line with its totals, and what a call names of one kind. `tooMuch` says what to do about a call without room even so (`"name fewer people"`) |
| `takesOnly(struct)` (`person-approval/line`) | The input of a function that refuses a field it does not take, at any depth, by its path |
| `unmarkedAddresses({ calls, contract, held, hosts, lineOf })` (`person-approval/testing`) | Which addresses of a call have a letter swapped without its line saying so; a test asserts there is nothing |
| `toldOtherwise({ calls, contract, describe })` (`person-approval/testing`) | Calls that are said to be [refused whatever the person says](#a-call-that-is-refused-whatever-the-person-says) while the function takes them, the other way round, or whose line tells the person otherwise; a test asserts there is nothing |
| `unshownFields({ contract, lineOf, plain, crowd, samples, held })` (`person-approval/testing`) | Which fields of a call the line does not tell apart, and whether the contract's input is held to that line; a test asserts there is nothing |
| `describeId(spec)`, `describeContract(spec, whyNot?)`, `implementDescription(contract, describe)` | The describe function: its id, its contract, its implementation. It answers `summary`, the line, and `refused` for a call that is [refused whatever the person says](#a-call-that-is-refused-whatever-the-person-says) |
| `refusedBy(contract)` | What the function's own input says of a call it refuses, for the `whyNot` of a describe contract that takes more than the function does |
| `strayLine(input)` | What the person reads of a call with a field its function does not take, for a worker that serves its describe function itself with `implement`; undefined for any other call |
| `refusalSaid(contract, input)` | Why the call a describe function was asked about is refused whatever the person says, for a worker that serves it itself with `implement`; undefined when nothing says so |

## Deployment

Give every worker the receipt key's public half ([above](#signed-receipts)): `APPROVAL_RECEIPT_KEY_FILE`, or `approval-receipt.pub` in its working directory.

Put each such function in approval-gate's `always_ask` list. Without it, an agent's call in mode `full` or under an allow rule is not held, finds no receipt, and is refused with a message that says to ask in a way the person can approve.
