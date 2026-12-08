# iii-effect-flow

An automation as a declared **flow**: the **stages** a thing (a mail, an order, a capture) moves through, and one **record** per thing in iii's `state`. You declare where each stage may go next and the code each runs; the package keeps the records, runs the work in the background, puts questions to the person through whatever you name, reminds, parks and releases, retries, closes sets, deletes what ended, and catches up on what the trigger missed. The declaration is the picture: `<id>::get` draws the stages with a record's place marked.

## When to use it, and when not

| You are writing | Use |
| --- | --- |
| Something that happens by itself and has a stage someone can see waiting: a person, a retry, a hold, a set to finish | a flow |
| One call in answer to an event, or a function | a plain function and an observer |
| A graph of agent sessions: fan out to several agents, check their results against a schema, share a token budget | iii's stock `workflow` worker |

**How it relates to iii's stock `workflow` worker.** `workflow` (0.3.16) runs a graph whose nodes are agent sessions; its only other node takes `fp::` value transforms, and a node that calls any other function is refused when the run starts. It is the layer for agents, and a flow does not replace it. A flow is for plain steps (calls, questions, waits) that should not cost a model turn each. The two sit side by side on one engine: their functions and state scopes are apart. A flow's stage can start a stock run with `workflow::start`, naming a function of its own worker in `notify` to hear the outcome, and an agent in a stock run can call a flow's functions. `docs/upstream.md` lists what `workflow` would need to run plain automations itself.

**How it relates to `iii-effect-workflow`.** This package keeps its records through that package's state journal (`iii-effect-workflow/journal`): every read and write goes through its five operations, with their timeouts, retries, lost-answer handling and flush. It does not use that package's replay engine, which no worker in this repository uses.

## A flow

```ts
import { Effect, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  defineSettings,
  implement,
  layer,
  observe,
  runMain,
  serve,
} from "iii-effect";
import { defineFlow, goto } from "iii-effect-flow";

const settings = defineSettings({
  description: "How expenses are paid.",
  schema: Schema.Struct({
    limit: Schema.Finite.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(500))
    ),
    remindAfterHours: Schema.Int.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(24))
    ),
  }),
});

const Expense = Schema.Struct({
  amount: Schema.Finite,
  id: Schema.String,
  payee: Schema.String,
});

const flow = defineFlow({
  id: "expenses", // functions expenses::…, state scopes flow.expenses…
  worker: manifest.name, // the registry name of the worker that serves it
  description: "Pays expenses, asking first over a limit",
  data: Expense,
  // How a question reaches the person; see Questions to a person.
  askWith: (question) => call(chatAsk, question).pipe(Effect.asVoid),
  start: "check",
  stages: {
    check: {
      label: "Over the limit?",
      next: ["approve", "pay"],
      run: (expense) =>
        settings.get.pipe(
          Effect.map((s) =>
            expense.amount > s.limit ? goto("approve") : goto("pay")
          )
        ),
    },
    approve: {
      label: "Ask me whether to pay",
      next: ["pay", "refused"],
      ask: (expense) => ({
        options: ["pay", "refuse"],
        title: `Pay ${expense.amount} to ${expense.payee}?`,
      }),
      answer: (_, { choice }) =>
        choice === "pay" ? goto("pay") : goto("refused"),
      remind: {
        after: settings.get.pipe(
          Effect.map((s) => `${s.remindAfterHours} hours` as const)
        ),
        run: (expense, { idempotencyKey }) =>
          call(notify, {
            idempotencyKey,
            text: `Still waiting: ${expense.payee}`,
          }).pipe(Effect.asVoid),
      },
    },
    pay: {
      label: "Pay it",
      next: ["paid"],
      calls: [bankTransfer],
      run: (expense, { idempotencyKey }) =>
        call(bankTransfer, {
          amount: expense.amount,
          idempotencyKey,
          to: expense.payee,
        }).pipe(Effect.as(goto("paid"))),
    },
    paid: "end",
    refused: "end",
  },
});

// The trigger is yours: a function that observes the event and starts a record. An observer
// hands its target `{ input }`, the source's input.
const onExpense = defineFunction({
  description: "Starts paying an expense that was submitted.",
  error: CallFailed,
  id: "expenses::on-expense",
  input: Schema.Struct({ input: Expense }),
  output: Schema.Struct({ started: Schema.Boolean }),
});
const onExpenseLive = implement(onExpense, ({ input }) =>
  flow.start(input.id, input).pipe(
    Effect.map((started) => ({ started })),
    Effect.orDie
  )
);

runMain(
  serve(onExpenseLive).pipe(
    Layer.merge(
      Layer.effectDiscard(
        observe(expenseSubmitted, onExpense, {
          id: "expenses::on-expense@expenses::on-submitted",
        })
      )
    ),
    Layer.provideMerge(flow.layer),
    Layer.provide(settings.layer),
    Layer.provide(
      layer({
        description: "Pays expenses.",
        name: manifest.name,
        version: manifest.version,
      })
    )
  )
);
```

