/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Finding places and what is known of them: Places API (New).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  language,
  Location,
  PlaceId,
  region,
  costs,
} from "./shared.ts";

const optional = Schema.optionalKey;

/** A place as a search returns it. */
export const Place = Schema.Struct({
  address: optional(Schema.String),
  business_status: optional(
    Schema.String.annotate({
      description: "OPERATIONAL, CLOSED_TEMPORARILY or CLOSED_PERMANENTLY.",
    })
  ),
  google_maps_url: optional(
    Schema.String.annotate({
      description: "The place on Google Maps, for a person to open or share.",
    })
  ),
  id: Schema.String.annotate({
    description:
      "The place id, for google-maps::places::get or a route waypoint.",
  }),
  kind: optional(
    Schema.String.annotate({
      description: "What it is, in words, such as Coffee shop.",
    })
  ),
  location: optional(Location),
  name: Schema.String,
  types: Schema.Array(Schema.String),
});
export type Place = typeof Place.Type;

const Charger = Schema.Struct({
  available: optional(
    Schema.Int.annotate({ description: "How many are free right now." })
  ),
  count: Schema.Int,
  max_kw: optional(Schema.Finite),
  type: Schema.String.annotate({
    description: "The connector, such as EV_CONNECTOR_TYPE_CCS_COMBO_2.",
  }),
});

const FuelPrice = Schema.Struct({
  currency: Schema.String,
  price: Schema.Finite,
  type: Schema.String.annotate({ description: "Such as DIESEL or E10." }),
  updated: optional(Schema.String),
});

/** A place with what a person asks about one: rating, hours, how to reach it. */
export const PlaceDetails = Schema.Struct({
  ...Place.fields,
  ev_chargers: optional(
    Schema.Array(Charger).annotate({
      description: "The charging connectors of a charging station.",
    })
  ),
  fuel_prices: optional(Schema.Array(FuelPrice)),
  open_now: optional(Schema.Boolean),
  opening_hours: optional(
    Schema.Array(Schema.String).annotate({
      description: "Regular opening hours, one line per weekday.",
    })
  ),
  phone: optional(Schema.String),
  price_level: optional(
    Schema.String.annotate({
      description:
        "PRICE_LEVEL_FREE, _INEXPENSIVE, _MODERATE, _EXPENSIVE or _VERY_EXPENSIVE.",
    })
  ),
  rating: optional(
    Schema.Finite.annotate({ description: "Average rating from 1 to 5." })
  ),
  rating_count: optional(Schema.Int),
  utc_offset_minutes: optional(
    Schema.Int.annotate({
      description: "The place's offset from UTC now, for its local time.",
    })
  ),
  website: optional(Schema.String),
});
export type PlaceDetails = typeof PlaceDetails.Type;

const radius = (most: number) =>
  Schema.Finite.check(Schema.isBetween({ maximum: most, minimum: 0 }));

export const MAX_PLACES = 20;

const limit = optional(
  Schema.Int.check(
    Schema.isBetween({ maximum: MAX_PLACES, minimum: 1 })
  ).annotate({
    description: "Most places to return, 20 unless given.",
  })
);

export const searchPlaces = defineFunction({
  title: "Search places",
  description: `Searches Google Maps for places by words, such as pizza near Gare de Lyon or the Louvre, optionally near a point. Returns names, addresses, locations and place ids; google-maps::places::get has ratings and opening hours. ${costs("about $0.03")}`,
  error: Failure,
  id: "google-maps::places::search",
  input: Schema.Struct({
    account,
    along_route: optional(
      Schema.NonEmptyString.annotate({
        description:
          "Search along a route: the polyline google-maps::routes::compute returned for it.",
      })
    ),
    language,
    limit,
    near: optional(
      Schema.Struct({
        ...Location.fields,
        radius_meters: optional(
          radius(50_000).annotate({
            description:
              "How far around the point to prefer, up to 50000 meters.",
          })
        ),
      }).annotate({
        description:
          "Prefer places around this point. It is a preference: places elsewhere can still come back.",
      })
    ),
    open_now: optional(
      Schema.Boolean.annotate({
        description: "Only places open at the moment of the search.",
      })
    ),
    page_token: optional(
      Schema.String.annotate({
        description:
          "next_page_token from the search before, with every other field the same, for the next page.",
      })
    ),
    query: Schema.NonEmptyString.annotate({
      description: "What to look for, as a person would type it into Maps.",
    }),
    region,
  }),
  output: Schema.Struct({
    next_page_token: optional(Schema.String),
    places: Schema.Array(Place),
  }),
  readOnly: true,
});

