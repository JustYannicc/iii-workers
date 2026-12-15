import { ServiceUnavailable } from "connect/contracts";
import { ServiceRefused } from "connect/service";
// Addresses to points and back, through the Geocoding API. It answers HTTP 200 even when it refuses,
// with the verdict in `status`, so the handlers read that before they read the results.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { geocode, reverseGeocode } from "./contracts.ts";
import type { Address } from "./contracts.ts";
import { geocoding } from "./service.ts";
import { localeFor } from "./settings.ts";

/** The refusals Geocoding says in `status`, passed on as the refusal's code; any other is other. */
const GEOCODING_REFUSALS: ReadonlySet<string> = new Set([
  "INVALID_REQUEST",
  "OVER_DAILY_LIMIT",
  "OVER_QUERY_LIMIT",
  "REQUEST_DENIED",
]);

const Answer = Schema.Struct({
  error_message: Schema.optionalKey(Schema.String),
  results: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        formatted_address: Schema.String,
        geometry: Schema.Struct({
          location: Schema.Struct({ lat: Schema.Finite, lng: Schema.Finite }),
          location_type: Schema.String,
        }),
        partial_match: Schema.optionalKey(Schema.Boolean),
        place_id: Schema.String,
        types: Schema.optionalKey(Schema.Array(Schema.String)),
      })
    )
  ),
  status: Schema.String,
});

const ask = Effect.fn("google-maps.geocode")(function* ask(
  account: string | undefined,
  query: Record<string, string | undefined>
) {
  const log = yield* EvlogLogger;
  const answer = yield* geocoding
    .send({ account, method: "GET", path: "/maps/api/geocode/json", query })
    .pipe(geocoding.as(Answer));
  // ZERO_RESULTS is an answer: nothing is there. UNKNOWN_ERROR is Google's own trouble, which
  // Google says may pass if asked again. Anything else is a refusal, such as REQUEST_DENIED for a
  // key without the Geocoding API.
  // Google's error_message may echo what was asked, so only its status is passed on, as the
  // refusal's code, and the reason is the worker's own.
  if (answer.status === "UNKNOWN_ERROR") {
    return yield* new ServiceUnavailable({
      reason: "Google had trouble answering; asking again may work",
      service: geocoding.service.name,
    });
  }
  if (answer.status !== "OK" && answer.status !== "ZERO_RESULTS") {
    return yield* new ServiceRefused({
      code: GEOCODING_REFUSALS.has(answer.status) ? answer.status : "other",
      reason: "refused the request",
      service: geocoding.service.name,
      status: 200,
    });
  }
  const results = (answer.results ?? []).map((result): Address => ({
    address: result.formatted_address,
    location: {
      latitude: result.geometry.location.lat,
      longitude: result.geometry.location.lng,
    },
    partial_match: result.partial_match ?? false,
    place_id: result.place_id,
    precision: result.geometry.location_type,
    types: result.types ?? [],
  }));
  log.set({ google_maps: { results: results.length } });
  return { results };
});

export const geocodeLive = implement(geocode, (input) =>
  Effect.gen(function* geocodeHandler() {
    const { language, region } = yield* localeFor(input);
    return yield* ask(input.account, {
      address: input.address,
      components: input.components,
      language,
      region,
    });
  })
);

export const reverseGeocodeLive = implement(reverseGeocode, (input) =>
  Effect.gen(function* reverseGeocodeHandler() {
    const { language } = yield* localeFor(input);
    return yield* ask(input.account, {
      language,
      latlng: `${input.latitude},${input.longitude}`,
    });
  })
);
