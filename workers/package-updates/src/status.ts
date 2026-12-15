import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { Report, status } from "./contracts.ts";

const decode = Schema.decodeUnknownOption(Report);

// Only this slot. A caller cannot select a state key or read the updater's logs.
export const statusLive = implement(status, () =>
  Effect.gen(function* readReport() {
    const data = yield* call(stateGet, {
      key: "packages",
      scope: "iii-update",
    });
    const report = Option.getOrNull(decode(data));
    const log = yield* EvlogLogger;
    log.set({
      updates: {
        available: report !== null,
        count: report?.packages.length ?? 0,
      },
    });
    return report;
  })
);
