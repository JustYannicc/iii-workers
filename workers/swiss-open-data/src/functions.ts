import { Effect } from "effect";
import { implement } from "iii-effect";

import { onCheckState, onDisruption, onWarning } from "./contracts.ts";
// Every function the worker serves, in one list for the worker and its tests.
import {
  fetchDatasetLive,
  getDatasetLive,
  searchDatasetsLive,
} from "./datasets.ts";
import { disruptionsLive } from "./disruptions.ts";
import {
  holidaysLive,
  identifyLive,
  searchAddressesLive,
  searchLayersLive,
  wasteCollectionsLive,
} from "./places.ts";
import {
  departuresLive,
  fareLive,
  findStationsLive,
  journeysLive,
  tripLive,
} from "./transit.ts";
import { warningsLive } from "./warnings.ts";
import { forecastLive } from "./weather.ts";

// The events hand back what they were raised with; observers do the rest.
const onWarningLive = implement(onWarning, (event) => Effect.succeed(event));
const onCheckStateLive = implement(onCheckState, (event) =>
  Effect.succeed(event)
);
const onDisruptionLive = implement(onDisruption, (event) =>
  Effect.succeed(event)
);

export const functions = [
  searchDatasetsLive,
  getDatasetLive,
  fetchDatasetLive,
  findStationsLive,
  departuresLive,
  journeysLive,
  tripLive,
  fareLive,
  disruptionsLive,
  forecastLive,
  warningsLive,
  searchAddressesLive,
  searchLayersLive,
  identifyLive,
  holidaysLive,
  wasteCollectionsLive,
  onWarningLive,
  onDisruptionLive,
  onCheckStateLive,
] as const;
