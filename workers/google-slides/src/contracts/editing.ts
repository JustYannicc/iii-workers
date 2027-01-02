// The functions that change a presentation's slides and elements. Each is one
// presentations.batchUpdate, which Google applies whole or not at all.
import { Schema } from "effect";
import { change, IN_HISTORY } from "google-suite/asking";
import { resets } from "google-suite/fields";

import { GoogleRequest, requestNames, saysResets } from "./requests.ts";
import {
  account,
  Changed,
  Created,
  Failure,
  GroupedElement,
  HISTORY,
  Index,
  newObjectId,
  ObjectId,
  ObjectNotFound,
  objectId,
  pageId,
  placement,
  Points,
  editedPresentationId,
  requiredRevisionId,
  revisionId,
  wholeSize,
} from "./shared.ts";

export const createPresentation = change({
  title: "Create a presentation",
  description:
    "Creates a Google Slides presentation with one blank title slide, in the account's Drive. The google-drive worker makes it, so that only the account can open it even where an organisation has new files start open to everyone in it: without that worker it fails with ServiceUnavailable, and without Google Drive turned on for the account with SignInRequired, whose link turns it on.",
  error: Failure,
  id: "google-slides::presentations::create",
  input: Schema.Struct({
    account,
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    edit_link: Schema.String,
    presentation_id: Schema.String,
    revision_id: revisionId,
    slide_ids: Schema.Array(Schema.String),
  }),
});

export const batchUpdate = change({
  title: "Make several changes at once",
  description:
    "Sends Google Slides' own batchUpdate requests, for a change no other function makes, such as {\"updateShapeProperties\": …}. Each request is one object named after its kind, as in Google's reference (developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request), with the fields Google documents; all are applied, or none. A change of style or properties changes what it names in fields, where * is every field; one named there without a value, or with an empty one, goes back to the default, which the call has to say in resets. replaceImage takes some effects of the old image off. Comments, charts from Google Sheets and videos from Drive are refused. A person can bring back an earlier version under File > Version history. A presentation published to the web shows the change there by itself.",
  error: Failure,
  id: "google-slides::presentations::batch-update",
  inputNames: requestNames,
  input: Schema.Struct({
    account,
    presentation_id: editedPresentationId,
    required_revision_id: requiredRevisionId,
    requests: Schema.Array(GoogleRequest).check(Schema.isMinLength(1)),
    resets,
  }).check(saysResets),
  output: Schema.Struct({
    presentation_id: Schema.String,
    replies: Schema.Array(Schema.Record(Schema.String, Schema.Json)).annotate({
      description:
        "One per request, in order; empty for a request that answers nothing.",
    }),
    revision_id: revisionId,
  }),
});

export const createSlide = change({
  title: "Add a slide",
  description:
    "Adds a slide to a Google Slides presentation, at the end unless insertion_index says where, on a predefined layout or one of the deck's own.",
  error: Failure,
  id: "google-slides::slides::create",
  input: Schema.Struct({
    account,
    insertion_index: Schema.optionalKey(
      Index.annotate({ description: "Where it goes, counted from 0." })
    ),
    layout: Schema.optionalKey(
      Schema.Literals([
        "BLANK",
        "CAPTION_ONLY",
        "TITLE",
        "TITLE_AND_BODY",
        "TITLE_AND_TWO_COLUMNS",
        "TITLE_ONLY",
        "SECTION_HEADER",
        "SECTION_TITLE_AND_DESCRIPTION",
        "ONE_COLUMN_TEXT",
        "MAIN_POINT",
        "BIG_NUMBER",
      ]).annotate({ description: "A predefined layout of the deck's master." })
    ),
    layout_id: Schema.optionalKey(
      ObjectId.annotate({
        description:
          "One of the deck's layouts, from google-slides::presentations::get; wins over layout.",
      })
    ),
    object_id: newObjectId,
    presentation_id: editedPresentationId,
  }),
  output: Created,
});

