// The handlers of what cannot be done from outside the person's phone: each fails with
// NotPossible, saying why and what to use instead.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  describeReportIncident,
  describeShareLocation,
  downloadOfflineMap,
  IMPOSSIBLE,
  NotPossible,
  openLiveView,
  reportIncident,
  saveParking,
  shareLocation,
  startNavigation,
} from "./contracts.ts";
import { incidentLine, locationLine } from "./refused-lines.ts";
import { describing } from "./takes.ts";

const notPossible = (id: string) =>
  new NotPossible(
    IMPOSSIBLE.get(id) ?? { capability: id, reason: "no reason recorded" }
  );

const startNavigationLive = implement(
  startNavigation,
  refusing(startNavigation, () => notPossible(startNavigation.id))
);
const downloadOfflineMapLive = implement(
  downloadOfflineMap,
  refusing(downloadOfflineMap, () => notPossible(downloadOfflineMap.id))
);
const shareLocationLive = implement(
  shareLocation,
  refusing(shareLocation, () => notPossible(shareLocation.id))
);
const saveParkingLive = implement(
  saveParking,
  refusing(saveParking, () => notPossible(saveParking.id))
);
const reportIncidentLive = implement(
  reportIncident,
  refusing(reportIncident, () => notPossible(reportIncident.id))
);

const openLiveViewLive = implement(openLiveView, () =>
  Effect.gen(function* cannotHandler() {
    const log = yield* EvlogLogger;
    log.set({ google_maps: { not_possible: openLiveView.id } });
    return yield* notPossible(openLiveView.id);
  })
);

/** Every function that cannot be done, served beside the others. */
export const impossibleLive = [
  startNavigationLive,
  downloadOfflineMapLive,
  shareLocationLive,
  saveParkingLive,
  reportIncidentLive,
  openLiveViewLive,
] as const;

/** What the person approving each would read. */
export const describeImpossibleLive = [
  describing(describeShareLocation, locationLine),
  describing(describeReportIncident, incidentLine),
] as const;