`flow.start(key, data)` is false when a record with that key exists or ended within `keepEnded`: an event delivered twice starts one record. `flow.startMany(set, items)` starts a set (see Sets). `flow.layer` must be provided to whatever calls `start`, and given what its stages need (here `settings.layer`).

**Services.** A stage's Effects may use `IIIWorker` (every `call`) and the services the flow's layer is given; see Limits.

## Stages

| Kind | Declare | What happens |
| --- | --- | --- |
| Work | `{ label, next, run, concurrency?, attempts?, backoff?, timeout?, onFail?, gate?, calls? }` | `run(data, context)` runs in the background as a call to the flow's own function `<id>::<stage>`, at most `concurrency` (10) at once across every record of this process (each copy of the worker has its own); a try holds its place where it runs, for as long as it runs. A failure, or a try longer than `timeout` (10 minutes), is tried again after `backoff` (1 second), doubling, at its time; after `attempts` (3) tries the record moves to `onFail`, or stays marked failed. A try cut off by a crash counts; one whose call to a function it names in `calls` found no worker serving it (the worker is restarting) never ran, does not count, and is tried again until it is served, at most 30 seconds apart. A function missing further down the chain is an ordinary failure. `gate`, asked before each try, parks the record when false, or when it fails; a sweep or `releaseOn` reopens it when true. `calls` names the functions `run` calls, for the picture and the Apps page; it is not enforced |
| Ask | `{ label, next, ask, answer, remind? }` | `ask(data)` gives `{ title, body?, options }`, handed to the flow's `askWith` under the key `<id>/<key>/<visit>` and answered through `<id>::answer` (see Questions to a person). `answer(data, { choice, text? })` says where to go; a `choice` that is not one of the `options` moves nothing. `remind: { after, run, timeout?, delivery? }` runs `after` the question if nobody answered; the question stays open. `delivery: "at-least-once"` (the default) sends it again, with the same key, after a failure or a crash, 30 seconds later; `"at-most-once"` marks it sent before it goes, for a notice that keeps no keys, so it is never sent twice and may be lost. A call to a function it names in `remind.calls` that found no worker serving it never ran, and is tried again a second later either way. `timeout` (2 minutes) bounds one sending |
| Wait | `{ label, to, next?, until }` | `until(data, enteredAt)` gives a `Date` (or an Effect of one). At that time the record moves to `to`; a timer does it, and a sweep if the process was down. `next` names where `flow.moveTo` may take it before then, the stage itself included (a reschedule) |
| End | `"end"` | The record is moved to the ended scope and kept for `keepEnded` (30 days) |

`run` and `answer` return `goto("<stage>", { …fields to change })`. A stage name that does not exist fails the typecheck. A move to a stage the stage's `next` (or `onFail`) does not name, or a patch with a field the data does not have or of the wrong type, is refused at run time: the record gives up at once, since trying again cannot help. Stages may not be named `answer`, `get`, `list`, `release`, `sweep` or `tick`: those are the flow's own functions.

