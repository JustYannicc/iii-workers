// A stand-in for Connect's one function web-sessions calls, for the proof on a real engine:
// every account of the stand-in site is known, and its secret is created empty on first ask,
// as Connect creates it. It runs under its own name, never as connect.
import { Effect, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";

import { UnknownService, webSession } from "../../src/connect-contracts.ts";

const NAME = "connect-stand-in";
const consumers = [NAME, "web-sessions"];

const compareAndSet = defineFunction({
  description:
    "Replace a vault secret if its value matches expected; null expects absence.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

const session = implement(webSession, ({ account, site }) =>
  site === "stand-in"
    ? call(compareAndSet, {
        consumers,
        expected: null,
        name: `connect.web.${site}.${account}`,
        value: "{}",
      }).pipe(
        Effect.orDie,
        Effect.as({
          consumers,
          secret: `secret://connect.web.${site}.${account}`,
        })
      )
    : Effect.fail(new UnknownService({ known: ["stand-in"], service: site }))
);

runMain(
  serve(session).pipe(
    Layer.provide(
      layer({ description: "Connect's stand-in", name: NAME, version: "0.0.0" })
    )
  )
);
