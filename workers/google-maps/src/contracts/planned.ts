// What a person can do in Google Maps that the Maps Platform API does not offer: their own saved
// places, lists, labels, reviews, history and timeline live in their Google account, which a Maps
// Platform key cannot reach, and some of what Maps shows on a place's page has no API. Each has its
// function already, under the name it will keep, with the input and output it will have once its
// route is built, so a caller's code does not change that day; until then it fails with
// NeedsAnotherRoute, naming the route planned for it. Here is what reads; planned-writes.ts has what
// changes something.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { NeedsAnotherRoute } from "./errors.ts";
import { account, Failure, Location, PlaceId } from "./shared.ts";

/** iii's browser worker driving Google Maps on the web, signed in as the person. */
export const BROWSER =
  "iii's browser worker on google.com/maps, once the person's Google account is signed in in the browser worker's profile";
/** The Timeline export a person makes on their phone. */
export const EXPORT =
  "the Timeline export a person makes in the Google Maps app on their phone (Timeline lives only on the phone), read from the file it gives";

/** The Maps Static API, which answers with a picture, not JSON. */
export const BYTES =
  "the Maps Static API, once connect carries answers that are bytes rather than JSON or text";

/** The capability and route of each refusing function, by its id, for its handler. */
export const PLANNED = new Map<string, { capability: string; route: string }>();

export interface Planned {
  readonly id: string;
  readonly does: string;
  readonly capability: string;
  readonly route: string;
}

/** What every one that waits for a route says of itself, a read and a write alike. */
export const waits = (spec: Planned) => {
  PLANNED.set(spec.id, { capability: spec.capability, route: spec.route });
  return {
    description: `${spec.does} The Maps Platform API does not offer this: it fails with NeedsAnotherRoute until the planned route, ${spec.route}, is built.`,
    id: spec.id,
  };
};

const looks = (spec: Planned) => ({
  ...waits(spec),
  error: Schema.Union([Failure, NeedsAnotherRoute]),
  readOnly: true as const,
});

const optional = Schema.optionalKey;
const Text = Schema.NonEmptyString;

export const SavedPlace = Schema.Struct({
  address: optional(Schema.String),
  google_maps_url: optional(Schema.String),
  name: Schema.String,
  note: optional(Schema.String),
  place_id: optional(Schema.String),
});

const List = Schema.Struct({
  name: Schema.String.annotate({
    description:
      "Such as Favourites, Want to go, Starred, or one of the person's own.",
  }),
  places: Schema.Array(SavedPlace),
  shared: optional(Schema.Boolean),
});

export const listName = Text.annotate({
  description: "The list, such as Want to go or one of the person's own.",
});

export const listSaved = defineFunction({
  title: "List saved places (not offered)",
  ...looks({
    capability: "a person's saved places and lists",
    does: "The places a person saved, by list.",
    id: "google-maps::saved::list",
    route: BROWSER,
  }),
  input: Schema.Struct({ account, list: optional(listName) }),
  output: Schema.Struct({ lists: Schema.Array(List) }),
});

export const Label = Schema.Struct({
  address: Schema.String,
  label: Schema.String.annotate({
    description: "Home, Work, or the person's own.",
  }),
  location: optional(Location),
});

