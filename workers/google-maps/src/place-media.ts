// What people said and showed of a place: its reviews, and its photos as addresses a person can
// open. Photos take a details call for their names, then one call each, which answers with the
// picture's address instead of the picture (`skipHttpRedirect`), so nothing but JSON comes back.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { placePhotos, placeReviews } from "./contracts.ts";
import { MAX_PHOTOS } from "./contracts/places.ts";
import { defined } from "./defined.ts";
import { places } from "./service.ts";
import { localeFor } from "./settings.ts";

const Text = Schema.Struct({ text: Schema.optionalKey(Schema.String) });
const Author = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  uri: Schema.optionalKey(Schema.String),
});

const GoogleReviews = Schema.Struct({
  rating: Schema.optionalKey(Schema.Finite),
  reviews: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        authorAttribution: Schema.optionalKey(Author),
        publishTime: Schema.optionalKey(Schema.String),
        rating: Schema.optionalKey(Schema.Int),
        relativePublishTimeDescription: Schema.optionalKey(Schema.String),
        text: Schema.optionalKey(Text),
      })
    )
  ),
  userRatingCount: Schema.optionalKey(Schema.Int),
});

const GooglePhotos = Schema.Struct({
  photos: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        authorAttributions: Schema.optionalKey(Schema.Array(Author)),
        heightPx: Schema.optionalKey(Schema.Int),
        name: Schema.optionalKey(Schema.Unknown),
        widthPx: Schema.optionalKey(Schema.Int),
      })
    )
  ),
});

// A photo's name as Google gives it; checked, since it becomes the path of the next call.
const PHOTO_NAME = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/u;

export const REVIEW_FIELDS = "rating,userRatingCount,reviews";

export const placeReviewsLive = implement(placeReviews, (input) =>
  Effect.gen(function* placeReviewsHandler() {
    const log = yield* EvlogLogger;
    const { language, region } = yield* localeFor(input);
    const found = yield* places
      .send({
        account: input.account,
        method: "GET",
        params: { id: input.id },
        path: `/v1/places/{id}`,
        query: {
          fields: REVIEW_FIELDS,
          languageCode: language,
          regionCode: region,
        },
      })
      .pipe(places.as(GoogleReviews));
    const reviews = (found.reviews ?? []).map((review) =>
      defined({
        author: review.authorAttribution?.displayName,
        author_url: review.authorAttribution?.uri,
        published: review.publishTime,
        rating: review.rating,
        text: review.text?.text,
        when: review.relativePublishTimeDescription,
      })
    );
    log.set({ google_maps: { place: input.id, reviews: reviews.length } });
    return {
      reviews,
      ...defined({ rating: found.rating, rating_count: found.userRatingCount }),
    };
  })
);

export const placePhotosLive = implement(placePhotos, (input) =>
  Effect.gen(function* placePhotosHandler() {
    const log = yield* EvlogLogger;
    const found = yield* places
      .send({
        account: input.account,
        method: "GET",
        params: { id: input.id },
        path: `/v1/places/{id}`,
        query: { fields: "photos" },
      })
      .pipe(places.as(GooglePhotos));
    const listed = found.photos ?? [];
    const usable = listed.flatMap(({ name, ...photo }) =>
      Predicate.isString(name) && PHOTO_NAME.test(name)
        ? [{ ...photo, name }]
        : []
    );
    const chosen = usable.slice(0, input.limit ?? 3);
    const most = input.max_pixels ?? 1200;
    const photos = yield* Effect.forEach(
      chosen,
      (photo) =>
        places
          .send({
            account: input.account,
            method: "GET",
            params: { name: photo.name },
            path: `/v1/{name*}/media`,
            query: {
              maxHeightPx: most,
              maxWidthPx: most,
              skipHttpRedirect: true,
            },
          })
          .pipe(
            places.as(Schema.Struct({ photoUri: Schema.String })),
            Effect.map(({ photoUri }) => ({
              url: photoUri,
              ...defined({
                author: photo.authorAttributions?.[0]?.displayName,
                height: photo.heightPx,
                width: photo.widthPx,
              }),
            }))
          ),
      { concurrency: 4 }
    );
    log.set({ google_maps: { photos: photos.length, place: input.id } });
    return {
      cut_off: usable.length - chosen.length,
      photos,
      possibly_more: listed.length >= MAX_PHOTOS,
      unreadable: listed.length - usable.length,
    };
  })
);
