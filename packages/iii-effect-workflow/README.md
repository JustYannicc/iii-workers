# iii-effect-workflow

Effect workflows (`effect/workflow`) that outlive the worker running them: a `WorkflowEngine` whose journal is iii's `state` worker and whose wakes come from a sweep, called on a cron tick or at a clock's deadline. Activities, `DurableClock.sleep`, `DurableDeferred`, compensation, child workflows and `interrupt` work as Effect documents them, with the differences listed under [Where it differs](#where-it-differs-from-effects-in-memory-engine).

## Status: what is proven, and how

Pre-1.0, like iii. Each guarantee below is in one of three states.

**Proven on a real engine** (iii 0.27.1 unless noted), by the scripts in `live/`:

- `live/order.ts`: a worker killed with `kill -9` during a durable sleep and again in the middle of an activity; the clock fires on the next process's first sweep, the cut activity runs again, the activity recorded before it does not, a deferred completed by a plain function call completes the run, a second start with the same payload joins the same execution, and every key it wrote is deleted.
- `live/order.ts --restart-engine`: the engine stopped and started while a run sleeps; the worker reconnects by itself and the run completes. Run only on a throwaway engine.
- `live/flush.ts` on iii 0.28.0 with file-backed `state` 0.23.5 and 0.24.2. An order parked in the public journal was approved with flush on. Both workers were killed immediately after the answer. The recorded approval survived and the order completed on restart.
- `live/measure.ts`: the cost of `flush` and of many execution scopes. Run only on a throwaway engine.

**Proven only in tests** (`pnpm --filter iii-effect-workflow test`, on `iii-effect`'s test layer and its in-memory state worker, no engine): a lost answer at every journal write; state outages shorter and longer than the retries; the stuck rule; wakes that race a parking run, a recording run or a resume; a result that cannot be recorded; a caller waiting while a completion lands; closing the layer while a caller waits or while `execute` is still starting; `interrupt` and `interruptUnsafe`; compensation; child workflows waking their parents; restarts as two layers over one in-memory state; and the number of state calls per step.

**Not done:**

- History is deleted only when the worker asks, one ended execution at a time (see [Limits](#limits)).
- `interruptUnsafe` of a parked run is a safe `interrupt`, not an immediate one.
- Activities are spans inside the invocation that ran them, not invocations of their own.
- An `Effect.log` inside a run after the function that started or woke it returned is dropped.
- Effect's own `WorkflowEngine` test file passes 42 of its 49 cases (7 skipped by design, listed under [Tests](#tests-and-live-proof)); it is run separately from `pnpm test`.

## Usage

```ts
import * as IIIWorkflow from "iii-effect-workflow";

const Approval = DurableDeferred.make("approval", { success: Schema.String });
const Order = Workflow.make("Order", {
  // A charge that fails ends the order with that failure.
  error: CallFailed,
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const OrderLive = Order.toLayer(({ id }) =>
  Effect.gen(function* order() {
    const receipt = yield* Activity.make({
      execute: call(chargeCard, {
        idempotencyKey: yield* Activity.idempotencyKey("charge"),
        orderId: id,
      }),
      error: CallFailed,
      name: "charge",
      success: Schema.String,
    });
    yield* DurableClock.sleep({ duration: "1 hour", name: "cool-off" });
    return `${id} (${receipt}) approved by ${yield* DurableDeferred.await(Approval)}`;
  })
);

// Two ordinary functions, with contracts of their own: one starts the workflow, one completes its deferred.
const startLive = implement(startOrder, (input) =>
  Order.execute(input, { discard: true }).pipe(
    Effect.map((executionId) => ({ executionId }))
  )
);
const approveLive = implement(approveOrder, ({ by, executionId }) =>
  DurableDeferred.succeed(Approval, {
    token: DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow: Order,
    }),
    value: by,
  }).pipe(Effect.as({ executionId }))
);

runMain(
  serve(startLive, approveLive).pipe(
    Layer.provide(OrderLive),
    Layer.provide(IIIWorkflow.layer({ worker: "shop" })),
    Layer.provide(
      layer({
        description: "Takes orders.",
        name: "shop",
        version: "1.0.0",
      })
    )
  )
);
```

`chargeCard`, `startOrder` and `approveOrder` are plain `defineFunction` contracts (`payments::charge`, `shop::start-order`, `shop::approve-order`); the activity's work is a call to another worker, whose result the journal keeps. `startOrder` and `approveOrder` are served here, so the console shows their typed input like any other function. A deferred is completed by calling a function; nothing else is exposed. Use the same `worker` name for the engine and the connection.

## How it works

The engine is Effect's `WorkflowEngine.makeUnsafe` over a journal of JSON objects. Each execution has a state scope of its own, read through the owning worker; a small attention scope holds what a sweep must look at. Every write is set-if-absent or compare-and-set against the value just read: the first write wins.

| Scope | Key | Value | Lifetime |
| --- | --- | --- | --- |
| `workflow.<worker>/<execution id>` | `exec` | `{ id, workflow, payload, result? }`, payload and result encoded with the workflow's schemas | until `History.forget` |
|  | `act/<activity>/<attempt>` | `{ exit }` | until `History.forget` |
|  | `def/<deferred>` | `{ exit }`; a sleep's deferred is `DurableClock/<name>` | until `History.forget` |
| `workflow.<worker>.pending` | `run/<id>` | `{ kind: "run", id, workflow, mode, failures?, error?, stuck? }`: a run is in flight or a wake is requested | until the run settles with nothing left to do |
|  | `clock/<id>/<name>` | `{ kind: "clock", id, name, workflow, deferredName, wakeUp }` | until it fired |
|  | `parent/<child>/<parent>` | `{ kind: "parent", child, parent, workflow }` | until the parent was woken |

An execution id is Effect's: 32 hex characters derived from the workflow's idempotency key.

A **run** is one pass of the workflow body from the top: the first start and every replay. Each `Activity`, `DurableClock.sleep` and `DurableDeferred.await` asks the journal first and gets the recorded result back, so a replay skips what already happened.

**Wakes.** A run row is written before anything that needs it: before a run starts and before a deferred's exit is recorded. A crash at any point leaves nothing, or a row the next sweep replays, with one exception: a crash (or a journal outage) between writing a new execution's `exec` record and its run row leaves an execution that nothing starts until `execute` is called for it again; the call that started it failed, so its caller knows. A wake that arrives while the run is in flight is queued and applied when the run settles; the decision to replay or park is one synchronous step, and a wake that comes after it waits until the parked run's row is deleted before writing its own. A completion recorded a second time keeps the first value.

**The sweep.** The engine registers one function, `<worker>::workflow::sweep`, and observes `cron::on-tick` with it (every 10 seconds by default). A sweep lists the attention scope once, fires every clock that is due and arms the others, replays every run row whose run is not in flight here (skipping stuck ones), and wakes the parents of completed children. Sweeps never overlap: one asked for while another runs makes the running one go round again. They never fail, and return `{ clocks, parents, runs, stuck }`, which is also on their wide event. Recovery after a restart is the first tick, nothing at startup: the engine routes the tick to the one worker that hosts the function. `pnpm call <worker>::workflow::sweep '{}'` sweeps at once.

**Clocks.** `DurableClock.sleep` writes its clock row (a replay keeps the first deadline) and arms an in-process timer. At the deadline the timer calls the worker's own sweep through the engine (`{ clock: "<id>/<name>" }`, 10-second timeout), which fires the clock. So every wake runs inside an invocation: the function that started the run or completed its deferred, or a sweep. If that call fails, the clock row stays and the next cron tick fires it. Every sleep is durable: `DurableClock.InMemoryThreshold` is zero, not Effect's default of 60 seconds.

**State outages.** Each journal call has a 10-second timeout per attempt and retries for up to a minute (capped backoff), so a call made while the connection is down fails and is retried instead of hanging. If it still fails inside a run, the run stops without a result: its run row stays and a later sweep replays it. An outage never becomes a workflow's failure. A call can also land and lose its answer (the connection drops, or the timeout fires first); its retry then finds the record it wrote, and after a retry a stored record equal to the one it sent counts as its own, so it is neither read as someone else's nor applied twice: an activity whose record landed does not run again, a deferred completion still wakes its run, and an interrupt still stops a run in flight (tests only). A first attempt that finds an equal record treats it as another writer's: a deferred completed twice with the same value (a webhook delivered twice) is a no-op the second time. Two equal writes racing while one of them is retried can still both count as the writer; that costs an extra wake, which replays from the journal. With flush on, a lost answer retries the same durable compare-and-set. A delete reads the row and compares it before clearing it. If the row changed, the journal reads again and retries up to 16 comparisons. After a lost reply it keeps the original comparison so a later wake survives. Outside a run (a function calling `execute`, `poll` or `DurableDeferred.succeed`) the failure is a defect of that function.

## What "exactly once" means here

A step's **result** is recorded once, and every replay sees that one result. A step's **code** runs at least once: again if the worker dies between running it and recording it, or if a completion preempts the run while the activity runs. Compensations and `Workflow.scope` finalizers also run at least once: they run before the execution's result is recorded, so if recording it fails (a state outage, or `result_not_saved`) the replay runs them again. Make side effects idempotent and pass `Activity.idempotencyKey(name)` to the outside system.

## Where it differs from Effect's in-memory engine

What Effect's own engine tests show when run against this engine:

- **`poll` while a run is in flight** returns the last recorded result (often the previous `Suspended`), as Effect's Cloudflare engine does; the in-memory engine returns none.
- **A defect with `Workflow.CaptureDefects` off** completes the execution with the defect, as the Cloudflare engine does; the in-memory engine leaves it for a `resume` to replay.
- **Closing the layer** interrupts runs and callers waiting on them but runs no compensation: the run rows stay and the next process replays them. A caller still starting an execution when the layer closes ends interrupted as well, wherever its start is, and the start makes no further journal call: what it wrote before is what a crash at that point leaves (see Wakes). The in-memory engine compensates, because it forgets everything.
- **`interruptUnsafe` of a suspended execution** is a safe `interrupt`: a completion that reaches the replay first lets the execution complete normally. Only a run in flight is cut short at once.

## What survives what (measured on iii 0.27.1)

The engine restart and the state worker kill were measured only on a throwaway engine of our own, a handful of times each; they are evidence, not a bound.

- **The worker is killed** (`kill -9`, `live/order.ts`). No recorded step was lost in any run. During a durable sleep, the clock fires on the next process's first sweep: 1.9 to 2.9 s after the deadline in every run measured, where the worker came back 1.5 s after it (its startup plus at most one sweep tick, which was 1 s in those runs). Mid-activity, the activity runs again on the first sweep and activities recorded before it do not (`charge` 1 run, `ship` 2 runs, every time).
- **The state worker is killed** (`kill -9`). State keeps writes in memory and saves each changed scope every 5 seconds. With `flush` (the default) every journal write is on disk before it is acknowledged. Without it, up to 5 seconds of acknowledged writes are lost: a lost activity record means the activity runs again, a lost clock gets a later deadline, and a lost **deferred completion** is silent: the function that completed it was told "done", and the workflow never hears. Measured twice: completed a deferred, killed state and the worker at once: without flush the approval was gone and the workflow stayed parked; with flush it was there and the workflow completed.
- **The engine restarts** (`live/order.ts --restart-engine`). Compose stops the state worker gracefully, which saves everything, and the worker reconnects by itself. A run parked on an 8 s sleep, engine stopped before the deadline and started 2 s after it; the clock's own sweep call, made while the engine was down, went through once the worker reconnected, and the run's next activity (1 s long) finished 4.8 to 10.7 s after the deadline in every run measured. An outage longer than the call's 10-second timeout leaves the clock to the first cron tick after the reconnect.

By design a sleep is late by the downtime plus at most one sweep interval and the run's own replay; the numbers above are what that came to.

## Options

| Option | Default |  |
| --- | --- | --- |
| `worker` | required | The worker's registry name: the sweep's id and the default scope. |
| `scope` | `workflow.<worker>` | Base of the journal's scopes: `<scope>/<execution id>` and `<scope>.pending`. |
| `sweep` | `"*/10 * * * * *"` | Cron expression of the sweep (UTC, seconds first), or `false` to call it yourself. |
| `inMemoryThreshold` | `0` | Sleeps at or below this are in-memory activities that restart from zero after a crash. |
| `retryJournalFor` | `1 minute` | How long a journal call retries before the step gives up. |
| `flush` | `true` | Have the state worker write to disk before each journal write is acknowledged. |
| `stuckAfter` | `10` | Runs in a row the journal cuts short before the sweep stops replaying that execution. |
| `journal` | `state` | Another journal, or a function that builds one. See [Another journal](#another-journal). |

**Why `flush` is on.** Without it, losing an acknowledged write is silent, and for a completed deferred it is final: the completer was told "done" and nothing will ever wake the workflow. One scope per execution keeps a flush small, so it stays on unless you opt out with `flush: false`. What it still costs:

- The worker claims each execution scope and the attention scope with `state::claim-namespace` on first use. The list of claims grows with the journal. A claim cannot be released. Read through the owning worker once claimed. Public `state::*` calls, including a journal with `flush: false`, cannot use that scope.
- The private compare-and-set carries the record and `durable: true` in one call. A retry that finds the record already there also persists its scope. A delete compares the stored value with the one read and swaps it to `null`. State 0.23.5 keeps nulls even for absent keys. The journal skips them, but the attention scope can grow with history and each sweep still reads them. State 0.24.2 removes the key and clears old nulls on claim or at startup.
- Use file-backed state. Version 0.23.5 writes all changed scopes without fsync. Version 0.24.2 syncs the named scope and directory. The journal requires a durable reply and rejects `volatile: true`. Older releases cannot report an in-memory adapter. Redis persistence depends on the server. The crash test covers process loss only.

**Upgrades and rollback.** Keep the same worker name and base scope. The worker claims existing scopes in place, with the same keys and JSON, and no longer uses the old `<scope>.flush` key. You can switch between the two state versions with this journal. Back up before upgrading the workflow package itself. An older workflow package that reads public scopes cannot read a claimed journal.

## Stuck runs

A **failed run** is a run that ended without recording a result because a journal call kept failing past `retryJournalFor`, inside the run or while recording its result, or because its result lost the compare-and-set on `exec` three times in a row (code `result_not_saved`, logged at error level: the stored record is not what this engine reads back). Each one adds 1 to `failures` on the run row and puts the call's code in `error`. A run that records a result starts the count again. At `stuckAfter` failed runs in a row the row gets `stuck: true`: sweeps skip it and count it under `stuck`, and the worker logs it once at error level. `Workflow.resume` and `Workflow.interrupt` write a clean row and replay it. A journal too far gone to take the count (the state worker down for everyone) counts nothing: that is an outage, not a stuck run. A completed deferred or a fired clock still starts a run of a stuck execution.

## Where a run shows up in the engine

A run's spans land in the trace of the invocation that started or woke it (the start function, the function that completed a deferred, or a sweep, which a clock's deadline calls as its own trace), under that invocation's span, even when they run seconds after it returned. An `Effect.log` in a run after that invocation returned goes nowhere: evlog drops it and prints `log.info() called after the wide event was emitted — Keys dropped: message` to the worker's output, without the message.

## Another journal

`layer({ journal })` takes a `Journal` or a function from `{ base, worker }` to an Effect that builds one; `flush` and `retryJournalFor` are then the journal's business. The engine stores only the records of `tables` (exported, with their codecs) at a `Slot` (`{ scope, key }`), and needs five operations:

- `get`: the record at a slot, or none.
- `create`: set-if-absent, atomic on one key; returns the record that was there first when it lost.
- `swap`: compare-and-set, atomic on one key; true when the stored record was the expected one.
- `remove`: delete one key.
- `list`: every record of one scope; the engine lists only the attention scope.

Every operation must read its own writes. A journal that retries must, after a retry and only then, treat a stored record equal to the one it sent as its own write: `create` answers none and `swap` answers true. Without it a retry whose first attempt landed reads its own write as someone else's; doing it on a first attempt makes a duplicate completion wake a run that is already working (the state journal does this; `tests/lost-answers*.test.ts` drop an answer at every write). Failures are `CallFailed` with a code of the journal's choosing (the code ends up in a stuck run's `error`).

A one-table SQL journal, **designed, not built** (the statements were tested on their own; the journal around them is not written):

| Operation | SQL, on `journal(key text primary key, value jsonb, version bigint)` with `key = scope || '\n' || key` | | --- | --- | | `get` | `SELECT value, version FROM journal WHERE key = $1` | | `create` | `INSERT INTO journal (key, value, version) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING RETURNING version`; no row back means it lost: `SELECT` the winner | | `swap` | `UPDATE journal SET value = $3, version = version + 1 WHERE key = $1 AND version = $2 RETURNING version`, comparing a version, not the value | | `remove` | `DELETE FROM journal WHERE key = $1 RETURNING version` | | `list` | `SELECT value FROM journal WHERE key >= $1 AND key < $2` with the scope's prefix and the prefix's upper bound: a key range, not `LIKE` |

One gap the design must close: `swap` receives the expected record, not a version. A SQL journal has to carry the version from the `get` or `create` that produced that record to the `swap` (a per-slot cache is not enough: two fibers read the same slot), or compare `value = $2::jsonb`, which is structural as `state` compares.

## Limits

- **History stays until the worker deletes it.** Each execution keeps a scope with its `exec` record plus one key per activity attempt and per deferred (sleeps included). State rewrites a whole scope when it changes. `History.use((history) => history.forget(executionId, { activities, clocks, deferreds }))`, a service `layer` provides, deletes the records of one execution that has ended and answers `gone`; it answers `not_ended`, deleting nothing, while the execution has not ended, is still being settled, or has a parent that was not told yet. The worker names the steps, since a private scope has no list of its keys. With a name left out that step's record and the execution's own stay, it is logged and the answer is `steps_left`: asking again with every name finishes it. `isRunning(executionId)` says whether a run is in flight or a sweep will start one. The execution's own record goes last, so a delete cut short is finished by asking again. Executing the same payload afterwards starts it anew. An emptied scope stays claimed: state has no release.
- **One owner.** Runs happen in the process that provides the layer. The engine allows one host per function id and one connection per worker name; two workers with different names have different journals. Complete deferreds through a function of the hosting worker: a completion written by another process can race the owner deleting a run row.
- **Activities are spans, not invocations.** A run is a `workflow <Name>` span with one child span per activity, inside the invocation that started or woke it. Making every activity an invocation of its own would take one registered function per activity, called by the engine, with its own retries and timeout.
- **Logs inside a run.** Put what a run learns into its activities' results or its journal, not `Effect.log`: see [Where a run shows up](#where-a-run-shows-up-in-the-engine). A run does not have a wide event of its own; `iii-effect`'s sessions could give it one, and this package does not use them yet.
- **What a workflow author must know.** Activity names are keys: two activities with the same name in one execution share one record, so names inside loops carry the index. Retry with `Activity.retry`, not `Effect.retry`: a plain retry re-reads the recorded failure. Code between steps re-runs on every replay.
- `Workflow.scope` resources and compensations live in memory; a replay in a new process rebuilds compensations from recorded results, but resources acquired by the dead process are never released.
- **A crash between a new execution's `exec` record and its run row** leaves an execution that nothing starts until `execute` is called for it again (see Wakes).
- **Memory grows with replays.** Each suspended run keeps its scope open until the execution completes, so a workflow that loops on durable sleeps holds one scope per pass.
- **Each completion lists the attention scope** to find the parents to wake: at 10,000 pending rows that is one `state::list` of 10.8 ms and 1.46 MB per completed execution (measured).
- **Rows of a workflow this worker no longer registers stay.** Sweeps skip run rows of unknown workflows, and a due clock of one becomes such a row; delete them by hand after removing or renaming a workflow.
- **The first sweep after a restart starts every pending run at once**, with no bound on how many run together.

## Tests and live proof

```sh
pnpm --filter iii-effect-workflow test    # no engine: iii-effect's test layer and its in-memory state
III_URL=<engine url> OTEL_ENABLED=false node packages/iii-effect-workflow/live/order.ts
```

`TEST_STATE_DELAY_MS=<n> pnpm --filter iii-effect-workflow test` delays every call the tests' worker sends by a random 0 to n milliseconds, so the engine's writes interleave in more orders than an idle machine shows.

`tests/effect-suite/suite.test.ts` is Effect's own `WorkflowEngine` test file (effect@4.2.0, unchanged in 4.2.1, MIT, copied with its licence; `tests/effect-suite/shim.ts` runs it on `@effect/vitest`'s `it` and `describe`) against this engine on the test layer. It is part of the package's `test`, so CI runs it in the shard that tests this package. Its cases were written for an engine that answers within a fixed number of fiber steps, and several of them fail when every journal call is made a few milliseconds slow; its state is in memory and answers at once, and `TEST_STATE_DELAY_MS` does not reach it. 42 of its 49 cases pass; 7 are skipped by name, each with its reason in the shim, because this engine differs by design: a defect with `CaptureDefects` off completes the execution (2 cases), a dying finalizer is recorded as a result rather than making `poll` die, closing the layer runs no compensation, `interruptUnsafe` of a suspended execution is a safe interrupt, suspended runs keep their scopes, and a clock's completion recorded before a replay waits on it preempts nothing. For the suite, `poll` answers none while a run is in flight, as the in-memory engine's does (see [Where it differs](#where-it-differs-from-effects-in-memory-engine)).

The live script runs on a scratch engine with cron (`pnpm engine --with cron`). It kills its own child worker, completes a deferred and checks how often each activity ran. With flush off it deletes its public keys. With `III_LIVE_ALLOW_RESIDUE=1` it leaves a private journal. With `--restart-engine` it also needs `III_LIVE_RESTARTABLE` equal to `III_URL` and shell commands in `III_LIVE_ENGINE_DOWN` and `III_LIVE_ENGINE_UP`. Use only a throwaway engine.

`live/flush.ts` kills the scratch state worker and leaves a journal. Set `III_LIVE_RESTARTABLE` to the scratch URL and `III_LIVE_ALLOW_RESIDUE=1`. With file-backed state 0.24.2 pass `--scoped` and use a long `save_interval_ms` (for example 600000). An unrelated write just before approval must disappear, proving the periodic save missed the window. Omit `--scoped` on 0.23.5 because its durable writes also save that control. `live/measure.ts` needs the same environment to measure the cost of a write.

## Files

| File | For |
| --- | --- |
| `src/index.ts` | `layer` and its options, `scopes`, `sweepFunction`, the exported journal types |
| `src/engine.ts` | The `WorkflowEngine.Encoded` methods |
| `src/runs.ts` | Starting a run, settling it, waking parents |
| `src/results.ts` | Recording a run's result; a result that cannot be recorded is a failed run |
| `src/failures.ts` | Counting failed runs on the run row, and the stuck rule |
| `src/wakes.ts` | Completions, clocks, explicit wakes, journal outages inside a run |
| `src/inflight.ts` | What this process has in flight, and the decisions that must not interleave |
| `src/serving.ts` | The workflows served here; their callers end interrupted when the layer closes |
| `src/journal.ts`, `src/state-access.ts` | The journal, state accessors, scope claims, retries and durability |
| `src/records.ts` | Record schemas, tables, slots, codecs |
| `src/sweep.ts` | The sweep function, its cron observer, the clocks' timers |
