// What the worker offers: ids, typed input and output, typed failures, one file per area.
// Another worker imports them as `swiss-open-data/contracts`.
export {
  DatasetId,
  DatasetSummary,
  Resource,
  fetchDataset,
  getDataset,
  searchDatasets,
} from "./contracts/datasets.ts";
export {
  NotFound,
  NotPublished,
  SourceFailure,
  SourceRefused,
  SourceUnavailable,
  TooLarge,
  UnexpectedAnswer,
  UnreadableFormat,
} from "./contracts/errors.ts";
export {
  Address,
  Holiday,
  WasteKind,
  holidays,
  identify,
  searchAddresses,
  searchLayers,
  wasteCollections,
} from "./contracts/places.ts";
export { Canton, Day, Point, Postcode } from "./contracts/shared.ts";
export {
  Call,
  Departure,
  Disruption,
  Journey,
  Leg,
  Line,
  LocalTime,
  Mode,
  Stop,
  TripRef,
  departures,
  disruptions,
  fare,
  findStations,
  journeys,
  trip,
} from "./contracts/transit.ts";
export { Warning, forecast, warnings } from "./contracts/weather.ts";
export {
  CheckState,
  WarningEvent,
  onCheckState,
  onDisruption,
  onWarning,
} from "./contracts/events.ts";
