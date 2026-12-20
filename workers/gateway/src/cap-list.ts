import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { capsList } from "./cap-contract.ts";
import { capSummary } from "./cap-state.ts";
import { settings } from "./settings.ts";

export const capsListLive = implement(capsList, () =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const { caps } = yield* settings.get;
    log.set({ gateway: { capCount: caps.length } });
    const entries = yield* Effect.all(
      caps.map((cap) =>
        capSummary(cap).pipe(
          Effect.map((summary) => ({ label: cap.label, ...summary }))
        )
      )
    );
    return { caps: entries };
  })
);
