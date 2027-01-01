import { given } from "connect/service";
// Places API (New): search, nearby, suggestions and details. It returns only the fields a request
// names, and which fields are named sets the price of the call, so each handler names exactly what
// its contract returns. The names go in the `fields` query parameter, which Google takes in place
// of the X-Goog-FieldMask header. Autocomplete names none: it is billed per request, whatever it returns.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  autocomplete,
  getPlace,
  nearbyPlaces,
  searchPlaces,
} from "./contracts.ts";
import type { Place, PlaceDetails } from "./contracts.ts";
import { MAX_PLACES } from "./contracts/places.ts";
import { defined } from "./defined.ts";
import type { GooglePlace } from "./google-places.ts";
import {
  DETAIL_FIELDS,
  ENERGY_FIELDS,
  GooglePlaceDetails,
  GooglePlaces,
  GoogleSearch,
  GoogleSuggestions,
  NEARBY_FIELDS,
  priceOf,
  SEARCH_FIELDS,
} from "./google-places.ts";
import { places } from "./service.ts";
import { localeFor } from "./settings.ts";

const circle = (near: {
  readonly latitude: number;
  readonly longitude: number;
  readonly radius_meters?: number;
}) => ({
  circle: {
    center: { latitude: near.latitude, longitude: near.longitude },
    radius: near.radius_meters ?? 0,
  },
});

const placeOf = (place: typeof GooglePlace.Type): Place => ({
  id: place.id,
  name: place.displayName?.text ?? place.formattedAddress ?? place.id,
  types: place.types ?? [],
  ...defined({
    address: place.formattedAddress,
    business_status: place.businessStatus,
    google_maps_url: place.googleMapsUri,
    kind: place.primaryTypeDisplayName?.text,
    location: place.location,
  }),
});

export const searchPlacesLive = implement(searchPlaces, (input) =>
  Effect.gen(function* searchPlacesHandler() {
    const log = yield* EvlogLogger;
    const { language, region } = yield* localeFor(input);
    const { near } = input;
    const found = yield* places
      .send({
        account: input.account,
        body: given({
          languageCode: language,
          locationBias: near === undefined ? undefined : circle(near),
          openNow: input.open_now,
          pageSize: input.limit,
          pageToken: input.page_token,
          searchAlongRouteParameters:
            input.along_route === undefined
              ? undefined
              : { polyline: { encodedPolyline: input.along_route } },
          regionCode: region,
          textQuery: input.query,
        }),
        method: "POST",
        path: "/v1/places:searchText",
        reads: true,
        query: { fields: SEARCH_FIELDS },
      })
      .pipe(places.as(GoogleSearch));
    const results = (found.places ?? []).map(placeOf);
    log.set({ google_maps: { places: results.length } });
    return {
      places: results,
      ...defined({ next_page_token: found.nextPageToken }),
    };
  })
);

export const getPlaceLive = implement(getPlace, (input) =>
  Effect.gen(function* getPlaceHandler() {
    const log = yield* EvlogLogger;
    log.set({ google_maps: { place: input.id } });
    const { language, region } = yield* localeFor(input);
    const place = yield* places
      .send({
        account: input.account,
        method: "GET",
        params: { id: input.id },
        path: `/v1/places/{id}`,
        query: {
          fields:
            input.energy === true
              ? `${DETAIL_FIELDS},${ENERGY_FIELDS}`
              : DETAIL_FIELDS,
          languageCode: language,
          regionCode: region,
        },
      })
      .pipe(places.as(GooglePlaceDetails));
    const details: PlaceDetails = {
      ...placeOf(place),
      ...defined({
        // Google leaves out a field that holds its default, so hours without openNow mean closed.
        open_now:
          place.currentOpeningHours === undefined
            ? undefined
            : (place.currentOpeningHours.openNow ?? false),
        opening_hours: place.regularOpeningHours?.weekdayDescriptions,
        phone: place.internationalPhoneNumber,
        price_level: place.priceLevel,
        rating: place.rating,
        rating_count: place.userRatingCount,
        utc_offset_minutes: place.utcOffsetMinutes,
        website: place.websiteUri,
        ev_chargers: place.evChargeOptions?.connectorAggregation?.map(
          (charger) => ({
            count: charger.count ?? 0,
            type: charger.type,
            ...defined({
              available: charger.availableCount,
              max_kw: charger.maxChargeRateKw,
            }),
          })
        ),
        fuel_prices: place.fuelOptions?.fuelPrices?.flatMap((fuel) =>
          fuel.price === undefined
            ? []
            : [
                {
                  currency: fuel.price.currencyCode,
                  price: priceOf(fuel.price),
                  type: fuel.type,
                  ...defined({ updated: fuel.updateTime }),
                },
              ]
        ),
      }),
    };
    return details;
  })
);

export const nearbyPlacesLive = implement(nearbyPlaces, (input) =>
  Effect.gen(function* nearbyPlacesHandler() {
    const log = yield* EvlogLogger;
    const { language, region } = yield* localeFor(input);
    const found = yield* places
      .send({
        account: input.account,
        body: given({
          includedTypes: input.kinds,
          languageCode: language,
          locationRestriction: circle(input),
          maxResultCount: input.limit,
          rankPreference: input.order,
          regionCode: region,
        }),
        method: "POST",
        path: "/v1/places:searchNearby",
        reads: true,
        query: { fields: NEARBY_FIELDS },
      })
      .pipe(places.as(GooglePlaces));
    const results = (found.places ?? []).map(placeOf);
    log.set({ google_maps: { places: results.length } });
    return {
      places: results,
      possibly_more: results.length >= (input.limit ?? MAX_PLACES),
    };
  })
);

export const autocompleteLive = implement(autocomplete, (input) =>
  Effect.gen(function* autocompleteHandler() {
    const { language, region } = yield* localeFor(input);
    const { near } = input;
    const found = yield* places
      .send({
        account: input.account,
        body: given({
          input: input.text,
          languageCode: language,
          locationBias: near === undefined ? undefined : circle(near),
          regionCode: region,
        }),
        method: "POST",
        path: "/v1/places:autocomplete",
        reads: true,
      })
      .pipe(places.as(GoogleSuggestions));
    const suggestions = (found.suggestions ?? []).flatMap((suggestion) => {
      const place = suggestion.placePrediction;
      if (place !== undefined) {
        return [
          {
            place_id: place.placeId,
            text:
              place.structuredFormat?.mainText?.text ??
              place.text?.text ??
              place.placeId,
            ...defined({
              secondary: place.structuredFormat?.secondaryText?.text,
            }),
          },
        ];
      }
      const query = suggestion.queryPrediction?.text?.text;
      return query === undefined ? [] : [{ text: query }];
    });
    return { suggestions };
  })
);