`context` carries `key`, `visit` (one more on every move), `attempt`, and `idempotencyKey`: `<id>/<key>/<stage>/<visit>`, the same on every try of one visit and different on the next visit to the same stage. Pass it to every outside write that takes one.

## Questions to a person

iii has no stock place where a question from a worker waits for a person. `approval-gate`'s pending list holds only calls the harness held for an agent (each has a session, a turn and a call), a worker cannot add to it, and its answer is allow or deny, not one of several options or typed text. So a flow with ask stages names how a question reaches the person: `askWith: (question) => Effect`, given `{ key, title, body?, options, answerWith }`. Point it at what the deployment has (a chat bridge such as the stock `slack` or `telegram-bot` workers, mail, a page of your own), and have the answer call `answerWith` (`<id>::answer`) with `{ key, choice, text? }`. A question is handed over again with the same `key` after a crash: what reaches the person should keep one per key. `defineFlow` refuses ask stages without `askWith`.

```ts
askWith: (question) => call(chatAsk, question).pipe(Effect.asVoid),
```

## Moving a record from outside

`flow.moveTo(key, stage, patch?)` moves a record the way its stage's `next` allows, from a function of the worker: a person cancels a scheduled send, a source says the ticket was answered. It is false when there is no such record, it has ended, or it moved meanwhile; a move `next` does not name fails. A try already running in the stage the record leaves is not stopped, so its outside call may still happen: cancel from a wait or a question, not from the work stage that sends.

## Time: a delayed send and a recurring job

A message sent at a time the person chose, which they can cancel or move until then:

```ts
const later = defineFlow({
  id: "scheduled-send",
  worker: manifest.name,
  description: "Sends a message at the time it was scheduled for",
  data: Schema.Struct({ message: Message, sendAt: Schema.Finite }),
  start: "wait",
  stages: {
    wait: {
      label: "Wait for its time",
      to: "send",
      next: ["cancelled", "wait"],
      until: ({ sendAt }) => new Date(sendAt),
    },
    send: {
      label: "Send it",
      next: ["sent"],
      calls: [mailSend],
      run: ({ message }, { idempotencyKey }) =>
        call(mailSend, { ...message, idempotencyKey }).pipe(
          Effect.as(goto("sent"))
        ),
    },
    sent: "end",
    cancelled: "end",
  },
});
// In the functions scheduled-send::schedule, ::cancel and ::reschedule, each an Effect:
yield * later.start(id, { message, sendAt });
yield * later.moveTo(id, "cancelled");
yield * later.moveTo(id, "wait", { sendAt: newTime });
```

A job on a schedule is the stock `cron` worker's, through `schedule` in `iii-effect-adapters`. When a run needs retries, a history or a question, each fire starts a record keyed by its time, so a fire delivered twice starts one record, and `missed: { run: "once" }` catches up a night the worker was down:

```ts
const nightly = schedule(
  {
    id: "reports::nightly",
    cron: "0 0 3 * * *",
    description: "Starts the nightly report.",
    missed: { run: "once", scope: "reports-jobs" },
  },
  ({ scheduled }) =>
    report
      .start(`nightly/${scheduled.toISOString()}`, {
        night: scheduled.toISOString(),
      })
      .pipe(Effect.asVoid)
);
```

A job that only calls one function needs no flow: `schedule` alone does it.

## Sets

`set: { label, done, timeout? }` and `flow.startMany(set, items)`, which a flow without `set` refuses. The set's row is written first with every member and its data, then the members; a start cut off halfway is finished by calling `startMany` again or by a sweep 10 seconds later, and a set never closes on the part written. `done(set, members, { idempotencyKey })` runs once every member has ended or given up (`failed: true`), claimed by one call at a time. It runs at least once: after a crash in it, or a failure (tried again after a pause that doubles), it runs again with the same key, which is how it takes effect once. A closed set's members, ended or given up, are deleted with the set after `keepEnded`.

