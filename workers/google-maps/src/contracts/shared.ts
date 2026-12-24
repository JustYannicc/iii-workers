/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every function shares: the account field, language and region, a point on Earth, and the
// failures. Every function takes `account`, the name a Google Maps key was linked under; without it
// the default one is used.
import { AccountLabel } from "connect/contracts";
import { Schema } from "effect";

import { places } from "../service.ts";

export { Id, ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Google Maps function can fail with. The first two say what a person has to do. */
export const { Failure } = places;

export const account = Schema.optionalKey(
  AccountLabel.annotate({
    description:
      "Which linked Google Maps key to use, such as work. Leave out for the default one.",
  })
);

export const language = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The language to answer in, such as en or fr-FR. The worker's language setting unless given.",
  })
);

export const region = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "A two-letter region code, such as fr, that results lean towards. The worker's region setting unless given.",
  })
);

export const Latitude = Schema.Finite.check(
  Schema.isBetween({ maximum: 90, minimum: -90 })
);
export const Longitude = Schema.Finite.check(
  Schema.isBetween({ maximum: 180, minimum: -180 })
);

/** A point on Earth, in degrees. */
export const Location = Schema.Struct({
  latitude: Latitude,
  longitude: Longitude,
});
export type Location = typeof Location.Type;

/** A place id, as searches return it. */
export const PlaceId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u)
).annotate({ description: "A place id from a search, such as ChIJ…" });

/**
 * What a paid look-up costs, for its description. Google's list prices of December 2026, beyond the
 * free amount of each month: https://developers.google.com/maps/billing-and-pricing/pricing
 */
export const costs = (most: string) =>
  `Each call costs the owner of the key money once Google's free monthly amount is used up, ${most}: don't ask for more than the question needs.`;
