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

## A flow on an event

Each expense submitted is checked against a limit, asked about over it with a reminder, and paid: one record per expense, keyed by its id. This is `examples/expenses.ts`, which `tests/examples.test.ts` runs end to end; the functions other workers serve are declared at the top as stand-ins for whatever the engine has.

```ts
// A flow on an event: each expense submitted is checked against a limit, asked about over it,
// with a reminder, and paid. One record per expense, keyed by its id.
import { Effect, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  defineSettings,
  implement,
  observe,
  serve,
} from "iii-effect";
import { defineFlow, goto } from "iii-effect-flow";

const Expense = Schema.Struct({
  amount: Schema.Finite,
  id: Schema.String,
  payee: Schema.String,
});

// Functions other workers serve. These ids stand in for whatever the engine has.
export const submitted = defineFunction({
  description: "Takes an expense someone submitted.",
  id: "forms::expense",
  input: Expense,
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const chatAsk = defineFunction({
  description: "Puts a question to the person in chat, one per key.",
  id: "chat::ask",
  input: Schema.Struct({
    answerWith: Schema.String,
    body: Schema.optionalKey(Schema.String),
    key: Schema.String,
    options: Schema.Array(Schema.String),
    title: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const notify = defineFunction({
  description: "Tells the person something, once per key.",
  id: "chat::notify",
  input: Schema.Struct({ idempotencyKey: Schema.String, text: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const transfer = defineFunction({
  description: "Pays someone, once per key.",
  id: "bank::transfer",
  input: Schema.Struct({
    amount: Schema.Finite,
    idempotencyKey: Schema.String,
    to: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

// In iii's console, under the worker's configuration; a change applies on the next read.
export const settings = defineSettings({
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

export const expenses = defineFlow({
  // Names the functions (expenses::…) and the state scopes (flow.expenses…).
  id: "expenses",
  // The name of the worker that serves it.
  worker: "expenses",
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
        calls: [notify],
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
      calls: [transfer],
      run: (expense, { idempotencyKey }) =>
        call(transfer, {
          amount: expense.amount,
          idempotencyKey,
          to: expense.payee,
        }).pipe(Effect.as(goto("paid"))),
    },
    paid: "end",
    refused: "end",
  },
});

// The trigger: a function of this worker that observes the event and starts a record. An
// observer hands its target `{ input }`, the source's input; a delivery seen twice starts one.
export const onExpense = defineFunction({
  description: "Starts paying an expense that was submitted.",
  error: CallFailed,
  id: "expenses::on-expense",
  input: Schema.Struct({ input: Expense }),
  output: Schema.Struct({ started: Schema.Boolean }),
});
const onExpenseLive = implement(onExpense, ({ input }) =>
  expenses.start(input.id, input).pipe(
    Effect.map((started) => ({ started })),
    Effect.orDie
  )
);

/** The worker's functions. Its `main.ts`: `runMain(ExpensesLive.pipe(Layer.provide(layer({ … }))))`. */
export const ExpensesLive = serve(onExpenseLive).pipe(
  Layer.merge(
    Layer.effectDiscard(
      observe(submitted, onExpense, {
        id: "expenses::on-expense@forms::expense",
      })
    )
  ),
  Layer.provideMerge(expenses.layer),
  Layer.provide(settings.layer)
);
```

`flow.start(key, data)` is false when a record with that key exists or ended within `keepEnded`: an event delivered twice starts one record. `flow.startMany(set, items)` starts a set (see Sets). `flow.layer` must be provided to whatever calls `start`, and given what its stages need (here `settings.layer`).

**Services.** A stage's Effects may use `IIIWorker` (every `call`) and the services the flow's layer is given; see Limits.

## A flow on a schedule

Every morning the briefing is gathered, picked, written, read aloud and delivered: one record per morning, keyed by the fire's time. This is `examples/briefing.ts`, which `tests/examples.test.ts` runs end to end from a cron tick.

