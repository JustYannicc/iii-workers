// A throwaway guarded worker for live/guard.ts: three functions that only say they ran, each
// stating its facts for the rules, and one unguarded health check. Every field has a default, so
// a delivery (a cron tick, a queue message, a web request) decodes too and is judged on it.
import { Effect, Layer } from "effect";
import {
  EvlogLogger,
  guard,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";

import { probePing, probePurge, probeRead, probeSend } from "./contracts.ts";

const says = (contract: typeof probeRead) =>
  implement(contract, ({ account }) =>
    Effect.gen(function* probeHandler() {
      const log = yield* EvlogLogger;
      const did = contract.id.replace("probe-rules::", "");
      log.set({ probe: { account, did } });
      return { account, did };
    })
  );

runMain(
  serve(
    says(probeRead),
    says(probeSend),
    says(probePurge),
    implement(probePing, ({ account }) =>
      Effect.succeed({ account, did: "ping" })
    )
  ).pipe(
    Layer.provide(guard()),
    Layer.provide(
      layer({
        description: "Throwaway guarded functions for the rules' live proof.",
        name: "signalbox-probe-rules",
        version: "0.0.0",
      })
    )
  )
);