export const nearbyPlaces = defineFunction({
  title: "Find places nearby",
  description: `Places of some kinds around a point, as Maps' Explore and its restaurant, petrol and hotel buttons show them: only inside the circle, nearest or most popular first. If possibly_more is true, try a smaller circle. Google offers no next page. ${costs("about $0.03")}`,
  error: Failure,
  id: "google-maps::places::nearby",
  input: Schema.Struct({
    ...Location.fields,
    account,
    kinds: optional(
      Schema.Array(Schema.NonEmptyString)
        .check(Schema.isMaxLength(50))
        .annotate({
          description:
            "Google's place types, such as restaurant, cafe, gas_station, electric_vehicle_charging_station or pharmacy. Every kind unless given.",
        })
    ),
    language,
    limit,
    order: optional(
      Schema.Literals(["POPULARITY", "DISTANCE"]).annotate({
        description: "Most popular first unless given.",
      })
    ),
    radius_meters: Schema.Finite.check(
      Schema.isBetween({ exclusiveMinimum: true, maximum: 50_000, minimum: 0 })
    ).annotate({
      description:
        "How far around the point to look, more than 0 and up to 50000 meters.",
    }),
    region,
  }),
  output: Schema.Struct({
    places: Schema.Array(Place),
    possibly_more: Schema.Boolean.annotate({
      description:
        "The list reached the limit, so there may be other matches. Try a smaller radius or fewer kinds.",
    }),
  }),
  readOnly: true,
});

const Suggestion = Schema.Struct({
  place_id: optional(
    Schema.String.annotate({
      description: "Set when the suggestion is a place; absent for a search.",
    })
  ),
  secondary: optional(
    Schema.String.annotate({ description: "Where it is, such as Paris." })
  ),
  text: Schema.String,
});

export const autocomplete = defineFunction({
  title: "Suggest places while typing",
  description: `What Maps' search box suggests for what a person has typed so far: places with their ids, and searches to run with google-maps::places::search. ${costs("about $0.003")}`,
  error: Failure,
  id: "google-maps::places::autocomplete",
  input: Schema.Struct({
    account,
    language,
    near: optional(
      Schema.Struct({
        ...Location.fields,
        radius_meters: optional(radius(50_000)),
      }).annotate({ description: "Prefer suggestions around this point." })
    ),
    region,
    text: Schema.NonEmptyString.annotate({
      description: "What has been typed so far.",
    }),
  }),
  output: Schema.Struct({ suggestions: Schema.Array(Suggestion) }),
  readOnly: true,
});

const placeInput = Schema.Struct({
  account,
  id: PlaceId,
  language,
  region,
});

export const getPlace = defineFunction({
  title: "Show a place",
  description: `One place by its place id, with rating, opening hours, local time, phone, website and price level, and with energy set its chargers or fuel prices, where Google has them. ${costs("about $0.02, or $0.025 with energy")}`,
  error: Failure,
  id: "google-maps::places::get",
  input: Schema.Struct({
    ...placeInput.fields,
    energy: optional(
      Schema.Boolean.annotate({
        description:
          "Also the chargers of a charging station or the fuel prices of a petrol station, billed at Google's Enterprise + Atmosphere rate.",
      })
    ),
  }),
  output: PlaceDetails,
  readOnly: true,
});

const Review = Schema.Struct({
  author: optional(Schema.String),
  author_url: optional(Schema.String),
  published: optional(
    Schema.String.annotate({ description: "When, as an RFC 3339 time." })
  ),
  rating: optional(Schema.Int),
  text: optional(Schema.String),
  when: optional(
    Schema.String.annotate({ description: "When, in words: a month ago." })
  ),
});

export const placeReviews = defineFunction({
  title: "Read a place's reviews",
  description: `What people wrote about a place: its rating and up to five reviews, the ones Google shows first. Google gives no more through its API. ${costs("about $0.03")}`,
  error: Failure,
  id: "google-maps::places::reviews",
  input: placeInput,
  output: Schema.Struct({
    rating: optional(Schema.Finite),
    rating_count: optional(Schema.Int),
    reviews: Schema.Array(Review),
  }),
  readOnly: true,
});

const Photo = Schema.Struct({
  author: optional(Schema.String),
  height: optional(Schema.Int),
  url: Schema.String.annotate({
    description:
      "The picture, for a person to open. Google's address, valid for a short while.",
  }),
  width: optional(Schema.Int),
});

export const MAX_PHOTOS = 10;

export const placePhotos = defineFunction({
  title: "Show photos of a place",
  description: `Photos of a place, as addresses a person can open, largest side up to max_pixels. Google offers up to ten per place. cut_off counts extra photos a higher limit can fetch. At ten, possibly_more means Google may have others. ${costs("about $0.01 for each photo")}`,
  error: Failure,
  id: "google-maps::places::photos",
  input: Schema.Struct({
    account,
    id: PlaceId,
    limit: optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: MAX_PHOTOS, minimum: 1 })
      ).annotate({
        description: "Most photos, 3 unless given. Each costs a call.",
      })
    ),
    max_pixels: optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: 4800, minimum: 1 })
      ).annotate({ description: "1200 unless given." })
    ),
  }),
  output: Schema.Struct({
    photos: Schema.Array(Photo),
    cut_off: Schema.Int.annotate({
      description:
        "Photos Google listed with usable names beyond the requested limit. Raise limit up to ten to include them.",
    }),
    unreadable: Schema.Int.annotate({
      description:
        "Photos skipped because Google gave them unusable names, counted separately from cut_off.",
    }),
    possibly_more: Schema.Boolean.annotate({
      description:
        "Google listed ten photos, its maximum. There may be more beyond those ten, with no next page.",
    }),
  }),
  readOnly: true,
});