export const moveSlides = change({
  title: "Move slides",
  description:
    "Moves slides of a Google Slides presentation so that they start at insertion_index, keeping their order.",
  error: Failure,
  id: "google-slides::slides::move",
  input: Schema.Struct({
    account,
    insertion_index: Index.annotate({
      description: "Where the first one goes, counted from 0 before the move.",
    }),
    presentation_id: editedPresentationId,
    slide_ids: Schema.Array(ObjectId).check(Schema.isMinLength(1)),
  }),
  output: Changed,
});

export const deleteObject = change({
  title: "Delete a slide or object",
  description: `Deletes a slide or an element from a Google Slides presentation. Deleting a group deletes what is in it. ${HISTORY}`,
  error: Failure,
  id: "google-slides::objects::delete",
  input: Schema.Struct({
    account,
    object_id: objectId,
    presentation_id: editedPresentationId,
    required_revision_id: requiredRevisionId,
  }),
  keeps: IN_HISTORY,
  output: Changed,
});

export const duplicateObject = change({
  title: "Copy a slide or object",
  description:
    "Copies a slide or an element of a Google Slides presentation. A copied slide goes right after the original; a copied element sits on top of it.",
  error: Failure,
  id: "google-slides::objects::duplicate",
  input: Schema.Struct({
    account,
    object_id: objectId,
    presentation_id: editedPresentationId,
  }),
  output: Created,
});

export const transformObject = change({
  title: "Move or resize an object",
  description:
    "Moves or scales an element of a Google Slides presentation, keeping its top-left corner where it is unless x_pt or y_pt moves it. absolute (the default) puts it at x_pt, y_pt and sets its scale; relative moves it by x_pt, y_pt and multiplies its scale. What is not given is kept. An element inside a group fails with GroupedElement: transform the group.",
  error: Schema.Union([Failure, ObjectNotFound, GroupedElement]),
  id: "google-slides::objects::transform",
  input: Schema.Struct({
    account,
    mode: Schema.optionalKey(Schema.Literals(["absolute", "relative"])),
    object_id: objectId,
    presentation_id: editedPresentationId,
    scale_x: Schema.optionalKey(Schema.Finite),
    scale_y: Schema.optionalKey(Schema.Finite),
    x_pt: Schema.optionalKey(Points),
    y_pt: Schema.optionalKey(Points),
  }),
  output: Changed,
});

export const createImage = change({
  title: "Add a picture",
  description:
    "Puts an image on a slide of a Google Slides presentation, from a public https address: PNG, JPEG or GIF, under 50 MB. Google fetches it once. Without a size it keeps its own.",
  error: Failure,
  id: "google-slides::images::create",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: editedPresentationId,
    url: Schema.String.check(Schema.isPattern(/^https:\/\//u)).annotate({
      description: "Where Google fetches it; at most 2 kB.",
    }),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const createShape = change({
  title: "Add a shape or text box",
  description:
    "Puts a shape on a slide of a Google Slides presentation: a TEXT_BOX for text, or a RECTANGLE, ROUND_RECTANGLE, ELLIPSE, ARROW_EAST, STAR_5 or any other of Google's shape types. Add text with google-slides::text::insert.",
  error: Failure,
  id: "google-slides::shapes::create",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: editedPresentationId,
    shape_type: Schema.String.check(Schema.isPattern(/^[A-Z0-9_]+$/u)).annotate(
      {
        description: "Google's name for it, such as TEXT_BOX or RECTANGLE.",
      }
    ),
    ...placement,
    height_pt: Points,
    width_pt: Points,
  }),
  output: Created,
});

export const createTable = change({
  title: "Add a table",
  description:
    "Puts an empty table on a slide of a Google Slides presentation. Fill its cells with google-slides::text::insert and a cell.",
  error: Failure,
  id: "google-slides::tables::create",
  input: Schema.Struct({
    account,
    columns: Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })),
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: editedPresentationId,
    rows: Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })),
    ...placement,
  }).check(wholeSize),
  output: Created,
});
