import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { runway } from "./contracts.ts";
import { forecast } from "./runway.ts";

export const runwayLive = implement(runway, ({ history, now, provider }) =>
  Effect.gen(function* simulate() {
    const log = yield* EvlogLogger;
    const { deficit, exhaustionAt, healthy, nextResetAt, paid, state, unit } =
      forecast(provider, history, now);
    log.set({ simulation: { samples: history.length, state } });
    return {
      deficit,
      exhaustionAt,
      healthy,
      nextResetAt,
      paid,
      provider,
      state,
      unit,
    };
  })
);
