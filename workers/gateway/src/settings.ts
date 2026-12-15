// What a person can change in iii while the worker runs. Every field has a default and a
// description; each call reads the current value.
import { Effect, Schema, SchemaGetter } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

import { BalanceSettings } from "./balance-settings.ts";
import { capacitySettings } from "./capacity-settings.ts";
import {
  HistorySource,
  HttpOrigin,
  HttpUrl,
  historySettings,
} from "./usage/history-settings.ts";

const InstanceSettings = Schema.Struct({
  history: Schema.optionalKey(HistorySource),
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
  trafficUrl: Schema.optionalKey(
    HttpOrigin.annotate({
      description:
        "The proxy's traffic origin, as allowed by GATEWAY_INSTANCES. Defaults to the origin of url.",
    })
  ),
  url: HttpUrl.annotate({
    description:
      "Where its management API is: the proxy's own address, or the management front's. /v0/management/ is added.",
  }),
});
export type Instance = typeof InstanceSettings.Type;

const GatewaySettings = Schema.Struct({
  ...historySettings,
  balance: BalanceSettings.annotate({
    description:
      "The rule and settings for working out proposed shares across each vendor's accounts.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  instances: Schema.Array(InstanceSettings)
    .annotate({
      description:
        "The instances, the first one the default. Origins and secret names must be allowed by GATEWAY_INSTANCES.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  connectSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 120, minimum: 1 })
  )
    .annotate({
      description:
        "How long the front door waits for the proxy to accept a connection.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  listen: Schema.String.check(
    Schema.isPattern(/^(?:(?:\[[0-9a-f:.]+\]|[^\s:[\]]+):\d{1,5})?$/iu, {
      expected: "host:port, such as 127.0.0.1:8317, or empty",
    })
  )
    .annotate({
      description:
        "Where the front door listens, host:port. Loopback keeps it to this machine; bind another address to reach it from elsewhere. Empty turns the front door off.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("127.0.0.1:8317"))),
  streamIdleSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 3600, minimum: 1 })
  )
    .annotate({
      description:
        "How long an answer may be silent before the front door cuts it.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(120))),
  streamTotalMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 240, minimum: 1 })
  )
    .annotate({ description: "The longest one answer may stream." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  requestSeconds: Schema.Finite.check(
    Schema.isBetween({ maximum: 120, minimum: 1 })
  )
    .annotate({
      description:
        "How long one request to an instance may take before the read fails as unreachable.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  ...capacitySettings,
});

const StoredSettings = Schema.StructWithRest(GatewaySettings, [
  Schema.Record(Schema.String, Schema.Unknown),
]);
let notedLegacyPricesUrl = false;
const ignoreLegacyPricesUrl = (value: typeof StoredSettings.Type) =>
  Effect.gen(function* ignoreLegacyPriceSetting() {
    if (!notedLegacyPricesUrl && Object.hasOwn(value, "historyPricesUrl")) {
      notedLegacyPricesUrl = true;
      yield* Effect.logWarning(
        "Ignored stored historyPricesUrl. Set GATEWAY_PRICES_URL in the gateway environment to override the catalogue."
      );
    }
    return value;
  });

export const settings = defineSettings({
  description:
    "The CLIProxyAPI instances gateway reads and relays to, where its front door listens, the limits on both, and the proposed shares of new conversations across accounts.",
  schema: StoredSettings.pipe(
    Schema.decodeTo(Schema.toType(GatewaySettings), {
      decode: SchemaGetter.transformEffect(ignoreLegacyPricesUrl),
      encode: SchemaGetter.passthrough(),
    })
  ),
});

/** What reading the settings needs: the settings layer. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
