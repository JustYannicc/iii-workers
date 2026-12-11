import type { Area } from "../types.ts";

const CONFIG_LIVE = "packages/iii-effect-adapters/live/config.ts";
const CONFIG_TEST = "packages/iii-effect-adapters/tests/config.test.ts";
const MAP_CONFIG_TEST =
  "packages/iii-effect-adapters/tests/map-settings-config.test.ts";
const MAP_LAYER_TEST =
  "packages/iii-effect-adapters/tests/map-settings-layer.test.ts";
// `live/config.ts` leaves a configuration entry, which iii cannot delete.
const ON_A_SCRATCH_ENGINE =
  "The engine run was on a scratch engine of the same version: the script leaves a configuration entry, which iii cannot delete, so it was not run on the engine the workers run on.";

export const area: Area = {
  title: "Settings and secrets",
  rows: [
    {
      id: "a-worker-s-own-settings",
      capability: "A worker's own settings (`defineSettings`)",
      onIii:
        "One configuration entry with a schema, checked when saved, read with `settings.get`, with changes as `settings.changes`.",
      backedBy:
        "`configuration::ensure`, `configuration::get`, `configuration::on-updated`",
      adapter: "none: `iii-effect` itself",
      status: "works",
      evidence: {
        engine: [CONFIG_LIVE],
        test: ["packages/iii-effect/tests/settings.test.ts"],
        source: ["packages/iii-effect/src/settings.ts"],
        note: ON_A_SCRATCH_ENGINE,
      },
    },
    {
      id: "config-string-config-int-config-nested",
      capability:
        "`Config.String`, `Config.Int`, `Config.nested`, `Config.schema(…, path)` with a `Schema.Struct`, `Config.Array`, `Config.Record`, `Config.Boolean`, `Config.Literals`",
      onIii:
        "A read-only view of the same entry, so code that takes a `Config`, a library's included, reads the worker's settings: scalars, nested objects, arrays and records, at the paths of the settings' JSON form.",
      backedBy: "the settings above",
      adapter: "`iii-effect-adapters/config` `layer(settings)`",
      status: "adapter",
      evidence: {
        engine: [CONFIG_LIVE],
        test: [CONFIG_TEST, MAP_CONFIG_TEST],
        note: ON_A_SCRATCH_ENGINE,
      },
    },
    {
      id: "a-setting-changed-while-the-worker",
      capability: "A setting changed while the worker runs",
      onIii:
        "A `Config` read in a handler sees the new value on its next read.",
      backedBy: "`configuration::on-updated`",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        engine: [CONFIG_LIVE],
        test: [CONFIG_TEST, MAP_LAYER_TEST],
        note: `${ON_A_SCRATCH_ENGINE} The tests change the setting through stand-ins for the configuration worker.`,
      },
    },
    {
      id: "config-withdefault-the-environment-as-fallback",
      capability: "`Config.withDefault`, the environment as fallback",
      onIii:
        "A key the settings do not declare falls through to the worker's environment under the name it was read by, then to its `withDefault`. A declared key always has a value, so its `withDefault` never applies.",
      backedBy: "nothing: in-process",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        engine: [CONFIG_LIVE],
        test: [CONFIG_TEST, MAP_CONFIG_TEST],
        note: ON_A_SCRATCH_ENGINE,
      },
    },
    {
      id: "configprovider-constantcase-on-the-environment-side",
      capability: "`ConfigProvider.constantCase` on the environment side",
      onIii:
        "On the provider behind the view, an undeclared `retryCount` reads `RETRY_COUNT` and a declared `holdMinutes` still comes from the settings. Over the whole provider it renames the path the view is asked, so the view misses the setting and `HOLD_MINUTES` answers.",
      backedBy: "nothing: in-process",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        test: [MAP_CONFIG_TEST],
        source: ["effect/src/ConfigProvider.ts"],
      },
    },
    {
      id: "configprovider-combinators-behind-the-settings-view",
      capability: "`ConfigProvider.fromEnv`, `fromUnknown`, `orElse`, `nested`",
      onIii:
        "Behind the view, as the provider `layer(settings)` puts itself in front of, a chain of them answers only the keys the settings do not declare. `nested` over the whole provider prefixes the path the view is asked too, so every setting goes missing.",
      backedBy: "nothing: in-process",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        test: [MAP_CONFIG_TEST],
        source: ["effect/src/ConfigProvider.ts"],
      },
    },
    {
      id: "config-duration-from-a-setting",
      capability: "`Config.Duration` on a setting",
      onIii:
        'Reads a field declared as text (`Schema.String`, `Schema.DurationFromString`), such as `"5 seconds"`. A field of milliseconds (`Schema.Int`) fails to decode, and a `Schema.Duration` field holds the tagged JSON form, not text.',
      backedBy: "the settings above",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        test: [MAP_CONFIG_TEST],
        source: ["effect/src/Config.ts", "packages/iii-effect/src/contract.ts"],
      },
    },
    {
      id: "config-redacted-on-a-field-that",
      capability:
        '`Config.Redacted("apiKey")` on a field that holds `secret://NAME`',
      onIii:
        "The view resolves the reference on every read and returns a `Redacted`. On a field not declared `SecretRef` it wraps the text as written.",
      backedBy: "`secrets::resolve`",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        engine: [CONFIG_LIVE],
        test: [CONFIG_TEST, MAP_CONFIG_TEST],
        note: ON_A_SCRATCH_ENGINE,
      },
    },
    {
      id: "a-secret-that-does-not-resolve",
      capability: "A secret that does not resolve",
      onIii:
        "The read fails with a `SourceError` naming the reference and the code, and neither `withDefault` nor the environment hides it.",
      backedBy: "`secrets::resolve`",
      adapter: "`iii-effect-adapters/config`",
      status: "adapter",
      evidence: {
        engine: [CONFIG_LIVE],
        test: [CONFIG_TEST],
        note: ON_A_SCRATCH_ENGINE,
      },
    },
    {
      id: "a-layer-that-reads-config-once",
      capability:
        "A layer that reads `Config` once (`layerConfig` of `@effect/ai-*`, `effect/sql`)",
      onIii:
        "Effect reads the value when the layer is built, so it keeps the first value. Built through a `LayerRef` that `settings.changes` refreshes, it is rebuilt with each new value; a borrow already open keeps the old one.",
      backedBy: "`configuration::on-updated`, through `settings.changes`",
      adapter: "none",
      status: "works",
      evidence: {
        test: [MAP_LAYER_TEST],
        source: ["effect/src/LayerRef.ts"],
        unverified:
          "Not run against a real `layerConfig` on an engine; the test's client reads `Config` the way `layerConfig` does.",
      },
    },
    {
      id: "redacted-from-a-reference",
      capability: "`Redacted` from a reference (`resolveSecret`, `SecretRef`)",
      onIii:
        "One call as this worker, nothing cached, printed as `<redacted:secret://NAME>`.",
      backedBy: "`secrets::resolve`",
      adapter: "`iii-effect-adapters/secrets` `resolveSecret(ref)`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/secrets.ts"],
        test: ["packages/iii-effect-adapters/tests/secrets.test.ts"],
      },
    },
    {
      id: "redacted-in-logs-spans-and-wide",
      capability: "`Redacted` in logs, spans and wide events",
      onIii:
        'It prints as `<redacted>`, or `<redacted:label>` when it has a label, in a log line and as a span attribute. Put on the wide event with evlog\'s `set`, it arrives as `{}`, or `{ "label": … }` when it has a label.',
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/map-observability.ts",
          "packages/iii-effect-adapters/live/secrets.ts",
        ],
        test: [
          "packages/iii-effect-adapters/tests/map-observability-logs.test.ts",
          "packages/iii-effect-adapters/tests/secrets.test.ts",
          CONFIG_TEST,
        ],
      },
    },
    {
      id: "writing-a-setting",
      capability: "Writing a setting",
      onIii:
        "`ConfigProvider` only loads, so a worker changes a setting by calling `configuration::set`. iii has no `configuration::delete`.",
      backedBy: "`configuration::set`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: [CONFIG_LIVE],
        source: ["effect/src/ConfigProvider.ts"],
        note: `${ON_A_SCRATCH_ENGINE} iii's configuration functions are the same in 0.27.1 and on its main branch (0.28.0-rc.4).`,
      },
    },
  ],
};
