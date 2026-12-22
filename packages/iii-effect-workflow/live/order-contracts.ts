// The functions of the live proof's order worker, shared by the worker and the driver that
// calls them through the engine.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

const Order = Schema.Struct({
  coolOffSeconds: Schema.Finite,
  id: Schema.String,
  shipSeconds: Schema.Finite,
});

const Execution = Schema.Struct({ executionId: Schema.String });

/** The order worker's functions, named after the worker. */
export const orderFunctions = (worker: string) => ({
  approve: defineFunction({
    description:
      "Approve an order: completes the workflow's `approval` deferred.",
    id: `${worker}::order::approve`,
    input: Schema.Struct({ by: Schema.String, executionId: Schema.String }),
    output: Execution,
  }),
  journal: defineFunction({
    description:
      "Read the recorded approval and clock through the order worker.",
    id: `${worker}::order::journal`,
    input: Execution,
    output: Schema.Struct({
      approved: Schema.Boolean,
      wakeUp: Schema.optionalKey(Schema.Finite),
    }),
  }),
  start: defineFunction({
    description:
      "Start the order workflow; the same id joins the same execution.",
    id: `${worker}::order::start`,
    input: Order,
    output: Execution,
  }),
  status: defineFunction({
    description: "The recorded result of an order workflow.",
    id: `${worker}::order::status`,
    input: Execution,
    output: Schema.Struct({
      result: Schema.optionalKey(Schema.String),
      state: Schema.Literals(["none", "suspended", "complete", "failed"]),
    }),
  }),
});
