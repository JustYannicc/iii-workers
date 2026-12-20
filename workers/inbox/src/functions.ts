import { Clock, Effect, Layer, Result } from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import {
  answer,
  ask,
  get,
  InboxError,
  list,
  raised,
  refresh,
  settled,
  take,
} from "./contracts.ts";
import { deliver } from "./delivery.ts";
import {
  claimOutcome,
  lapse,
  lookup,
  open,
  respond,
  visible,
} from "./questions.ts";
import { answerStock, stockItems } from "./stock.ts";
import { questions, receipts } from "./store.ts";

const stock = stockItems().pipe(Effect.result);
const listLive = implement(list, ({ includeClosed }) =>
  Effect.gen(function* pending() {
    const local = yield* questions;
    const native = yield* stock;
    const now = yield* Clock.currentTimeMillis;
    const items = local
      .map((item) => visible(item, now))
      .filter((item) => includeClosed === true || item.status === "open");
    if (Result.isSuccess(native)) {
      items.push(
        ...native.success.filter(
          (item) => includeClosed === true || item.status === "open"
        )
      );
    }
    (yield* EvlogLogger).set({
      inbox: { count: items.length, stockAvailable: Result.isSuccess(native) },
    });
    return {
      items: items.toSorted((a, b) => a.raisedAt - b.raisedAt),
      stockAvailable: Result.isSuccess(native),
    };
  })
);

const getLive = implement(get, ({ id }) =>
  Effect.gen(function* read() {
    return visible(yield* lookup(id), yield* Clock.currentTimeMillis);
  })
);

const answerLive = implement(answer, (input) =>
  input.id.startsWith("q-") ? respond(input) : answerStock(input)
);

export const reconcile = Effect.gen(function* reconcileItems() {
  const local = yield* questions;
  const now = yield* Clock.currentTimeMillis;
  const seen = yield* receipts;
  for (const item of local) {
    yield* deliver(yield* lapse(item, now), seen);
  }
  const native = yield* stock;
  if (Result.isSuccess(native)) {
    for (const item of native.success) {
      yield* deliver(item, seen);
    }
  }
  (yield* EvlogLogger).set({
    inbox: {
      questions: local.length,
      stockAvailable: Result.isSuccess(native),
    },
  });
});

const observer = "inbox-needs-you";
const refreshLive = implement(refresh, () =>
  Effect.gen(function* changed() {
    if ((yield* CurrentInvocation)?.observer === observer) {
      yield* reconcile;
    }
    return {};
  })
);

export const handlers = serve(
  implement(ask, open),
  listLive,
  getLive,
  answerLive,
  implement(take, ({ id }) => claimOutcome(id)),
  implement(raised, (event) => Effect.succeed(event)),
  implement(settled, (event) => Effect.succeed(event)),
  refreshLive
);

// Recover missed events and deadlines after downtime. Answers check the deadline independently.
export const sweep = schedule(
  {
    id: "inbox::sweep",
    description: "Expire questions and reconcile undelivered notifications.",
    cron: "* * * * *",
    error: InboxError,
  },
  () => reconcile
);

export const inbox = Layer.mergeAll(
  sweep.layer,
  Layer.effectDiscard(
    observe({ function_id: "harness::on-needs-you" }, refresh, {
      id: observer,
      max_in_flight: 1,
    })
  )
).pipe(Layer.provideMerge(handlers));
