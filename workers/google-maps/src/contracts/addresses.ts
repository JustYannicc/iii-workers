/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Addresses to points and back: Geocoding.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  language,
  Latitude,
  Location,
  Longitude,
  region,
  costs,
} from "./shared.ts";

/** One answer to a geocoding question: an address and where it is. */
export const Address = Schema.Struct({
  address: Schema.String.annotate({ description: "The address as written." }),
  location: Location,
  partial_match: Schema.Boolean.annotate({
    description:
      "True when Google matched only part of what was asked, so the answer may be a guess.",
  }),
  place_id: Schema.String,
  precision: Schema.String.annotate({
    description:
      "How exact the location is: ROOFTOP, RANGE_INTERPOLATED, GEOMETRIC_CENTER or APPROXIMATE.",
  }),
  types: Schema.Array(Schema.String),
});
export type Address = typeof Address.Type;

const Addresses = Schema.Struct({ results: Schema.Array(Address) });

export const geocode = defineFunction({
  title: "Find where an address is",
  description: `Finds where an address or place name is: its coordinates, its address as Google writes it, and its place id. No results is an empty list, not a failure. ${costs("about $0.005")}`,
  error: Failure,
  id: "google-maps::addresses::geocode",
  input: Schema.Struct({
    account,
    address: Schema.NonEmptyString.annotate({
      description:
        "The address or place to find, such as 5 Avenue Anatole France, Paris.",
    }),
    components: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Google's component filter, such as country:FR or locality:Lyon|country:FR, to keep results inside it.",
      })
    ),
    language,
    region,
  }),
  output: Addresses,
  readOnly: true,
});

export const reverseGeocode = defineFunction({
  title: "Find the address at a point",
  description: `Says what is at a point, as dropping a pin in Maps does: the addresses there, most exact first, with their place ids. ${costs("about $0.005")}`,
  error: Failure,
  id: "google-maps::addresses::reverse",
  input: Schema.Struct({
    account,
    language,
    latitude: Latitude,
    longitude: Longitude,
  }),
  output: Addresses,
  readOnly: true,
});
