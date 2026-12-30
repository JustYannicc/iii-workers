import { Clock, Effect, Layer } from "effect";
import {
  asUnit,
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
  saidOnce,
  sayingChanges,
  serve,
} from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import { authorize, reachOf } from "./access.ts";
import { deliverActions } from "./actions.ts";
import { ChatNotice } from "./chat-notice.ts";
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
import type { Item } from "./contracts.ts";
import { deliver } from "./delivery.ts";
import { noticesLive } from "./notices.ts";
import {
  decideLinkLive,
  deliverOutside,
  isFromOutside,
  onlyAtGate,
} from "./outside.ts";
import { patience } from "./patience.ts";
import {
  claimOutcome,
  lapse,
  owned,
  open,
  respond,
  visible,
} from "./questions.ts";
import { answerStock, stockItems } from "./stock.ts";
import { questions, receipts } from "./store.ts";
import { withdrawSettled } from "./withdraw.ts";

const noStock = {
  actions: [],
  chats: new Map<string, string>(),
  chatCards: new Set<string>(),
  items: [],
  stockAvailable: false,
  /** The harness's list was read, so that what is not on it is over. */
  isRead: false,
  unreadable: 0,
};
const stock = stockItems().pipe(
  Effect.map((read) => ({ ...read, isRead: true })),
  sayingChanges("inbox reading the harness index", { say: "kind" }),
  Effect.orElseSucceed(() => noStock)
);
const listLive = implement(list, ({ includeClosed, scope }) =>
  Effect.gen(function* pending() {
    const all = scope === "all";
    const caller = all ? undefined : yield* authorize("owners");
    const reach = all ? yield* reachOf("readers") : "everything";
    // Saved questions are not even read for a caller they are not for.
    const local = reach === "everything" ? yield* questions : [];
    const native = all ? yield* stock : noStock;
    const now = yield* Clock.currentTimeMillis;
    const items = local
      .filter((item) => all || item.asker === caller)
      .map((item) => visible(item, now));
    const gate = all
      ? yield* onlyAtGate(native.items)
      : { isWhole: true, items: [] };
    items.push(...native.items, ...gate.items);
    const stockAvailable = native.stockAvailable && gate.isWhole;
    const selected =
      includeClosed === true
        ? items
        : items.filter((item) => item.status === "open");
    (yield* EvlogLogger).set({
      inbox: {
        count: selected.length,
        reach: all ? reach : "own",
        stockAvailable,
        unreadable: native.unreadable,
      },
    });
    return {
      items: selected.toSorted((a, b) => a.raisedAt - b.raisedAt),
      stockAvailable,
      ...(reach === "chats" && { onlyChats: true }),
    };
  })
);

const getLive = implement(get, ({ id }) =>
  Effect.gen(function* read() {
    return visible(yield* owned(id), yield* Clock.currentTimeMillis);
  })
);

const answerLive = implement(answer, (input) =>
  Effect.gen(function* answerQuestion() {
    const reach = yield* reachOf("answerers");
    if (!input.id.startsWith("q-")) {
      return yield* answerStock(input);
    }
    if (reach === "chats") {
      return yield* new InboxError({ reason: "forbidden" });
    }
    return yield* respond(input);
  })
);

export const reconcile = Effect.gen(function* reconcileItems() {
  const local = yield* questions;
  const now = yield* Clock.currentTimeMillis;
  const seen = yield* receipts;
  const current: Item[] = [];
  for (const item of local) {
    const latest = yield* lapse(item, now);
    current.push(latest);
    yield* deliver(latest, seen);
  }
  const native = yield* stock;
  const chatsTell = yield* ChatNotice;
  const actions = new Set(native.actions.map((action) => action.id));
  for (const item of native.items) {
    if (
      !(
        isFromOutside(item) ||
        actions.has(item.id) ||
        (chatsTell && native.chatCards.has(item.id))
      )
    ) {
      yield* deliver(item, seen, undefined, native.chats.get(item.id));
    }
  }
  yield* deliverActions(native.actions, seen, {
    isTold: !chatsTell,
    isWhole: native.isRead && native.unreadable === 0,
  });
  // Last, since a slow gate must hold up nothing that waits in a chat.
  yield* deliverOutside(native.items);
  yield* withdrawSettled(current, seen);
  (yield* EvlogLogger).set({
    inbox: {
      questions: local.length,
      stockAvailable: native.stockAvailable,
      unreadable: native.unreadable,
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
  noticesLive,
  decideLinkLive,
  implement(take, ({ id }) => claimOutcome(id)),
  implement(raised, (event) => Effect.succeed(event)),
  implement(settled, (event) => Effect.succeed(event)),
  refreshLive
).pipe(
  Layer.provideMerge(
    patience(
      reconcile.pipe(
        asUnit("inbox.look-again", {}),
        // The minute's sweep tries again.
        saidOnce("inbox looking at what has waited long enough"),
        Effect.asVoid
      )
    )
  )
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