## Missed events

An observer misses what arrives while its worker or the engine is down. Three things close that on iii:

1. **A queue in front.** The source enqueues each event on a named queue (`iii-effect-adapters/queue`) instead of only calling a function; the queue holds it until a consumer is back. Needs the source to do it.
2. **The source's own cursor.** If the source can list what happened since a point (a mailbox's history, an API's `since`), give the flow `catchUp: { every?, poll }`: `poll(cursor)` returns `{ items, cursor }`, the flow starts each item (a key already started starts nothing) and keeps the cursor in `state`. It runs when the layer starts and every `every` (5 minutes) on a sweep. The trigger and the catch-up may both see an item; the key makes that one record.
3. **A catch-up on start for timed work**, as `iii-effect-adapters/schedule`'s `missed` does for cron fires.

## The guard

Every try of a work stage is a call to the flow's own function `<id>::<stage>`, and every answer a call to `<id>::answer`, both served with `serve`. When the worker provides `guard()` from `iii-effect`, each of those calls asks the rules first, as every other served function does; without it nothing is asked.

## What a record goes through, and what survives what

Every change is a compare-and-set against the stage and visit the change was made for, so a late step (an old answer, a second copy, a crash's leftovers) changes nothing.

- **The worker is killed in a try.** The try's lease, renewed every third of `leaseFor` while it runs, runs out within `leaseFor` (30 seconds); the next sweep or timer tries again, and the cut-off try counted. Another live copy of the worker leaves a renewed lease alone.
- **The lease cannot be renewed** (this copy's `state` or engine away). The try, reminder or set close is stopped, with a warning on its wide event, while a third of `leaseFor` is still left, so another copy that takes it over once the lease runs out never runs it beside this one.
- **The worker is killed between a reminder and its mark.** With `delivery: "at-least-once"` the reminder runs again with the same `idempotencyKey`: once where the notice honours the key. With `"at-most-once"` it is not sent again.
- **The engine restarts.** The worker reconnects and sweeps at once (`reconnects` from `iii-effect`); a timer or a try whose call failed while the engine was away is picked up then, not at the next tick.
- **The state worker is killed.** With `flush` (on by default) every write is on disk before it is acknowledged.

"Recorded once, run at least once": a stage's code runs again after a crash in it; an outside effect happens once only when the outside honours `idempotencyKey`.

## Functions and state

| Function | Does |
| --- | --- |
| `<id>::<stage>` | One try of a work stage, for `{ key, visit }` |
| `<id>::answer` | The person's answer, `{ key, choice, text? }`; an answer to an older question changes nothing |
| `<id>::sweep` | Look at one record (`{ key }`) or every moving record, the sets, what ended, and the catch-up. Sweeps in one process do not overlap; one asked for meanwhile makes the running one go round again. What a sweep does inline for one record is bounded by `leaseFor`; tries, reminders and closes run in the background |
| `<id>::release` | A sweep of every record, whatever it is called with: what `releaseOn(source)` observes `source` with |
| `<id>::get` | `{ key }`: the record, what it waits for, and the stages drawn with its place marked |
| `<id>::list` | `{ stage?, ended? }`: every moving (or ended) record and what it waits for |
| `<id>::tick` | The sweep on a cron tick, every `sweep` (30 seconds) |

| Scope | Holds |
| --- | --- |
| `flow.<id>` | Moving records, one per key: stage, visit, data, attempts, history, lease |
| `flow.<id>.ended` | Ended records, until `keepEnded` |
| `flow.<id>.sets` | One row per set: members, which have ended, its close |
| `flow.<id>.meta` | The catch-up's cursor |

A sweep reads every moving record, each on its own: one that cannot be read or fails is reported (`unreadable`, `failed`) and the rest go on. A record whose data cannot be read is marked `broken` with why, and the mark goes when a fix makes it readable.

## Options

| Option | Default |  |
| --- | --- | --- |
| `version`, `migrate` | 1, none | Raise `version` when the data's shape changes; `migrate(old, fromVersion)` turns older data into today's shape when it is read |
| `keepEnded` | 30 days | An Effect, read on every sweep, so a setting works |
| `sweep` | 30 seconds | How often the net runs; timers do the timely work |
| `leaseFor` | 30 seconds | How long a try, reminder or set close keeps others away after its process died |
| `flush` | true | As `iii-effect-workflow`: claims the private scope `flow.<id>.flush`, which iii cannot undo |
| `retryStateFor` | 1 minute | How long one `state` call retries |
| `catchUp` | none | See Missed events |

## Limits

- **No question with fields.** Typed text arrives as `text`.
- **A removed stage strands its records.** `get` and `list` show them as `stranded`; keep the stage until they have moved on.
- **One flow per flushing worker was tried.** Two flows with `flush` in one worker each claim a scope under the same function prefix; not tried.
- **A sweep reads every moving record.** Ended ones are in their own scope and deleted after `keepEnded`, so the cost follows what is moving, not history.
- **A start can meet an end.** A record started with the key of one ending at that very moment exists for an instant before the start sees the end and removes it; another process's sweep could try it in that instant, with its key.
- **A timeout does not reach the callee.** A try cut off by its `timeout`, or stopped because its lease could not be renewed, stops here; the call it was making may still finish at the function it called, and the next try can overlap it there. Give a stage a `timeout` longer than the timeouts of the calls it makes, and pass `idempotencyKey` to every call that changes something.
- **Contention is reported, not hidden.** A change to a record or a set's row that loses its compare-and-set 16 times in a row is given up with a warning on the wide event; the next sweep, timer or call looks again.
- **A stage that cannot be interrupted outlives its lease.** Stopping a try whose lease could not be renewed waits for its code to stop; code that ignores interruption (a busy loop, a blocking call) keeps running past the lease, and another copy may start the same try meanwhile. Keep stages' code interruptible: Effect calls are.
- **The move after a try is guarded, not leased.** A try's move is written only while the record still names its lease, but the lease is not renewed between the end of the work and that write: a slow write can find the lease run out and another copy's try under way, and is then refused.
- **Questions are handed over inline.** A sweep hands each record's unasked question to `askWith` one after another, each bounded by `leaseFor`; a slow `askWith` over many records makes the sweep long. Keep `askWith` quick: hand the question over, and let the answer come back on its own.
- **A member that gave up is looked at on every sweep.** A set's member that gave up with no `onFail` stays in the moving scope, and each sweep reads its set's row to see whether it was counted. A record that gave up and belongs to no set stays moving, shown as `failed`, until something moves it or deletes it.
- **A lease compares clocks.** Another process's lease holds until its time, read on this process's clock; keep the machines' clocks in sync.
- **Services.** TypeScript infers the services stages need from one source: provide several of your own as one layer.

## Tests

`pnpm --filter iii-effect-flow test` runs on `iii-effect`'s test layer with an in-memory state worker: `tests/flow.test.ts` (a mail through every stage, retries at their time, `migrate`, a refused move, a hold, concurrency, a crash mid-try, catch-up, a timer caught up when the connection comes back), `tests/timed.test.ts` (a send at its time, cancelled and rescheduled from outside, a recurring job keyed by its fire) and `tests/defects.test.ts` (each failure the package guards against, made to happen: ended records deleted after their time, a set's `done` once by key and never on part of a set, a lost count recounted, keys of their own on each visit, a lease a live copy respects and a dead one gives up, a leftover lease of this process freed, one bad record not stopping the sweep, a reminder sent again after a crash, the list). `live/restart.ts` runs a record and a set on a real engine across an engine restart, and deletes what it wrote. Every wait in the tests is on a condition, polled until it holds (`until` and `untilEffect` in `tests/harness.ts`); none is a fixed pause.
