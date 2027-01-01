// The event: a backend hands the hub one message that arrived, changed or went away, and the hub
// raises messages::on-message for it through the engine. The backend is whoever the engine says
// called (`messages-<backend>`), never what the call claims, so one backend cannot speak for
// another. Nothing is swallowed: an event the engine did not take fails the call, and the backend,
// which keeps what it raised in iii's state, hands it over again (see the events rule in
// workers/watching/README.md).
//
// While the history is off (MESSAGES_DATABASE unset), the hub raises the event and keeps nothing:
// no row, no gap. While it is on, before it raises, the hub keeps the change in its store: a new
// or edited message is fetched once from its backend (`get`) and stored, a deleted one loses its
// content in the store. While the history is away (its tables not made yet, or the database not
// answering), the event is raised all the same and the chat gets a gap in iii's state (gaps.ts),
// which the backfill reads again once the store is back; a gap that cannot be kept, and a store
// that refuses the row itself, fail the delivery as not raised (`not_stored`, landed no), so the
// backend hands it over again. A backend that answers its own message as not there or not
// supported has it raised unstored, since asking again would answer the same. One that cannot reach
// the message's network just now leaves a gap too: the event does not wait for that network.
import { Clock, Effect } from "effect";
import { implement, knownCaller, raise } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import { ask } from "./backends.ts";
import * as c from "./contracts.ts";
import { recordGap } from "./gaps.ts";
import {
  historyIsOn,
  isHistoryAway,
  stored,
  whenUsable,
} from "./history-state.ts";
import { tag } from "./ids.ts";
import {
  BACKEND_NAME,
  BackendUnavailable,
  NotRaised,
  NotSupported,
  Refused,
} from "./model.ts";
import type { MessageEvent } from "./model.ts";
import { learnChat } from "./networks.ts";
import { note } from "./route.ts";
import { forget, keepMessages } from "./store.ts";

const BACKEND_WORKER = new RegExp(`^messages-(${BACKEND_NAME})$`, "u");

/** Codes with which the engine says the event never reached anyone. */
const REFUSED_BY_ENGINE = new Set(["function_not_found", "FORBIDDEN"]);

/**
 * The backend the engine says is calling; a caller that is not one is refused. While the engine does
 * not say who called, nothing was raised and nothing kept, so the backend hands the event over again.
 */
const callingBackend = Effect.fnUntraced(function* naming(eventId: string) {
  const { name, recognition } = yield* knownCaller;
  if (recognition === "unanswered") {
    return yield* new NotRaised({
      code: "caller_unanswered",
      event_id: eventId,
      landed: "no",
      reason: "the engine did not say who called",
    });
  }
  const caller = recognition === "recognised" ? name : undefined;
  const backend =
    caller === undefined ? undefined : BACKEND_WORKER.exec(caller)?.[1];
  if (backend === undefined) {
    return yield* new Refused({
      backend: "messages",
      reason:
        caller === undefined
          ? "the engine named no calling worker, so no backend can be told apart: nothing was raised"
          : `only a backend (a worker named messages-<backend>) hands the hub events, and ${caller} is not one: nothing was raised`,
    });
  }
  return backend;
});

const notRaised = (eventId: string, failed: CallFailed) =>
  new NotRaised({
    code: failed.code,
    event_id: eventId,
    landed: REFUSED_BY_ENGINE.has(failed.code) ? "no" : "unknown",
    reason: failed.message,
  });

const notStored = (eventId: string, reason: string) =>
  new NotRaised({
    code: "not_stored",
    event_id: eventId,
    landed: "no",
    reason: `the hub could not keep the message before raising it: ${reason}`,
  });

/** What became of an event's change in the store. */
type Kept = "stored" | "unstored" | "gap" | "history_off";

/**
 * Keeps what an event says changed. Answers whether the store has it now, or must read it again
 * once its network answers (`unreached`); fails when asking again may go better.
 */
const store = (
  backend: string,
  native: { chat: string },
  event: MessageEvent
) =>
  Effect.gen(function* storing() {
    if (event.kind === "deleted") {
      yield* stored(forget(backend, event.chat, event.message_id));
      return "stored" as const;
    }
    // Nothing is asked of the backend for a store that cannot take it.
    yield* whenUsable;
    const asked = yield* ask(backend, (b) => b.get, {
      chat: native.chat,
      message: event.message_id,
    }).pipe(Effect.result);
    if (asked._tag === "Failure") {
      const { failure } = asked;
      if (failure instanceof NotSupported || failure instanceof Refused) {
        return "unstored" as const;
      }
      if (failure instanceof BackendUnavailable) {
        return "unreached" as const;
      }
      return yield* notStored(event.event_id, failure.message);
    }
    yield* stored(
      keepMessages(backend, [tag(backend).message(asked.success.message)])
    );
    return "stored" as const;
  });

/** The time a gap reads again from: the message's own, or now when it has none that reads. */
const gapFrom = (sentAt: string) =>
  Effect.gen(function* timing() {
    const parsed = Date.parse(sentAt);
    return Number.isNaN(parsed) ? yield* Clock.currentTimeMillis : parsed;
  });

/** Leaves a gap for the event's chat, which the backfill reads again. */
const leaveGap = (event: MessageEvent, why: string) =>
  Effect.gen(function* gapping() {
    const from = yield* gapFrom(event.sent_at);
    yield* recordGap(
      event.chat,
      from,
      event.kind === "deleted" ? event.message_id : undefined
    ).pipe(
      Effect.mapError((failed) =>
        notStored(
          event.event_id,
          `${why} and the gap could not be kept: ${failed.reason}`
        )
      )
    );
    return "gap" satisfies Kept;
  });

/** Keeps the change, or a gap for its chat while the history is away or its network is silent. */
const keep = (backend: string, native: { chat: string }, event: MessageEvent) =>
  store(backend, native, event).pipe(
    Effect.flatMap((kept) =>
      kept === "unreached"
        ? leaveGap(event, "the message could not be fetched")
        : Effect.succeed(kept)
    ),
    Effect.catchIf(isHistoryAway, () =>
      leaveGap(event, "the history is unavailable")
    ),
    Effect.mapError((failed) =>
      failed instanceof NotRaised
        ? failed
        : notStored(event.event_id, failed.reason)
    )
  );

export const onMessageLive = implement(c.onMessage, (event) =>
  note({
    backend: event.backend,
    kind: event.kind,
    network: event.network,
  }).pipe(Effect.as(event))
);

export const deliverLive = implement(c.deliver, ({ event }) =>
  Effect.gen(function* delivering() {
    const backend = yield* callingBackend(event.event_id);
    const tagged = tag(backend).event(event);
    yield* note({ backend, kind: tagged.kind, network: tagged.network });
    if (tagged.network !== undefined) {
      yield* learnChat(tagged.chat, tagged.network);
    }
    const kept = (yield* historyIsOn)
      ? yield* keep(backend, event, tagged).pipe(
          Effect.tapError((failed) => note({ not_raised: failed.code }))
        )
      : ("history_off" satisfies Kept);
    yield* note({ kept });
    // Through the engine even though the hub hosts it: an answer then means the engine took the
    // event and hands it to observers itself, not that it sits in this process's buffer.
    yield* raise(c.onMessage, tagged).pipe(
      Effect.mapError((failed) => notRaised(tagged.event_id, failed)),
      Effect.tapError((failed) =>
        note({ landed: failed.landed, not_raised: failed.code })
      )
    );
    return { event_id: tagged.event_id };
  })
);
