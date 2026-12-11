import type { Area } from "../types.ts";

const adapters = "packages/iii-effect-adapters";

export const area: Area = {
  title: "Scheduling, queues and streams",
  rows: [
    {
      id: "schedule-inside-one-invocation-effect-retry",
      capability:
        "`Schedule` inside one invocation: `Effect.retry`, `Effect.repeat`, `Schedule.exponential`, `Schedule.spaced`",
      onIii:
        "An in-memory policy that dies with the invocation. The caller gets the last failure, the invocation's one wide event covers every attempt, and the next call starts the policy from its first step.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        test: [`${adapters}/tests/map-scheduling-in-process.test.ts`],
        source: ["effect/src/Schedule.ts"],
        note: "Five attempts on `TestClock`, one wide event per call with `outcome: failure`",
      },
    },
    {
      id: "cron-schedule-cron-run-by-the",
      capability: "`Cron`, `Schedule.cron` run by the engine",
      onIii:
        "A served function observing `cron::on-tick`. Each fire is an invocation with its own wide event, and a call with `{}` runs it now.",
      backedBy:
        "`cron::on-tick`, `engine::observers::list`, `state::compare-and-set` (with `claim`)",
      adapter:
        "`iii-effect-adapters/schedule` `schedule({ id, cron, description }, run)`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/schedule.ts`],
        test: [`${adapters}/tests/schedule.test.ts`],
      },
    },
    {
      id: "a-cron-with-a-time-zone",
      capability: "A `Cron` with a time zone",
      onIii:
        "iii's cron is UTC only, so the job observes a wider UTC expression and skips the ticks Effect's own `Cron` would not fire.",
      backedBy: "`cron::on-tick`",
      adapter: "`iii-effect-adapters/schedule`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/schedule.ts`],
        test: [`${adapters}/tests/schedule.test.ts`],
        unverified:
          "a zoned fire on an engine: the live run shows the wider expression accepted, and no zoned fire fell inside it",
      },
    },
    {
      id: "schedule-spaced-schedule-fixed-as-repetition",
      capability: "`Schedule.spaced`, `Schedule.fixed` as repetition",
      onIii:
        "An interval that divides a minute, an hour or a day becomes a cron expression. 90 s or 7 h is refused with the reason.",
      backedBy: "`cron::on-tick`",
      adapter: "`iii-effect-adapters/schedule` `cronForInterval(duration)`",
      status: "adapter",
      evidence: { test: [`${adapters}/tests/schedule.test.ts`] },
    },
    {
      id: "a-schedule-that-resumes-after-a",
      capability: "A `Schedule` that resumes after a restart",
      onIii:
        "A `Schedule` keeps its step in memory and saves nothing: cut off by a stop, it starts from its first step in the next process. Resuming one needs that state saved and a timer the engine does not have, and the two together are a workflow engine. Use a cron job or a workflow.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [`${adapters}/tests/map-scheduling-in-process.test.ts`],
        source: ["effect/src/Schedule.ts"],
        note: "Read in iii's cron worker 0.22.4: no state on disk, missed fires skipped",
      },
    },
    {
      id: "effect-sleep-clock-across-a-restart",
      capability: "`Effect.sleep`, `Clock` across a restart",
      onIii:
        "Process memory. A worker stopped mid-sleep answers its caller `CallFailed{interrupted}`, and the next process never wakes the sleep. The engine has no timer function, so a wait that must survive is a `DurableClock.sleep`.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [`${adapters}/tests/map-scheduling-in-process.test.ts`],
        source: ["effect/src/Clock.ts"],
        note: "Read in iii's workers at their current main: `cron`, `queue` and `workflow` offer no timer, and `harness::on-timer` is armed in memory",
      },
    },
    {
      id: "a-one-shot-timer-outside-a",
      capability: "A one-shot timer outside a workflow",
      onIii:
        "A deadline record in `state`, flushed before it answers, and a sweep every second that calls the target. The same record-and-sweep runs today inside workflows as `DurableClock.sleep`.",
      backedBy:
        "`state::compare-and-set`, `<worker>::state::compare-and-set` with `durable: true`, `cron::on-tick`",
      adapter: "a timer worker",
      status: "designed",
      evidence: {
        engine: ["packages/iii-effect-workflow/live/order.ts"],
        test: ["packages/iii-effect-workflow/tests/clocks.test.ts"],
        unverified:
          "a timer outside a workflow: nothing in this repository builds one; the evidence is for the workflow's clocks, which use the same mechanism",
      },
    },
    {
      id: "a-durable-work-queue-across-workers",
      capability: "A durable work `Queue` across workers",
      onIii:
        "iii's named function queue: a message is stored before `enqueue` returns, held while no consumer runs, retried with backoff, then dead-lettered.",
      backedBy:
        "`queue::define`, `engine::queue::enqueue`, `engine::queue::dlq_messages`, `iii::queue::redrive`, `iii::queue::discard_message`",
      adapter:
        "`iii-effect-adapters/queue` `defineQueue({ name, id, payload, config })`",
      status: "adapter",
      evidence: {
        engine: [`${adapters}/live/queue.ts`],
        test: [`${adapters}/tests/queue.test.ts`],
        note: "The live script leaves a queue definition no function deletes, so it ran on a scratch engine",
      },
    },
    {
      id: "pubsub-across-workers-at-most-once",
      capability: "`PubSub` across workers, at most once",
      onIii:
        "An event: a private `<worker>::on-<thing>` function its worker calls and subscribers observe, as iii's stock events are (`email::on-new-mail`, `state::on-changed`). Each subscriber gets each event once, not in the order published; a failed delivery is not retried, and an event published while a subscriber is away never reaches it. `isObserved` says whether anyone listens, so the source skips work nobody receives.",
      backedBy: "`observe` on the event's function id; the SDK's `isObserved`",
      adapter:
        "`defineFunction({ private: true })`, `isObserved` from `iii-effect`",
      status: "works",
      evidence: {
        engine: [`${adapters}/live/map-pubsub.ts`],
        test: ["workers/greeter/tests/greet.test.ts"],
        note: "`workers/greeter` raises `greeter::on-greeted` this way. iii's `pubsub` worker (0.22.3) is deprecated in favour of this, and delivers at most once with no retention",
      },
    },
    {
      id: "service-changes-as-an-event",
      capability: "A service's changes as an event",
      onIii:
        "A poll behind the event, one request per tick from a cursor in `state`, only while observed, backing off on refusals: each change emitted at least once while observed, and kept for the first subscriber back while nobody observes.",
      backedBy:
        "`state::get`, `state::compare-and-set`, the SDK's `isObserved`",
      adapter:
        "`iii-effect-adapters/changes` `changes({ event, poll, every })`",
      status: "adapter",
      evidence: {
        engine: [
          "workers/todoist/live/task-events.ts",
          `${adapters}/live/private-events.ts`,
        ],
        test: [
          `${adapters}/tests/changes.test.ts`,
          `${adapters}/tests/changes-restarts.test.ts`,
        ],
        note: "The engine script runs `workers/todoist` on a scratch engine against a stand-in for the service, never an account",
      },
    },
    {
      id: "pubsub-across-workers-durable",
      capability: "`PubSub` across workers, durable",
      onIii:
        "A topic with one queue per subscriber, retried while the subscriber is there. A subscriber away for longer than the queue worker's `subscriber_retention_ms` (30 s by default) misses what is published after that.",
      backedBy: "`iii::durable::publish`, `queue::on-message`",
      adapter: "a topic form of `defineQueue`",
      status: "designed",
      evidence: {
        unverified:
          "Not run from this repository: a topic leaves queue state that no function deletes. The losses in the notes rest on a measurement on a scratch engine whose script is not in this repository",
        note: "Read in iii's queue worker 0.22.5 and 0.22.6: `subscriber_retention_ms` (default 30,000) decides how long an absent subscriber's queue keeps receiving, and a subscription's `delay_seconds` is parsed and never used",
      },
    },
    {
      id: "stream-across-the-engine",
      capability: "`Stream` across the engine",
      onIii:
        "An iii stream in a payload or a result, one JSON value per line, pulled as the reader reads. A stalled reader stops the writer once 9 to 38 MiB are in flight, none of it in the writer's memory.",
      backedBy: "the engine's stream channels, through the SDK",
      adapter:
        "`iii-effect-adapters/stream` `IIIStream`, `toIIIStream`, `fromIIIStream`",
      status: "adapter",
      evidence: {
        engine: [
          `${adapters}/live/stream.ts`,
          `${adapters}/live/map-stream-backpressure.ts`,
        ],
        test: [
          `${adapters}/tests/stream.test.ts`,
          `${adapters}/tests/map-stream-backpressure.test.ts`,
        ],
        source: [`${adapters}/src/stream.ts`],
      },
    },
  ],
};