```ts
// A flow on a schedule: every morning, gather what the sources published, pick the best of it,
// write a briefing, read it aloud, and deliver it. One record per morning, keyed by the fire.
import { Clock, Cron, Effect, Layer, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFlow, goto } from "iii-effect-flow";

// Functions other workers serve. These ids stand in for whatever the engine has.
const Item = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  title: Schema.String,
  url: Schema.String,
});
export const recent = defineFunction({
  description: "What the sources published since a time.",
  id: "sources::recent",
  input: Schema.Struct({ since: Schema.String }),
  output: Schema.Struct({ items: Schema.Array(Item) }),
});
export const pick = defineFunction({
  description: "The ids of the items most worth reading.",
  id: "writer::pick",
  input: Schema.Struct({ count: Schema.Int, items: Schema.Array(Item) }),
  output: Schema.Struct({ ids: Schema.Array(Schema.String) }),
});
export const write = defineFunction({
  description: "A briefing written from the items.",
  id: "writer::write",
  input: Schema.Struct({ items: Schema.Array(Item) }),
  output: Schema.Struct({ text: Schema.String }),
});
export const speak = defineFunction({
  description: "The text read aloud; answers where the audio is.",
  id: "voice::speak",
  input: Schema.Struct({ idempotencyKey: Schema.String, text: Schema.String }),
  output: Schema.Struct({ audio: Schema.String }),
});
export const deliver = defineFunction({
  description: "Sends the briefing to the person.",
  id: "messages::send",
  input: Schema.Struct({
    audio: Schema.String,
    idempotencyKey: Schema.String,
    text: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

/** 06:30 in Chicago, daylight saving included. */
export const morning = Cron.parseUnsafe("30 6 * * *", "America/Chicago");
const DAY = 24 * 60 * 60 * 1000;
/** A morning not started this long after its time is skipped: a briefing at noon is no use. */
const LATE = 3 * 60 * 60 * 1000;

// Each stage keeps what it made in the record, so a retry or a restart starts from there. Keep
// big things (the audio) where they are made, and a reference to them here.
const Briefing = Schema.Struct({
  audio: Schema.optionalKey(Schema.String),
  fire: Schema.String,
  items: Schema.optionalKey(Schema.Array(Item)),
  picked: Schema.optionalKey(Schema.Array(Item)),
  text: Schema.optionalKey(Schema.String),
});

/** The latest morning, if it is late by less than `LATE`: what the catch-up starts. */
export const due = (now: number) => {
  const fire = Cron.prev(morning, now);
  return now - fire.getTime() < LATE ? fire.toISOString() : undefined;
};

export const briefing = defineFlow({
  id: "briefing",
  worker: "briefing",
  description: "Writes, reads aloud and delivers the morning briefing",
  data: Briefing,
  start: "gather",
  // The net under the schedule: a morning whose fire was missed, or whose start failed, starts
  // here within a minute, unless it is too late.
  catchUp: {
    every: "1 minute",
    poll: (cursor) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          const fire = due(now);
          return fire === undefined || fire === cursor
            ? { cursor: cursor ?? "", items: [] }
            : { cursor: fire, items: [{ data: { fire }, key: fire }] };
        })
      ),
  },
  stages: {
    gather: {
      label: "Gather what was published",
      next: ["pick", "nothing"],
      calls: [recent],
      run: ({ fire }) =>
        call(recent, {
          since: new Date(Date.parse(fire) - DAY).toISOString(),
        }).pipe(
          Effect.map(({ items }) =>
            items.length === 0 ? goto("nothing") : goto("pick", { items })
          )
        ),
    },
    pick: {
      label: "Pick the best",
      next: ["write"],
      calls: [pick],
      run: ({ items = [] }) =>
        call(pick, { count: 5, items }).pipe(
          Effect.map(({ ids }) =>
            goto("write", {
              picked: items.filter((item) => ids.includes(item.id)),
            })
          )
        ),
    },
    write: {
      label: "Write it",
      next: ["render"],
      calls: [write],
      run: ({ picked = [] }) =>
        call(write, { items: picked }).pipe(
          Effect.map(({ text }) => goto("render", { text }))
        ),
    },
    render: {
      label: "Read it aloud",
      next: ["deliver"],
      calls: [speak],
      timeout: "5 minutes",
      run: ({ text = "" }, { idempotencyKey }) =>
        call(speak, { idempotencyKey, text }).pipe(
          Effect.map(({ audio }) => goto("deliver", { audio }))
        ),
    },
    deliver: {
      label: "Deliver it",
      next: ["delivered"],
      calls: [deliver],
      run: ({ audio = "", text = "" }, { idempotencyKey }) =>
        call(deliver, { audio, idempotencyKey, text }).pipe(
          Effect.as(goto("delivered"))
        ),
    },
    delivered: "end",
    nothing: "end",
  },
});

// The schedule: the stock `cron` worker fires it, and the console lists it. Calling
// `briefing::morning` with `{}` starts one now.
export const job = schedule(
  {
    cron: morning,
    description: "Starts the morning briefing.",
    id: "briefing::morning",
  },
  ({ scheduled }) =>
    briefing
      .start(scheduled.toISOString(), { fire: scheduled.toISOString() })
      .pipe(Effect.asVoid, Effect.orDie)
);

/** The worker's functions. Its `main.ts`: `runMain(BriefingLive.pipe(Layer.provide(layer({ … }))))`. */
export const BriefingLive = job.layer.pipe(Layer.provideMerge(briefing.layer));
```

