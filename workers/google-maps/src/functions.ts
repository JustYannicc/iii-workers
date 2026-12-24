// Every function the worker serves, in one layer for the worker and its tests.
import { serve } from "iii-effect";

import { currentAirQualityLive, currentWeatherLive } from "./conditions.ts";
import { geocodeLive, reverseGeocodeLive } from "./geocoding.ts";
import { describeImpossibleLive, impossibleLive } from "./impossible.ts";
import { streetViewLive } from "./links.ts";
import { placePhotosLive, placeReviewsLive } from "./place-media.ts";
import {
  autocompleteLive,
  getPlaceLive,
  nearbyPlacesLive,
  searchPlacesLive,
} from "./places.ts";
import { describePlannedLive, plannedLive } from "./planned.ts";
import { computeRouteLive, routeMatrixLive } from "./routes.ts";

export const functions = serve(
  geocodeLive,
  reverseGeocodeLive,
  searchPlacesLive,
  nearbyPlacesLive,
  autocompleteLive,
  getPlaceLive,
  placeReviewsLive,
  placePhotosLive,
  computeRouteLive,
  routeMatrixLive,
  streetViewLive,
  currentWeatherLive,
  currentAirQualityLive,
  ...plannedLive,
  ...describePlannedLive,
  ...impossibleLive,
  ...describeImpossibleLive
);
