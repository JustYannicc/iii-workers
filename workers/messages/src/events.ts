// The event: a backend hands the hub one message that arrived, changed or went away, and the hub
// raises messages::on-message for it through the engine. The backend is whoever the engine says
// called (`messages-<backend>`), never what the call claims, so one backend cannot speak for
// another. Nothing is swallowed: an event the engine did not take fails the call, and the backend,
// which keeps what it raised in iii's state, hands it over again (see the events rule in
// workers/watching/README.md).
import { Effect } from "effect";
import { call, CurrentInvocation, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import * as c from "./contracts.ts";
import { tag } from "./ids.ts";
import { BACKEND_NAME, NotRaised, Refused } from "./model.ts";
import { note } from "./route.ts";

const BACKEND_WORKER = new RegExp(`^messages-(${BACKEND_NAME})$`, "u");

/** Codes with which the engine says the event never reached anyone. */
const REFUSED_BY_ENGINE = new Set(["function_not_found", "FORBIDDEN"]);

/** The backend the engine says is calling; a caller that is not one is refused. */
const callingBackend = Effect.gen(function* naming() {
  const caller = (yield* CurrentInvocation)?.caller?.worker;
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

export const onMessageLive = implement(c.onMessage, (event) =>
  note({
    backend: event.backend,
    kind: event.kind,
    network: event.network,
  }).pipe(Effect.as(event))
);

export const deliverLive = implement(c.deliver, ({ event }) =>
  Effect.gen(function* delivering() {
    const backend = yield* callingBackend;
    const tagged = tag(backend).event(event);
    yield* note({ backend, kind: tagged.kind, network: tagged.network });
    // Through the engine even though the hub hosts it: an answer then means the engine took the
    // event and hands it to observers itself, not that it sits in this process's buffer.
    yield* call(c.onMessage, tagged, { dispatch: "remote" }).pipe(
      Effect.mapError((failed) => notRaised(tagged.event_id, failed)),
      Effect.tapError((failed) =>
        note({ landed: failed.landed, not_raised: failed.code })
      )
    );
    return { event_id: tagged.event_id };
  })
);