- **The stock `cron` worker fires it**, through `schedule` from `iii-effect-adapters`, so the job is listed in the console and a time in a zone keeps its hour across daylight saving. Calling `briefing::morning` with `{}` starts one now.
- **One record per fire.** A fire delivered twice, or a catch-up for a fire that already started, starts nothing: the key is the fire's time.
- **The catch-up is the net.** A fire nobody observed (the worker was down) or whose start failed is started by `catchUp` within a minute, unless it is later than `LATE`: a briefing at noon is no use. Something that must not come late at all, such as a wake-up song, also checks the time in its first stage (see [Time](#time-a-delayed-send-and-a-recurring-job)).
- **Each stage keeps what it made** in the record (`items`, `picked`, `text`, `audio`), so a retry or a restart carries on from the last stage that finished, and `<id>::get` shows it. Keep large things where they are made and a reference here.
- **Each outside call that changes something takes `idempotencyKey`**, the same on every try of a stage: read aloud twice after a failure, it is delivered once.

## Stages

| Kind | Declare | What happens |
| --- | --- | --- |
| Work | `{ label, next, run, concurrency?, attempts?, backoff?, timeout?, onFail?, gate?, calls? }` | `run(data, context)` runs in the background as a call to the flow's own function `<id>::<stage>`, at most `concurrency` (10) at once across every record of this process (each copy of the worker has its own); a try holds its place where it runs, for as long as it runs. A failure, or a try longer than `timeout` (10 minutes), is tried again after `backoff` (1 second), doubling, at its time; after `attempts` (3) tries the record moves to `onFail`, or stays marked failed. A try cut off by a crash counts; one whose call to a function it names in `calls` found no worker serving it (the worker is restarting) never ran, does not count, and is tried again until it is served, at most 30 seconds apart. A function missing further down the chain is an ordinary failure. One whose function ran and could not write its answer (`answer_unwritten`) is not tried again, since that would run it a second time, unless `calls` names it and its contract is `readOnly`: the record gives up at once. That holds only while `run` fails with that `CallFailed` itself: one turned into a defect (`Effect.orDie`) or into a failure of the stage's own is tried again like any other, and so is a call whose answer this worker could not read (`invalid_output`), though the function ran. `gate`, asked before each try, parks the record when false, or when it fails; a sweep or `releaseOn` reopens it when true. `calls` names the functions `run` calls, for the picture and the Apps page; it is not enforced |
| Ask | `{ label, next, ask, answer, remind? }` | `ask(data)` gives `{ title, body?, options }`, handed to the flow's `askWith` under the key `<id>/<key>/<visit>` and answered through `<id>::answer` (see Questions to a person). `answer(data, { choice, text? })` says where to go; a `choice` that is not one of the `options` moves nothing. `remind: { after, run, timeout?, delivery? }` runs `after` the question if nobody answered; the question stays open. `delivery: "at-least-once"` (the default) sends it again, with the same key, after a failure or a crash, 30 seconds later; `"at-most-once"` marks it sent before it goes, for a notice that keeps no keys, so it is never sent twice and may be lost. A call to a function it names in `remind.calls` that found no worker serving it never ran, and is tried again a second later either way. One whose function ran and could not write its answer is taken as sent. `timeout` (2 minutes) bounds one sending |
| Wait | `{ label, to, next?, until }` | `until(data, enteredAt)` gives a `Date` (or an Effect of one). At that time the record moves to `to`; a timer does it, and a sweep if the process was down. `next` names where `flow.moveTo` may take it before then, the stage itself included (a reschedule) |
| End | `"end"` | The record is moved to the ended scope and kept for `keepEnded` (30 days) |

**The declaration as data.** `<id>::get` also carries the declaration on its metadata, as `flow` (`FlowPicture` from `iii-effect-flow/picture`): the start, and each stage's kind, label, next stages and calls. Whatever lists the engine's functions can draw the flow from it without a call; the [`apps`](https://github.com/JustYannicc/iii-workers/tree/main/workers/apps) worker does.

`run` and `answer` return `goto("<stage>", { …fields to change })`. A stage name that does not exist fails the typecheck. A move to a stage the stage's `next` (or `onFail`) does not name, or a patch with a field the data does not have or of the wrong type, is refused at run time: the record gives up at once, since trying again cannot help. Stages may not be named `answer`, `get`, `list`, `release`, `sweep` or `tick`: those are the flow's own functions.

`context` carries `key`, `visit` (one more on every move), `attempt`, and `idempotencyKey`: `<id>/<key>/<stage>/<visit>`, the same on every try of one visit and different on the next visit to the same stage. Pass it to every outside write that takes one.

### What a work stage's code must be

A lease keeps two copies of a flow from running the same try's code at once **while both processes keep running**: a try that cannot renew stops itself a third of `leaseFor` before another copy may take its lease. Two things still let a try's effects meet another copy's. A process that does not run for longer than that third (a busy event loop, a long garbage collection, a suspended machine) cannot stop itself in time. And stopping interrupts the code in this process only: its finalizers and any uninterruptible part (an `acquireUseRelease`'s release, say) run to their end however long they take, and a call it already handed to another worker, a promise it started, or a fiber it forked detached or into a longer-lived scope, runs to its end, possibly while the next copy makes the same call. No lease can prevent either; two things make them harmless:

- **The flow's own record is fenced.** Each write a try makes (taking its lease, renewing it, its result, its move, giving the lease up) is a compare-and-set of the whole record through the state worker that also checks the lease is still its own, so a stalled try's writes are refused once another copy holds the lease.
- **What the code does outside the record is not fenced by the flow,** so make it safe to run twice. Pass `context.idempotencyKey` to every call that takes one, so a second run of the same try takes effect once. Or have the callee refuse a write older than one it has seen, using `context.visit` and `context.attempt` as the fencing token: a try that takes over a lease has a strictly higher `(visit, attempt)` than the one it replaced, and one that follows a try which was not counted (a call nobody served, a try that never started) has the same; it is never lower than one before it. A call that is neither may happen twice.

A lease's `until` is written by its holder from its own wall clock (`Clock.currentTimeMillis`), and another copy reads it against its own, so the machines' clocks must agree to well within a third of `leaseFor`. A clock that steps does harm in one direction each: the holder's clock stepping back, or a taker's stepping forward, by more than that third acts like a stall of that length; the other way round only stops a try early or delays a takeover. Gradual NTP correction is far too small to matter.

## Questions to a person

iii has no stock place where a question from a worker waits for a person. `approval-gate`'s pending list holds only calls the harness held for an agent (each has a session, a turn and a call), a worker cannot add to it, and its answer is allow or deny, not one of several options or typed text. So a flow with ask stages names how a question reaches the person: `askWith: (question) => Effect`, given `{ key, title, body?, options, answerWith }`. Point it at what the deployment has (a chat bridge such as the stock `slack` or `telegram-bot` workers, mail, a page of your own), and have the answer call `answerWith` (`<id>::answer`) with `{ key, choice, text? }`. A question is handed over again with the same `key` after a crash: what reaches the person should keep one per key. The same goes for an `askWith` that failed, one whose function ran and could not write its answer included: the next sweep hands the question over again. `defineFlow` refuses ask stages without `askWith`.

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

A job on a schedule is the stock `cron` worker's: see [A flow on a schedule](#a-flow-on-a-schedule). A job that only calls one function needs no flow: `schedule` alone does it.

**A time that moves.** A wait stage's `until` is read again on every sweep, so a time it reads from a setting (a wake-up time the person changes in the console) applies within `sweep` (30 seconds). A daily cue at such a time is a schedule that starts one record a day, a wait stage until the setting's time, and work stages that make the calls (play on the speakers, say a line). Its first work stage compares the time with the cue's and moves to an end stage when it is late, since a retry or a restart can make it late as well as a missed fire.

## Sets

`set: { label, done, timeout? }` and `flow.startMany(set, items)`, which a flow without `set` refuses. The set's row is written first with every member and its data, then the members; a start cut off halfway is finished by calling `startMany` again or by a sweep 10 seconds later, and a set never closes on the part written. `done(set, members, { idempotencyKey })` runs once every member has ended or given up (`failed: true`), claimed by one call at a time. It runs at least once: after a crash in it, or a failure (tried again after a pause that doubles), it runs again with the same key, which is how it takes effect once. A closed set's members, ended or given up, are deleted with the set after `keepEnded`.

## Missed events

An observer misses what arrives while its worker or the engine is down. Three things close that on iii:

1. **A queue in front.** The source enqueues each event on a named queue (`iii-effect-adapters/queue`) instead of only calling a function; the queue holds it until a consumer is back. Needs the source to do it.
2. **The source's own cursor.** If the source can list what happened since a point (a mailbox's history, an API's `since`), give the flow `catchUp: { every?, poll }`: `poll(cursor)` returns `{ items, cursor }`, the flow starts each item (a key already started starts nothing) and keeps the cursor in `state`. It runs when the layer starts and every `every` (5 minutes) on a sweep. The trigger and the catch-up may both see an item; the key makes that one record.
3. **A saved schedule for timed work**: iii's `cron::schedules::create` with `missed: "run_once"` calls its target once for the fires it missed.

## The guard

Every try of a work stage is a call to the flow's own function `<id>::<stage>`, and every answer a call to `<id>::answer`, both served with `serve`. When the worker provides `guard()` from `iii-effect`, each of those calls asks the rules first, as every other served function does; without it nothing is asked.

## What a record goes through, and what survives what

Every change is a compare-and-set against the stage and visit the change was made for, so a late step (an old answer, a second copy, a crash's leftovers) changes nothing.

- **The worker is killed in a try.** The try's lease, renewed every third of `leaseFor` while it runs, runs out within `leaseFor` (30 seconds); the next sweep or timer tries again, and the cut-off try counted. Another live copy of the worker leaves a renewed lease alone.
- **The lease cannot be renewed** (this copy's `state` or engine away). The try, reminder or set close is stopped, with a warning on its wide event, while a third of `leaseFor` is still left, so another copy that takes it over once the lease runs out never runs its code beside this one's. Stopping interrupts the code in this process; its finalizers and any uninterruptible part still run to their end, and a call it already handed to another worker, a promise it started, or a fiber it forked detached, finishes on its own (see [What a work stage's code must be](#what-a-work-stages-code-must-be)). That stop is a time read off the clock before every step, not a count of renewals: a slow start (a slow `gate`) or a slow renewal does not carry the work past it. The work stops at that time, late only by as much as the timer marking it fires late: lateness under that third eats into the margin, more is a stall of this process, bounded as below. A try, reminder or set close whose start left it less than that third is not run, and is not counted as a try: a reminder is tried again after half a minute, a set close at the first sweep at least a second later, and after five such in a row on one visit a work stage's record gives up, saying `leaseFor` is too short for how long its state worker takes to write a lease. A renewal that finds the lease another copy's stops the work at once; that happens only once a limit below was already passed, so it shortens the time the two run together rather than preventing it.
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
| `flush` | true | As `iii-effect-workflow`: claims the flow’s live, ended, sets and metadata scopes on first use and persists each swap in its own scope. Keep the worker name and flush on once claimed |
| `retryStateFor` | 1 minute | How long one `state` call retries |
| `catchUp` | none | See Missed events |

## Limits

- **No question with fields.** Typed text arrives as `text`.
- **A removed stage strands its records.** `get` and `list` show them as `stranded`; keep the stage until they have moved on.
- **One flow per flushing worker was tried.** Two flows with `flush` in one worker share one private function prefix; not tried.
- **A sweep reads every moving record.** Ended records move to their own scope and expire after `keepEnded`. With flush on, state 0.23.5 retains deleted keys as nulls in the live, ended and sets scopes. Lists skip these values after reading them, so reads and writes cost more as history grows. Prefer 0.24.2, which removes deleted keys and clears old nulls on claim or at startup.
- **A start can meet an end.** A record started with the key of one ending at that very moment exists for an instant before the start sees the end and removes it; another process's sweep could try it in that instant, with its key.
- **A timeout does not reach the callee.** A try cut off by its `timeout`, or stopped because its lease could not be renewed, stops here; the call it was making may still finish at the function it called, and the next try can overlap it there. Give a stage a `timeout` longer than the timeouts of the calls it makes, and pass `idempotencyKey` to every call that changes something.
- **Contention is reported, not hidden.** A change to a record or a set's row that loses its compare-and-set 16 times in a row is given up with a warning on the wide event; the next sweep, timer or call looks again.
- **A stage that cannot be interrupted outlives its lease.** Stopping a try whose lease could not be renewed waits for its code to stop; code that ignores interruption (a busy loop, a blocking call) keeps running past the lease, and another copy may start the same try meanwhile. Keep stages' code interruptible: Effect calls are.
- **The move after a try is guarded, not leased.** A try's move is written only while the record still names its lease, but the lease is not renewed between the end of the work and that write: a slow write can find the lease run out and another copy's try under way, and is then refused.
- **Questions are handed over inline.** A sweep hands each record's unasked question to `askWith` one after another, each bounded by `leaseFor`; a slow `askWith` over many records makes the sweep long. Keep `askWith` quick: hand the question over, and let the answer come back on its own.
- **A member that gave up is looked at on every sweep.** A set's member that gave up with no `onFail` stays in the moving scope, and each sweep reads its set's row to see whether it was counted. A record that gave up and belongs to no set stays moving, shown as `failed`, until something moves it or deletes it.
- **A lease compares clocks.** Another process's lease holds until its time, read on this process's clock; keep the machines' clocks in sync.
- **A paused process outlives its lease.** The stop a third of `leaseFor` before the lease runs out is a timer: a process that does not run for longer than that (its event loop busy, a long garbage collection, the machine suspended) cannot stop itself in time, and another copy may start the same try before it notices. Its writes are refused then, since they name a lease that is no longer its own; what its stage's code calls in the meantime is kept from running twice only by `idempotencyKey`.
- **Services.** TypeScript infers the services stages need from one source: provide several of your own as one layer.

## Tests

`pnpm --filter iii-effect-flow test` runs on `iii-effect`'s test layer with an in-memory state worker: `tests/flow.test.ts` (a mail through every stage, retries at their time, `migrate`, a refused move, a hold, concurrency, a crash mid-try, catch-up, a timer caught up when the connection comes back), `tests/timed.test.ts` (a send at its time, cancelled and rescheduled from outside, a recurring job keyed by its fire), `tests/examples.test.ts` (both examples above end to end, and that this README shows them as they are) and `tests/defects.test.ts` (each failure the package guards against, made to happen: ended records deleted after their time, a set's `done` once by key and never on part of a set, a lost count recounted, keys of their own on each visit, a lease a live copy respects and a dead one gives up, a try that cannot renew stopped before another copy may take it (also when its start was slow, and at once when another copy holds it), a leftover lease of this process freed, one bad record not stopping the sweep, a reminder sent again after a crash, the list). `live/restart.ts` runs a record and a set on a real engine across an engine restart, and deletes what it wrote. Its worker needs `cron` on the engine (`pnpm engine --with cron`); on Ctrl-C or SIGTERM it stops the worker it started, leaving the state keys it wrote. Every wait in the tests is on a condition, polled until it holds (`until` and `untilEffect` in `tests/harness.ts`); none is a fixed pause. The lease tests run on a `TestClock` the copies share (`virtualClock` in `tests/harness.ts`): time moves only when the test moves it, so a stall of the test's process cannot carry a try past the time it must stop.