export const listLabels = defineFunction({
  title: "List labelled places (not offered)",
  ...looks({
    capability: "a person's Home, Work and labelled places",
    does: "The person's Home and Work addresses and the places they labelled.",
    id: "google-maps::labels::list",
    route: BROWSER,
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({ labels: Schema.Array(Label) }),
});

const Contribution = Schema.Struct({
  kind: Schema.Literals(["review", "photo", "edit"]),
  place_name: Schema.String,
  rating: optional(Schema.Int),
  text: optional(Schema.String),
  when: optional(Schema.String),
});

export const listContributions = defineFunction({
  title: "List your contributions (not offered)",
  ...looks({
    capability: "a person's own reviews, photos and edits",
    does: "The reviews, photos and edits the person contributed to Maps.",
    id: "google-maps::contributions::list",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    kind: optional(Schema.Literals(["review", "photo", "edit"])),
  }),
  output: Schema.Struct({ items: Schema.Array(Contribution) }),
});

const Visit = Schema.Struct({
  end: Schema.String,
  location: optional(Location),
  place_name: optional(Schema.String),
  start: Schema.String,
});

export const listHistory = defineFunction({
  title: "List what you searched (not offered)",
  ...looks({
    capability: "a person's search and directions history",
    does: "What the person searched for and got directions to in Maps, newest first.",
    id: "google-maps::history::list",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
    ),
  }),
  output: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["search", "directions", "place"]),
        text: Schema.String,
        when: optional(Schema.String),
      })
    ),
  }),
});

export const readTimeline = defineFunction({
  title: "Read your timeline (not offered)",
  ...looks({
    capability: "a person's Timeline",
    does: "Where the person was between two dates: visits and the trips between them.",
    id: "google-maps::timeline::read",
    route: EXPORT,
  }),
  input: Schema.Struct({
    account,
    from: Text.annotate({ description: "A date, such as 2026-11-01." }),
    to: Text.annotate({ description: "A date, inclusive." }),
  }),
  output: Schema.Struct({
    trips: Schema.Array(
      Schema.Struct({
        distance_meters: optional(Schema.Int),
        end: Schema.String,
        mode: optional(Schema.String),
        start: Schema.String,
      })
    ),
    visits: Schema.Array(Visit),
  }),
});

export const busyTimes = defineFunction({
  title: "Show busy times (not offered)",
  ...looks({
    capability: "a place's popular times",
    does: "How busy a place usually is by hour of each day, and how busy it is now.",
    id: "google-maps::places::busy-times",
    route: BROWSER,
  }),
  input: Schema.Struct({ account, place_id: PlaceId }),
  output: Schema.Struct({
    days: Schema.Array(
      Schema.Struct({
        day: Schema.String,
        hours: Schema.Array(
          Schema.Struct({
            busy_percent: Schema.Int,
            hour: Schema.Int,
          })
        ),
      })
    ),
    now_percent: optional(Schema.Int),
  }),
});

export const transitDepartures = defineFunction({
  title: "Show departures (not offered)",
  ...looks({
    capability: "live departures at a stop",
    does: "The next departures at a transit stop, with delays where Maps shows them.",
    id: "google-maps::transit::departures",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    stop: PlaceId.annotate({ description: "The stop's place id." }),
  }),
  output: Schema.Struct({
    departures: Schema.Array(
      Schema.Struct({
        expected: optional(Schema.String),
        headsign: optional(Schema.String),
        line: Schema.String,
        scheduled: Schema.String,
      })
    ),
  }),
});

export const sharedLocations = defineFunction({
  title: "List who shares a location (not offered)",
  ...looks({
    capability: "locations people share with the person",
    does: "Where the people who share their location with the person are, and when that was.",
    id: "google-maps::location-sharing::list",
    route: BROWSER,
  }),
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    people: Schema.Array(
      Schema.Struct({
        location: optional(Location),
        name: Schema.String,
        updated: optional(Schema.String),
      })
    ),
  }),
});

export const mapImage = defineFunction({
  title: "Get a picture of a map (not offered)",
  ...looks({
    capability: "a picture of the map",
    does: "A picture of the map around a point or a route, with markers, as a PNG.",
    id: "google-maps::maps::image",
    route: BYTES,
  }),
  input: Schema.Struct({
    account,
    center: Location,
    markers: optional(Schema.Array(Location).check(Schema.isMaxLength(20))),
    path: optional(
      Schema.String.annotate({ description: "A route's polyline to draw." })
    ),
    zoom: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 21, minimum: 0 }))
    ),
  }),
  output: Schema.Struct({
    content_type: Schema.String,
    data: Schema.String.annotate({ description: "The PNG, base64." }),
  }),
});
