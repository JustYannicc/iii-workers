// What a person does in Google Maps that cannot be done for them from outside their phone. Each
// has a function anyway, so an agent that reaches for it learns why it cannot be done and what to
// use instead, rather than finding nothing; it always fails with NotPossible.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { FieldNotTaken } from "../asks.ts";
import { NotPossible } from "./errors.ts";
import { TravelMode, Waypoint } from "./routes.ts";
import { account, Failure, Location } from "./shared.ts";

/** Why each of these cannot be done, by function id, for its handler. */
export const IMPOSSIBLE = new Map<
  string,
  { capability: string; reason: string }
>();

interface Impossible {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly reason: string;
}

const impossible = (spec: Impossible) => {
  IMPOSSIBLE.set(spec.id, { capability: spec.capability, reason: spec.reason });
  return {
    description: `${spec.does} This cannot be done from outside the person's phone, so it always fails with NotPossible: ${spec.reason}`,
    id: spec.id,
  };
};

const REFUSES =
  "It happens in the Maps app on the person's phone, which nothing here reaches.";

/** One that would change only the person's own phone. */
const wouldRun = (spec: Impossible) => ({
  ...impossible(spec),
  error: Schema.Union([Failure, FieldNotTaken, NotPossible]),
  onBehalf: "nobody_else" as const,
  refuses: REFUSES,
});

/** One that would show others something, so it would ask the person first. */
const wouldAsk = (spec: Impossible) => ({
  ...impossible(spec),
  approvalDescribe: describeId({ id: spec.id }),
  error: Schema.Union([
    Failure,
    FieldNotTaken,
    NeedsPersonApproval,
    NotPossible,
  ]),
  onBehalf: "sends" as const,
  refuses: REFUSES,
});

const optional = Schema.optionalKey;

export const startNavigation = defineFunction({
  title: "Start navigation (not offered)",
  ...wouldRun({
    capability: "Turn-by-turn navigation",
    does: "Starts spoken turn-by-turn guidance to a place.",
    id: "google-maps::navigation::start",
    reason:
      "guidance runs in the Maps app on the person's phone and follows where the phone is. Plan the trip with google-maps::routes::compute and hand over its google_maps_url, which opens the app on it.",
  }),
  input: Schema.Struct({
    account,
    destination: Waypoint,
    mode: optional(TravelMode),
  }),
  output: Schema.Struct({ started: Schema.Boolean }),
});

export const downloadOfflineMap = defineFunction({
  title: "Download an offline map (not offered)",
  ...wouldRun({
    capability: "Downloading an offline map",
    does: "Saves the map of an area for use without a connection.",
    id: "google-maps::offline-maps::download",
    reason:
      "offline maps are stored on the phone by the Maps app; no API or web page saves one. The person downloads it in the app.",
  }),
  input: Schema.Struct({
    account,
    center: Location,
    name: optional(Schema.String),
  }),
  output: Schema.Struct({ name: Schema.String }),
});

export const shareLocation = defineFunction({
  title: "Share your location (not offered)",
  ...wouldAsk({
    capability: "Sharing one's live location",
    does: "Shares the person's live location or trip progress with someone.",
    id: "google-maps::location::share",
    reason:
      "the location being shared is the phone's, and sharing is started from the phone. Seeing locations others share with the person is google-maps::location-sharing::list.",
  }),
  input: Schema.Struct({
    account,
    minutes: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 4320, minimum: 15 }))
    ),
    with: Schema.NonEmptyString.annotate({ description: "Who to share with." }),
  }),
  output: Schema.Struct({ link: Schema.String }),
});

export const saveParking = defineFunction({
  title: "Save where you parked (not offered)",
  ...wouldRun({
    capability: "Saving where one parked",
    does: "Marks where the person parked.",
    id: "google-maps::parking::save",
    reason:
      "the Maps app sets the parking marker on the phone from where the phone is; it has no API or web form. To keep a place for later, google-maps::saved::add will do it once its route exists.",
  }),
  input: Schema.Struct({ account, location: optional(Location) }),
  output: Schema.Struct({ saved: Schema.Boolean }),
});

export const openLiveView = defineFunction({
  title: "Open Live View (not offered)",
  ...impossible({
    capability: "Live View and Immersive View",
    does: "Shows the way through the camera, or a place in 3D.",
    id: "google-maps::live-view::open",
    reason:
      "both draw over the phone's camera or in the app's 3D view, and leave nothing to return. google-maps::street-view::link shows the street at a point.",
  }),
  input: Schema.Struct({ ...Location.fields, account }),
  output: Schema.Struct({ opened: Schema.Boolean }),
  error: Schema.Union([Failure, NotPossible]),
  readOnly: true,
});

export const reportIncident = defineFunction({
  title: "Report an incident (not offered)",
  ...wouldAsk({
    capability: "Reporting an incident on the road",
    does: "Reports a crash, a slowdown, a closure or a speed check on the road.",
    id: "google-maps::incidents::report",
    reason:
      "Maps takes these reports only in the app during navigation, from where the phone is. A wrong or closed place is google-maps::places::suggest-edit.",
  }),
  input: Schema.Struct({
    account,
    kind: Schema.Literals([
      "crash",
      "slowdown",
      "closure",
      "speed-check",
      "hazard",
    ]),
    location: Location,
  }),
  output: Schema.Struct({ reported: Schema.Boolean }),
});

/** What the person approving each would read. They change nothing. */
export const describeShareLocation = describeContract(shareLocation);
export const describeReportIncident = describeContract(reportIncident);
