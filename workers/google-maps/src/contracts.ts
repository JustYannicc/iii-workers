// What the worker offers: ids, typed input and output, typed failures, one file per area.
// Another worker imports them as `google-maps/contracts`.
export { Address, geocode, reverseGeocode } from "./contracts/addresses.ts";
export { currentAirQuality, currentWeather } from "./contracts/conditions.ts";
export {
  CannotCombine,
  NeedsAnotherRoute,
  NotPossible,
  TooManyTrips,
} from "./contracts/errors.ts";
export {
  IMPOSSIBLE,
  downloadOfflineMap,
  openLiveView,
  reportIncident,
  saveParking,
  shareLocation,
  startNavigation,
} from "./contracts/impossible.ts";
export {
  Place,
  PlaceDetails,
  autocomplete,
  getPlace,
  nearbyPlaces,
  placePhotos,
  placeReviews,
  searchPlaces,
} from "./contracts/places.ts";
export {
  BROWSER,
  BYTES,
  EXPORT,
  PLANNED,
  addSaved,
  bookPlace,
  busyTimes,
  createList,
  listContributions,
  listHistory,
  listLabels,
  listSaved,
  mapImage,
  readTimeline,
  removeSaved,
  setLabel,
  shareList,
  sharedLocations,
  suggestEdit,
  transitDepartures,
  uploadPhoto,
  writeReview,
} from "./contracts/planned.ts";
export {
  Route,
  TravelMode,
  Waypoint,
  computeRoute,
  routeMatrix,
  streetView,
} from "./contracts/routes.ts";
export {
  Failure,
  Latitude,
  Location,
  Longitude,
  PlaceId,
  account,
  language,
  region,
} from "./contracts/shared.ts";
export { Id, ServiceRefused, UnexpectedAnswer } from "connect/service";
