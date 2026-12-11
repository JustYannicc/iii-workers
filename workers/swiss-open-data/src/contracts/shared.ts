/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What several functions share: a point in Switzerland, a postcode, a canton, a language.
import { Schema } from "effect";

export const optional = Schema.optionalKey;

export const language = optional(
  Schema.Literals(["de", "fr", "it", "en"]).annotate({
    description:
      "The language of names and texts where the source has several: de, fr, it or en. The worker's language setting unless given.",
  })
);

export const Latitude = Schema.Finite.check(
  Schema.isBetween({ maximum: 90, minimum: -90 })
);
export const Longitude = Schema.Finite.check(
  Schema.isBetween({ maximum: 180, minimum: -180 })
);

/** A point on Earth, in WGS84 degrees. */
export const Point = Schema.Struct({
  latitude: Latitude,
  longitude: Longitude,
}).annotate({ description: "A point in WGS84 degrees." });
export type Point = typeof Point.Type;

export const Postcode = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{3}$/u)
).annotate({ description: "A Swiss postcode, four digits, such as 3011." });

export const Canton = Schema.String.check(
  Schema.isPattern(/^[A-Z]{2}$/u)
).annotate({
  description: "A canton's two-letter code, such as ZH, BE or VD.",
});

/** An ISO date, YYYY-MM-DD. */
export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
).annotate({ description: "A date, YYYY-MM-DD." });

export const limit = (most: number, fallback: number, what: string) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
      description: `How many ${what} to return, 1 to ${most}. Default ${fallback}.`,
    })
  );
