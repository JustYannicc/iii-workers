import { Effect } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  isObserved,
  raise,
  failureName,
} from "iii-effect";

import { BlankName, greet, greeted, shout, welcome } from "./contracts.ts";
import { settings } from "./settings.ts";

// Each handler puts what it learns on its invocation's wide event: the business key first (here
// the name), then what it decided. The package adds the function, worker, caller, trace,
// duration and outcome.
export const greetLive = implement(greet, ({ name }) =>
  Effect.gen(function* greetHandler() {
    const log = yield* EvlogLogger;
    log.set({ greeting: { name } });
    if (name.trim() === "") {
      return yield* new BlankName({ given: name });
    }
    const { greeting } = yield* settings.get;
    log.set({ greeting: { word: greeting } });
    // Tell observers, if there are any: `raise` sends it through the engine. The greeting stands
    // whether or not the event got out.
    const invocation = yield* CurrentInvocation;
    if (invocation !== undefined && (yield* isObserved(greeted))) {
      // Two calls can greet the same name with the same word.
      yield* raise(greeted, {
        event_id: invocation.invocationId,
        name,
        word: greeting,
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            log.set({ greeting: { event_failed: failureName(error) } });
          })
        )
      );
    }
    return { message: `${greeting}, ${name}` };
  })
);

// The event's own handler returns what it was called with: that is what observers receive.
export const greetedLive = implement(greeted, (event) => Effect.succeed(event));

export const welcomeLive = implement(welcome, ({ name }) =>
  Effect.gen(function* welcomeHandler() {
    const log = yield* EvlogLogger;
    log.set({ welcome: { name } });
    // BlankName and CallFailed are both in welcome's contract, so they pass straight on.
    const greeting = yield* call(greet, { name });
    log.set({ welcome: { greeted: true } });
    return { message: `${greeting.message}, welcome aboard` };
  })
);

export const shoutLive = implement(shout, ({ message }) =>
  Effect.gen(function* shoutHandler() {
    const log = yield* EvlogLogger;
    log.set({ shout: { length: message.length } });
    return { message: message.toUpperCase() };
  })
);
