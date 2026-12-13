// Proof on the engine in III_URL: 20 messages enqueued before any consumer are all handled once it
// starts, and an always-failing one is retried, dead-lettered, and then discarded.
import { Effect, Exit, Layer, Predicate, Schema, Scope } from "effect";
import { call, defineFunction, layer } from "iii-effect";

import { defineQueue } from "../src/queue.ts";

// iii has no function that deletes a queue definition: every run leaves this one, under one name.
const NAME = "signalbox-live-queue";

if (process.env.III_LIVE_ALLOW_RESIDUE !== "1") {
  console.error(
    `Refusing to run: this leaves the queue definition "${NAME}" on the engine (iii cannot delete one; every run reuses it). Set III_LIVE_ALLOW_RESIDUE=1 to accept that.`
  );
  process.exit(2);
}

const failures: string[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  n: Schema.Int,
}) {}

const Message = Schema.Struct({
  fail: Schema.Boolean,
  n: Schema.Int,
  run: Schema.String,
});

const run = `${process.pid}-${Date.now()}`;
const MAX_RETRIES = 2;
const queue = defineQueue({
  config: { backoff_ms: 100, concurrency: 5, max_retries: MAX_RETRIES },
  description: "Live check of iii-effect-adapters/queue.",
  error: Refused,
  // One id on every run, so a message a crashed run left behind still finds a consumer.
  id: `${NAME}::handle`,
  name: NAME,
  payload: Message,
});

const DlqMessage = Schema.Struct({
  error: Schema.String,
  id: Schema.String,
  payload: Schema.Json,
  retries: Schema.Int,
});
const dlqMessages = defineFunction({
  description: "The dead-lettered messages of a queue.",
  id: "engine::queue::dlq_messages",
  input: Schema.Struct({ limit: Schema.Int, topic: Schema.String }),
  output: Schema.Array(DlqMessage),
});
const discardMessage = defineFunction({
  description: "Discard one dead-lettered message.",
  id: "iii::queue::discard_message",
  input: Schema.Struct({ message_id: Schema.String, queue: Schema.String }),
  output: Schema.Struct({
    message_id: Schema.String,
    queue: Schema.String,
    redriven: Schema.Int,
  }),
});
const topicStats = defineFunction({
  description: "Depth and counts of a queue.",
  id: "engine::queue::topic_stats",
  input: Schema.Struct({ topic: Schema.String }),
  output: Schema.Struct({
    delivered: Schema.Int,
    depth: Schema.Int,
    dlq_depth: Schema.Int,
    failed: Schema.Int,
  }),
});

// The DLQ keeps the whole delivery; ours carry this run's id in their data.
const isOurs = (entry: typeof DlqMessage.Type) =>
  Predicate.hasProperty(entry.payload, "data") &&
  Predicate.hasProperty(entry.payload.data, "run") &&
  entry.payload.data.run === run;

const deliveries = new Map<number, number>();

const ourDeadLetters = call(dlqMessages, { limit: 1000, topic: NAME }).pipe(
  Effect.map((entries) => entries.filter(isOurs))
);

const main = Effect.gen(function* liveQueue() {
  yield* queue.define;
  const receipts = yield* Effect.forEach(
    Array.from({ length: 21 }, (_, n) => n),
    (n) => queue.enqueue({ fail: n === 0, n, run }),
    { concurrency: 5 }
    // With tracing on, the deliveries join this span's trace.
  ).pipe(Effect.withSpan("enqueue live messages"));
  check(
    "21 messages enqueued with no consumer running",
    receipts.length === 21
  );
  yield* Effect.sleep("1 second");
  check("nothing delivered without a consumer", deliveries.size === 0);

  const consumer = yield* Scope.make();
  yield* Layer.buildWithScope(
    queue.consume((message) =>
      Effect.gen(function* handle() {
        // A message an earlier, crashed run left behind is taken and dropped.
        if (message.run === run) {
          deliveries.set(message.n, (deliveries.get(message.n) ?? 0) + 1);
        }
        if (message.run === run && message.fail) {
          return yield* new Refused({ n: message.n });
        }
      })
    ),
    consumer
  );
  console.log("consumer started");

  yield* ourDeadLetters.pipe(
    Effect.delay("200 millis"),
    Effect.repeat({
      until: (dead) =>
        dead.length > 0 &&
        Array.from({ length: 20 }, (_, i) => i + 1).every((n) =>
          deliveries.has(n)
        ),
    }),
    Effect.timeout("20 seconds"),
    Effect.ignore
  );
  const handled = [...deliveries.keys()]
    .filter((n) => n > 0)
    .toSorted((a, b) => a - b);
  console.log(
    `deliveries: ${handled.map((n) => `${n}:${deliveries.get(n)}`).join(" ")}`
  );
  check("all 20 handled", handled.length === 20);
  check(
    `the failing message was delivered 1 + ${MAX_RETRIES} times`,
    deliveries.get(0) === 1 + MAX_RETRIES,
    `${deliveries.get(0) ?? 0} deliveries`
  );

  const dead = yield* ourDeadLetters;
  for (const entry of dead) {
    console.log(
      `dead letter ${entry.id}: error=${JSON.stringify(entry.error)} retries=${entry.retries} payload=${JSON.stringify(entry.payload)}`
    );
  }
  check("the failing message is in the dead-letter queue", dead.length === 1);
  for (const entry of dead) {
    const discarded = yield* call(discardMessage, {
      message_id: entry.id,
      queue: NAME,
    });
    console.log(`discarded: ${JSON.stringify(discarded)}`);
  }
  const remaining = yield* ourDeadLetters;
  check("discarded from the dead-letter queue", remaining.length === 0);
  const stats = yield* call(topicStats, { topic: NAME });
  console.log(`topic_stats ${JSON.stringify(stats)}`);
  yield* Scope.close(consumer, Exit.void);
});

const exit = await Effect.runPromiseExit(
  main.pipe(
    Effect.provide(
      layer({
        description: "Live check of iii-effect-adapters/queue.",
        name: `signalbox-live-queue-${process.pid}`,
        version: "0.0.0-live",
      })
    )
  )
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  `left on the engine: the queue definition "${NAME}" (iii cannot delete it)${
    failures.length === 0
      ? ""
      : `, and maybe this run's dead letter (data.run ${run}): engine::queue::dlq_messages, iii::queue::discard_message`
  }`
);
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
