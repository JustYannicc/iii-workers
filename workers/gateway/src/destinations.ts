import { Context, Effect, Layer, Option, Schema } from "effect";

import { DestinationNotAllowed } from "./destination-error.ts";
import { HistoryIdSecretName } from "./environment.ts";
import type { Instance } from "./settings.ts";
import { HttpOrigin } from "./usage/history-settings.ts";

const KeyDestination = Schema.Struct({
  origin: HttpOrigin,
  secrets: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/u))
  ),
});
const InstanceDestinations = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      management: Schema.optionalKey(KeyDestination),
      history: Schema.optionalKey(KeyDestination),
      trafficOrigin: Schema.optionalKey(HttpOrigin),
    })
  )
);

export const decodeDestinations = (json: string) =>
  new Map(
    Object.entries(
      Option.getOrElse(
        Schema.decodeUnknownOption(InstanceDestinations)(json),
        () => ({})
      )
    )
  );

const PROBLEM_TEXT = {
  gateway_instances_invalid:
    "GATEWAY_INSTANCES did not decode: no instance may be sent a key or traffic",
  gateway_instances_missing:
    "GATEWAY_INSTANCES is not set: no instance may be sent a key or traffic",
} as const;

/** Unset or not decodable: every route stays refused, and the start says so once. */
export const destinationsProblem = (
  json: string | undefined
): keyof typeof PROBLEM_TEXT | null => {
  if (json === undefined) {
    return "gateway_instances_missing";
  }
  return Option.isNone(Schema.decodeUnknownOption(InstanceDestinations)(json))
    ? "gateway_instances_invalid"
    : null;
};

/** At start, one warning with a code when GATEWAY_INSTANCES is unset or does not decode; never its value. */
export const destinationsCheckLayer = Layer.effectDiscard(
  Effect.suspend(() => {
    const code = destinationsProblem(process.env.GATEWAY_INSTANCES);
    return code === null
      ? Effect.void
      : Effect.logWarning(PROBLEM_TEXT[code]).pipe(
          Effect.annotateLogs({ code })
        );
  })
);

export type Destinations = ReadonlyMap<
  string,
  (typeof InstanceDestinations.Type)[string]
>;

export const AllowedDestinations = Context.Reference<Destinations>(
  "gateway/AllowedDestinations",
  {
    defaultValue: () =>
      decodeDestinations(process.env.GATEWAY_INSTANCES ?? "{}"),
  }
);

export const findInstance = (
  instances: readonly Instance[],
  name: string | undefined
) =>
  name === undefined
    ? instances[0]
    : instances.find((instance) => instance.name === name);

const origin = (url: string) => URL.parse(url)?.origin;

const matchesOrigin = (url: string, allowed: string | undefined) =>
  allowed !== undefined && origin(allowed) === origin(url);

export const checkTrafficOrigin = (
  allowed: Destinations,
  instance: Instance
) => {
  const url = URL.parse(instance.trafficUrl ?? instance.url);
  if (
    url === null ||
    !matchesOrigin(url.href, allowed.get(instance.name)?.trafficOrigin)
  ) {
    return new DestinationNotAllowed({
      instance: instance.name,
      field: "trafficUrl",
    });
  }
  return url;
};

/** The history's address alone, for a key that no secret holds. */
export const requireHistoryOrigin = (instance: string, url: string) =>
  Effect.gen(function* checkOrigin() {
    const allowed = (yield* AllowedDestinations).get(instance)?.history;
    if (!matchesOrigin(url, allowed?.origin)) {
      return yield* new DestinationNotAllowed({
        instance,
        field: "history.url",
      });
    }
  });

export const requireKeyDestination = (
  instance: string,
  kind: "management" | "history",
  url: string,
  ref: string
) =>
  Effect.gen(function* checkDestination() {
    const allowed = (yield* AllowedDestinations).get(instance)?.[kind];
    // The history id key is local: no destination is ever sent it, whatever the lists say.
    const local = yield* HistoryIdSecretName;
    if (local !== undefined && ref === `secret://${local}`) {
      return yield* new DestinationNotAllowed({
        instance,
        field: kind === "management" ? "managementKey" : "history.adminKey",
      });
    }
    if (allowed === undefined || !matchesOrigin(url, allowed.origin)) {
      return yield* new DestinationNotAllowed({
        instance,
        field: kind === "management" ? "url" : "history.url",
      });
    } else if (!allowed.secrets.some((name) => ref === `secret://${name}`)) {
      return yield* new DestinationNotAllowed({
        instance,
        field: kind === "management" ? "managementKey" : "history.adminKey",
      });
    }
  });
