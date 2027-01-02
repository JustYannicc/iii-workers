// What a person changes in Google Maps that waits for another route, beside the reads in planned.ts.
// Each says what it will be: one that others see or that reaches a business asks the person first
// (`sends`), one that changes only their own things, and can be taken back, runs. Until its route is
// built each refuses with NeedsAnotherRoute, asks nobody and sends nothing.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import { FieldNotTaken } from "../asks.ts";
import { NeedsAnotherRoute } from "./errors.ts";
import { BROWSER, Label, listName, SavedPlace, waits } from "./planned.ts";
import type { Planned } from "./planned.ts";
import { account, Failure, PlaceId } from "./shared.ts";

const REFUSES =
  "The Maps Platform API does not offer it, and the route through a browser is not built.";

/** A place's id says nothing to a person, and a Maps Platform key is nobody's Google account. */
const PLACE =
  "Its input will then also take the place's name, held against Google, and as whom the person acts: today it has only the place's id and a key.";

const runsLater = (spec: Planned) => ({
  ...waits(spec),
  error: Schema.Union([Failure, FieldNotTaken, NeedsAnotherRoute]),
  onBehalf: "nobody_else" as const,
  refuses: REFUSES,
});

const asksLater = (spec: Planned) => ({
  ...waits(spec),
  approvalDescribe: describeId({ id: spec.id }),
  error: Schema.Union([
    Failure,
    FieldNotTaken,
    NeedsPersonApproval,
    NeedsAnotherRoute,
  ]),
  onBehalf: "sends" as const,
  refuses: REFUSES,
});

const optional = Schema.optionalKey;
const Text = Schema.NonEmptyString;

export const addSaved = defineFunction({
  title: "Save a place (not offered)",
  ...runsLater({
    capability: "saving a place to a list",
    does: "Saves a place to one of the person's lists, with a note if given. Whoever sees a shared list sees it there; it can be taken off again.",
    id: "google-maps::saved::add",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    list: listName,
    note: optional(Schema.String),
    place_id: PlaceId,
  }),
  output: Schema.Struct({
    before: Schema.NullOr(SavedPlace).annotate({
      description:
        "The place as that list had it, with its note; null when it was not there.",
    }),
    list: Schema.String,
    place_id: Schema.String,
  }),
});

export const removeSaved = defineFunction({
  title: "Remove a saved place (not offered)",
  ...runsLater({
    capability: "removing a saved place",
    does: "Takes a place off one of the person's lists, and hands back the place and its note, to save it again.",
    id: "google-maps::saved::remove",
    route: BROWSER,
  }),
  keeps:
    "The answer has the place and its note, and google-maps::saved::add saves it again.",
  input: Schema.Struct({ account, list: listName, place_id: PlaceId }),
  output: Schema.Struct({
    before: SavedPlace.annotate({
      description: "The place as the list had it, with its note.",
    }),
    list: Schema.String,
    place_id: Schema.String,
  }),
});

export const createList = defineFunction({
  title: "Create a list of places (not offered)",
  ...runsLater({
    capability: "making a list of places",
    does: "Makes a new list of places for the person, which nobody else sees until it is shared.",
    id: "google-maps::lists::create",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    description: optional(Schema.String),
    name: Text,
  }),
  output: Schema.Struct({ name: Schema.String }),
});

export const setLabel = defineFunction({
  title: "Label a place (not offered)",
  ...runsLater({
    capability: "setting Home, Work or a label",
    does: "Sets the person's Home or Work address, or labels a place, and hands back what had the label before.",
    id: "google-maps::labels::set",
    route: BROWSER,
  }),
  input: Schema.Struct({ account, address: Text, label: Text }),
  output: Schema.Struct({
    ...Label.fields,
    before: Schema.NullOr(Label).annotate({
      description: "What had that label before; null when nothing had.",
    }),
  }),
});

export const shareList = defineFunction({
  title: "Share a list of places (not offered)",
  ...asksLater({
    capability: "sharing a list of places",
    does: "Turns on a list's share link and returns it: whoever has it sees the list's places and notes.",
    id: "google-maps::lists::share",
    route: BROWSER,
  }),
  input: Schema.Struct({ account, name: listName }),
  output: Schema.Struct({ link: Schema.String, name: Schema.String }),
});

export const writeReview = defineFunction({
  title: "Write a review (not offered)",
  ...asksLater({
    capability: "writing a review",
    does: `Rates and reviews a place as the person, or replaces their review: everyone sees it under their name. ${PLACE}`,
    id: "google-maps::reviews::write",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    place_id: PlaceId,
    rating: Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })),
    text: optional(Schema.String),
  }),
  output: Schema.Struct({ place_id: Schema.String, rating: Schema.Int }),
});

export const uploadPhoto = defineFunction({
  title: "Add a photo of a place (not offered)",
  ...asksLater({
    capability: "adding a photo to a place",
    does: `Adds a photo to a place as the person: everyone sees it under their name, and where it was taken. ${PLACE}`,
    id: "google-maps::photos::upload",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    image_url: Text.annotate({ description: "Where the picture is." }),
    place_id: PlaceId,
  }),
  output: Schema.Struct({ place_id: Schema.String }),
});

export const suggestEdit = defineFunction({
  title: "Suggest a correction (not offered)",
  ...asksLater({
    capability: "suggesting an edit to a place",
    does: `Suggests a change to a place, such as new hours or that it closed, or adds a missing place: everyone sees it once Google accepts it. ${PLACE}`,
    id: "google-maps::places::suggest-edit",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    change: Text.annotate({
      description: "What is wrong or missing, in words.",
    }),
    place_id: optional(PlaceId),
  }),
  output: Schema.Struct({ submitted: Schema.Boolean }),
});

export const bookPlace = defineFunction({
  title: "Book a table or visit (not offered)",
  ...asksLater({
    capability: "booking through a place's page",
    does: `Books a table or an appointment where the place's Maps page offers it, as the person: the business gets their name. One that wants a card, a deposit or a prepayment is refused. ${PLACE}`,
    id: "google-maps::places::book",
    route: BROWSER,
  }),
  input: Schema.Struct({
    account,
    party_size: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 }))
    ),
    place_id: PlaceId,
    time: Text.annotate({ description: "When, as an RFC 3339 time." }),
  }),
  output: Schema.Struct({ confirmation: Schema.String }),
});

/** What the person approving each will read. They change nothing. */
export const describeShareList = describeContract(shareList);
export const describeWriteReview = describeContract(writeReview);
export const describeUploadPhoto = describeContract(uploadPhoto);
export const describeSuggestEdit = describeContract(suggestEdit);
export const describeBookPlace = describeContract(bookPlace);
