import { Effect, Schema } from "effect";

import { isModelRoute } from "./model-routes.ts";
import { isTimeZone } from "./usage/time-zone.ts";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const digestHelp =
  "Enter the 64 hexadecimal digits of the client key’s SHA-256 digest.";

const Cap = Schema.Struct({
  label: Schema.NonEmptyString.annotate({
    title: "Label",
    description: "Choose a name to identify this cap in settings.",
  }),
  sha256: Schema.String.annotate({ message: digestHelp })
    .check(Schema.isPattern(/^[a-fA-F0-9]{64}$/u, { message: digestHelp }))
    .annotate({ title: "Client key digest", description: digestHelp }),
  models: Schema.NonEmptyArray(Schema.NonEmptyString).annotate({
    title: "Allowed model IDs",
    description:
      "List the exact model IDs this key can request, including any reasoning suffix.",
  }),
  endpoints: Schema.NonEmptyArray(
    Schema.String.check(
      Schema.isPattern(/^\/[^?#\s]+$/u),
      Schema.makeFilter(isModelRoute, {
        expected:
          "a model route the front door relays, such as /v1/chat/completions",
      })
    )
  ).annotate({
    title: "Allowed endpoint paths",
    description:
      "List the exact paths for model requests without query strings, leaving out the automatic model list.",
  }),
  showPoolLimits: Schema.optionalKey(
    Schema.Boolean.annotate({
      title: "Pool limit access",
      description:
        "Let this key read pool usage, reset times and its own daily spending.",
    })
  ),
  period: Schema.Literal("day").annotate({
    title: "Period",
    description: "Limits reset each calendar day.",
  }),
  timeZone: Schema.String.annotate({
    title: "Reset time zone",
    description: "Choose the IANA time zone whose midnight starts a new day.",
  }).check(Schema.makeFilter(isTimeZone, { expected: "an IANA time zone" })),
  requests: Schema.optionalKey(
    count.annotate({
      title: "Daily request limit",
      description: "Stop relaying new requests after this many turns.",
    })
  ),
  tokens: Schema.optionalKey(
    count.annotate({
      title: "Daily token limit",
      description:
        "Stop after this many input and output tokens, including cached tokens.",
    })
  ),
  costUsd: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      title: "Estimated daily cost limit (USD)",
      description:
        "Stop when the estimated list price of completed turns reaches this amount.",
    })
  ),
}).check(
  Schema.makeFilter(
    ({ requests, tokens, costUsd }) =>
      requests !== undefined || tokens !== undefined || costUsd !== undefined,
    { message: "Set a request, token or estimated cost limit." }
  )
);

export type KeyCap = typeof Cap.Type;

export const caps = Schema.Array(Cap)
  .check(
    Schema.makeFilter(
      (entries) =>
        new Set(entries.map(({ sha256 }) => sha256.toLowerCase())).size ===
        entries.length,
      { message: "Use one cap per client key." }
    )
  )
  .annotate({
    title: "Daily client key caps",
    description:
      "Require model and endpoint lists and a daily request, token or estimated cost limit for each capped key.",
  })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed([])));
