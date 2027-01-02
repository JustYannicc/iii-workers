// What a person can change in iii while the worker runs. Every field has a default and a
// description; each call reads the current value.
import { Effect, Schema, SchemaGetter } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

import { BalanceSettings } from "./balance-settings.ts";
import { caps } from "./cap-settings.ts";
import { capacitySettings } from "./capacity-settings.ts";
import { NOT_FOR_CHAT } from "./not-for-chat.ts";
import {
  HistorySource,
  httpAddress,
  originOnly,
  historySettings,
} from "./usage/history-settings.ts";
import { Cover } from "./usage/source-contract.ts";

const InstanceSettings = Schema.Struct({
  history: Schema.optionalKey(
    HistorySource.annotate({
      title: "Usage history",
      description:
        "Configure CPA Manager Plus to import earlier requests from this proxy.",
    })
  ),
  labels: Schema.Record(Schema.String, Schema.NonEmptyString)
    .annotate({
      title: "Account names",
      description:
        "Give an account a name by its index or leave it unnamed to show the provider and part of the index.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  managementKey: SecretRef.annotate({
    title: "Management key",
    description:
      "Choose the credential the gateway uses to read and manage this proxy.",
  }),
  name: Schema.NonEmptyString.annotate({
    title: "Instance name",
    description:
      "This name identifies the proxy in requests, events and errors.",
  }),
  trafficUrl: Schema.optionalKey(
    httpAddress(
      "Traffic address",
      "Omit this setting to send model traffic to the management address without its path."
    ).check(originOnly)
  ),
  url: httpAddress(
    "Management address",
    "The gateway reads account details from this proxy or management panel."
  ),
});
export type Instance = typeof InstanceSettings.Type;

