import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { UsageView, UsageWindow } from "health-contract/usage";
import { implement } from "iii-effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { teamUsage } from "../contracts.ts";
import { passThrough } from "./panel-health.ts";

// Only the server needs the source id. Ledger's own contracts import its
// private reporting dependencies, which the ordinary Gateway cannot ship.
export const usageSource = defineFunction({
  description: "Read the pool's published usage from Ledger.",
  error: Schema.TaggedStruct("UsageUnavailable", {
    reason: Schema.Literal("unavailable"),
  }),
  id: "ledger::usage::report",
  input: UsageWindow,
  internal: true,
  output: UsageView,
  readOnly: true,
});

export const teamUsageLive = implement(teamUsage, ({ days }) =>
  passThrough(usageSource, { days }, UsageView).pipe(
    Effect.catchTag("CallFailed", ({ code, functionId }) =>
      Effect.fail(
        new CallFailed({
          code,
          functionId,
          message: "The pool's usage source did not answer",
        })
      )
    )
  )
);
