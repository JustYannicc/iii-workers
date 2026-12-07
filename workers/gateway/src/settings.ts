// What a person can change in iii while the worker runs. Every field has a default and a
// description; each call reads the current value.
import { Effect, Schema } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

const InstanceSettings = Schema.Struct({
  labels: Schema.Record(Schema.String, Schema.NonEmptyString)
    .annotate({
      description:
        "Names for accounts, by the index gateway::accounts::list reports, such as claude-work. An account without one is called <kind>-<first 6 of index>.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  managementKey: SecretRef.annotate({
    description:
      "The management key, by reference (secret://NAME): the proxy's remote-management key, or the admin key of a management front that forwards /v0/management/ with its own copy, such as CPA Manager Plus.",
  }),
  name: Schema.NonEmptyString.annotate({
    description:
      "What the instance is called in calls, events and errors. Callers name it; which proxy it is stays here.",
  }),
  url: Schema.String.check(
    Schema.isPattern(/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/u, {
      expected: "an http:// or https:// address",
    })
  ).annotate({
    description:
      "Where its management API is: the proxy's own address, or the management front's. /v0/management/ is added.",
  }),
});
export type Instance = typeof InstanceSettings.Type;

export const settings = defineSettings({
  description:
    "The CLIProxyAPI instances signalbox-gateway reads, and how long a read may take.",
  schema: Schema.Struct({
    instances: Schema.Array(InstanceSettings)
      .annotate({
        description:
          "The instances, the first one the default. Replacing or adding a proxy is a change here.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    requestSeconds: Schema.Finite.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        description:
          "How long one request to an instance may take before the read fails as unreachable.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  }),
});
