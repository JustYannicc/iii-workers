// The live proof's functions, named after its worker so two runs never share one.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

export const liveFunctions = (worker: string) => ({
  /** A stand-in outside effect: writes one line per call to the counts file, once per key. */
  effect: defineFunction({
    description: "Live proof: an outside effect, once per key.",
    id: `${worker}::effect`,
    input: Schema.Struct({ key: Schema.String, what: Schema.String }),
    output: Schema.Struct({ repeat: Schema.Boolean }),
  }),
  /** Start one record that waits `waitMs`, then a set of three that do the same. */
  start: defineFunction({
    description: "Live proof: start a record and a set.",
    id: `${worker}::start`,
    input: Schema.Struct({ run: Schema.String, waitMs: Schema.Int }),
    output: Schema.Struct({ started: Schema.Int }),
  }),
});

export const flowId = (worker: string) =>
  `live${worker.replaceAll(/[^a-z0-9]/gu, "")}`;
