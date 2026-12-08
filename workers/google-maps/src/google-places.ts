// Places API (New) answers as this worker reads them, and the fields it names for each kind of
// request. Which fields are named sets the price of a call.
import { Schema } from "effect";

export const Text = Schema.Struct({ text: Schema.String });

export const GooglePlace = Schema.Struct({
  businessStatus: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Text),
  formattedAddress: Schema.optionalKey(Schema.String),
  googleMapsUri: Schema.optionalKey(Schema.String),
  id: Schema.String,
  location: Schema.optionalKey(
    Schema.Struct({ latitude: Schema.Finite, longitude: Schema.Finite })
  ),
  primaryTypeDisplayName: Schema.optionalKey(Text),
  types: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const Money = Schema.Struct({
  currencyCode: Schema.String,
  nanos: Schema.optionalKey(Schema.Int),
  units: Schema.optionalKey(Schema.String),
});

export const GooglePlaceDetails = Schema.Struct({
  ...GooglePlace.fields,
  evChargeOptions: Schema.optionalKey(
    Schema.Struct({
      connectorAggregation: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            availableCount: Schema.optionalKey(Schema.Int),
            count: Schema.optionalKey(Schema.Int),
            maxChargeRateKw: Schema.optionalKey(Schema.Finite),
            type: Schema.String,
          })
        )
      ),
    })
  ),
  fuelOptions: Schema.optionalKey(
    Schema.Struct({
      fuelPrices: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            price: Schema.optionalKey(Money),
            type: Schema.String,
            updateTime: Schema.optionalKey(Schema.String),
          })
        )
      ),
    })
  ),
  utcOffsetMinutes: Schema.optionalKey(Schema.Int),
  currentOpeningHours: Schema.optionalKey(
    Schema.Struct({ openNow: Schema.optionalKey(Schema.Boolean) })
  ),
  internationalPhoneNumber: Schema.optionalKey(Schema.String),
  priceLevel: Schema.optionalKey(Schema.String),
  rating: Schema.optionalKey(Schema.Finite),
  regularOpeningHours: Schema.optionalKey(
    Schema.Struct({
      weekdayDescriptions: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
  userRatingCount: Schema.optionalKey(Schema.Int),
  websiteUri: Schema.optionalKey(Schema.String),
});

export const GooglePlaces = Schema.Struct({
  places: Schema.optionalKey(Schema.Array(GooglePlace)),
});

export const GoogleSuggestions = Schema.Struct({
  suggestions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        placePrediction: Schema.optionalKey(
          Schema.Struct({
            placeId: Schema.String,
            structuredFormat: Schema.optionalKey(
              Schema.Struct({
                mainText: Schema.optionalKey(Text),
                secondaryText: Schema.optionalKey(Text),
              })
            ),
            text: Schema.optionalKey(Text),
          })
        ),
        queryPrediction: Schema.optionalKey(
          Schema.Struct({ text: Schema.optionalKey(Text) })
        ),
      })
    )
  ),
});

export const GoogleSearch = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
  places: Schema.optionalKey(Schema.Array(GooglePlace)),
});

// The fields of a Place, in Google's names. Text Search bills these at its Pro rate.
export const PLACE_FIELDS = [
  "id",
  "displayName",
  "formattedAddress",
  "location",
  "types",
  "primaryTypeDisplayName",
  "googleMapsUri",
  "businessStatus",
];

// Details add what is billed at the Enterprise rate: rating, hours, phone, website, price.
export const DETAIL_FIELDS = [
  ...PLACE_FIELDS,
  "rating",
  "userRatingCount",
  "regularOpeningHours.weekdayDescriptions",
  "currentOpeningHours.openNow",
  "internationalPhoneNumber",
  "websiteUri",
  "priceLevel",
  "utcOffsetMinutes",
].join(",");

// Chargers and fuel prices, asked for only when wanted: Enterprise + Atmosphere.
export const ENERGY_FIELDS = "evChargeOptions,fuelOptions";

export const LIST_FIELDS = PLACE_FIELDS.map((field) => `places.${field}`);

export const SEARCH_FIELDS = [...LIST_FIELDS, "nextPageToken"].join(",");
export const NEARBY_FIELDS = LIST_FIELDS.join(",");

// A price as Google writes it: whole units as text and billionths, rounded to the billionth so
// 1 and 890000000 read 1.89, not 1.8900000000000001.
export const priceOf = (money: typeof Money.Type) =>
  Number(
    (Number(money.units ?? "0") + (money.nanos ?? 0) / 1_000_000_000).toFixed(9)
  );
