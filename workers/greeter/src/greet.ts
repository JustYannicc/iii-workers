import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { BlankName, greet, shout, welcome } from "./contracts.ts";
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
    return { message: `${greeting}, ${name}` };
  })
);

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