const GatewaySettings = Schema.Struct({
  ...historySettings,
  caps,
  balance: BalanceSettings.annotate({
    title: "Suggested traffic shares",
    description:
      "Choose how the gateway estimates each account’s share of new conversations.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  instances: Schema.Array(InstanceSettings)
    .annotate({
      title: "Proxy instances",
      description:
        "Add proxies and their key names in the server definition, with the default proxy first.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  connectSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 120, minimum: 1 })
  )
    .annotate({
      title: "Proxy connection timeout (seconds)",
      description:
        "The gateway stops trying to connect to the proxy after this long.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  listen: Schema.String.check(
    Schema.isPattern(/^(?:(?:\[[0-9a-f:.]+\]|[^\s:[\]]+):\d{1,5})?$/iu, {
      expected: "host:port, such as 127.0.0.1:8317, or empty",
    })
  )
    .annotate({
      title: "Listening address and port",
      description:
        "Use a loopback address to accept requests only from this machine.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("127.0.0.1:8317"))),
  streamIdleSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 3600, minimum: 1 })
  )
    .annotate({
      title: "Stream inactivity timeout (seconds)",
      description:
        "The gateway closes a stream if no data arrives for this long.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(120))),
  streamTotalMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 240, minimum: 1 })
  )
    .annotate({
      title: "Maximum stream duration (minutes)",
      description:
        "The gateway closes a stream after this long even if data is still arriving.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
  requestSeconds: Schema.Finite.check(
    Schema.isBetween({ maximum: 120, minimum: 1 })
  )
    .annotate({
      title: "Management request timeout (seconds)",
      description:
        "The gateway reports the proxy as unreachable if a request takes longer than this.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
  ...capacitySettings,
  // Optional, so that managed settings round-trip without it.
  dictationCleanup: Schema.optionalKey(
    Schema.Boolean.annotate({
      title: "Dictation clean-up",
      description:
        "Dictation apps that choose the model voice-cleanup get their text cleaned up by the Voice worker with its settings.",
      default: false,
    })
  ),
  // Optional for the same reason.
  readAloud: Schema.optionalKey(
    Schema.Boolean.annotate({
      title: "Reading aloud",
      description:
        "Apps with a client key can have texts read aloud by the Voice worker, which sends each text to the service of the voice chosen there.",
      default: false,
    })
  ),
  // Optional for the same reason.
  notForChat: Schema.optionalKey(
    Schema.Array(
      Schema.String.check(
        Schema.isPattern(/^\s*[^\s]{1,200}\s*$/u, {
          expected: "a model's name without spaces, with * for any text",
        })
      )
    )
      .check(Schema.isMaxLength(200))
      .annotate({
        title: "Models not for chatting",
        description:
          "Coding agents leave models with these names out of their model picker, with * standing for any text.",
        default: NOT_FOR_CHAT,
      })
  ),
  usageCovers: Schema.optionalKey(
    Schema.Array(Cover)
      .check(
        Schema.isMaxLength(50),
        Schema.makeFilter(
          (list: readonly (typeof Cover.Type)[]) => {
            const names = [
              list.map(({ provider }) => provider),
              list.flatMap(({ agents }) => agents),
            ];
            return names.every((all) => new Set(all).size === all.length);
          },
          { expected: "each provider and each agent once" }
        )
      )
      .annotate({
        title: "Agents on the Usage page",
        description:
          "Name the agents of iii that reach each provider through this proxy, so that iii’s Usage page counts their turns once.",
        default: [],
      })
  ),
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
    "See which proxies handle model requests and choose how to track usage across accounts.",
  requiredForUse: ["instances"],
  readOnlyFields: ["instances"],
  itemTitles: { caps: "label", instances: "name" },
  emptyWarnings: {
    listen:
      "Clearing this address stops the TCP listener. Coding agents using that address will lose access to their models.",
  },
  sections: [
    { title: "Proxies", fields: ["instances", "listen"] },
    { title: "Dictation", fields: ["dictationCleanup"] },
    { title: "Reading aloud", fields: ["readAloud"] },
    { title: "Model list", fields: ["notForChat"] },
    {
      title: "Usage history",
      fields: [
        "timeZone",
        "historyRetentionDays",
        "historyStaleMinutes",
        "historyPagePauseMs",
        "historyReconcileDays",
        "historyReconcileRequests",
        "historyMaxPageBytes",
        "historyMaxPagesPerSync",
        "historyMaxFileBytes",
        "usageCovers",
      ],
    },
    {
      title: "Capacity forecast",
      fields: [
        "weeklyReservePercent",
        "capacitySampleMinutes",
        "capacityPaceHours",
        "capacityWarningHours",
        "balance",
      ],
    },
    {
      title: "Limits and timeouts",
      fields: [
        "caps",
        "connectSeconds",
        "requestSeconds",
        "streamIdleSeconds",
        "streamTotalMinutes",
      ],
    },
  ],
  operator: [
    {
      env: "GATEWAY_UNIX_LISTEN",
      title: "Local socket",
      description:
        "The host can also accept model requests on a Unix socket it names.",
    },
    {
      env: "GATEWAY_INSTANCES",
      title: "Allowed destinations and keys",
      description:
        "The server decides which proxies may receive requests and keys.",
    },
    {
      env: "GATEWAY_BALANCE_RULES",
      title: "Additional balancing rules",
      description:
        "The host controls which extra functions may calculate traffic shares.",
    },
    {
      env: "GATEWAY_HISTORY_ID_KEY",
      title: "Usage history key",
      description:
        "The host keeps a stable key for identifying requests without storing their original identifiers.",
    },
    {
      env: "GATEWAY_HISTORY_ID_SECRET",
      title: "Usage history key secret",
      description:
        "The host can keep the usage history key in the secrets store instead. It stays on this machine and is never sent to a proxy.",
    },
    {
      env: "GATEWAY_HISTORY_CA_FILE",
      title: "Usage history certificate authority",
      description:
        "The host can name the one root certificate the usage history connection trusts. Model traffic keeps the usual roots.",
    },
    {
      env: "GATEWAY_DATA_DIR",
      title: "Custom history folder",
      description:
        "The host can choose a different folder for the local usage database.",
    },
    {
      env: "GATEWAY_PRICES_URL",
      title: "Custom price catalog",
      description:
        "The host chooses where the gateway may download model prices.",
    },
  ],
  schema: StoredSettings.pipe(
    Schema.decodeTo(Schema.toType(GatewaySettings), {
      decode: SchemaGetter.transformEffect(ignoreLegacyPricesUrl),
      encode: SchemaGetter.passthrough(),
    })
  ),
});

/** What reading the settings needs: the settings layer. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
