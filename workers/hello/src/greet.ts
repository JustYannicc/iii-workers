import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { BlankName, greet, welcome } from "./contracts.ts";

// Each handler adds its own fields to the invocation's wide event; the integration adds the
// function, worker, caller, trace, duration and outcome.
export const greetLive = implement(greet, ({ name }) =>
  Effect.gen(function* greetHandler() {
    const log = yield* EvlogLogger;
    log.set({ greeting: { name } });
    if (name.trim() === "") {
      return yield* new BlankName({ given: name });
    }
    return { message: `Hello, ${name}` };
  })
);

export const welcomeLive = implement(welcome, ({ name }) =>
  Effect.gen(function* welcomeHandler() {
    const log = yield* EvlogLogger;
    const greeting = yield* call(greet, { name }).pipe(
      Effect.catchTag("CallFailed", Effect.die)
    );
    log.set({ welcome: { greeted: true } });
    return { message: `${greeting.message}, welcome aboard` };
  })
);
