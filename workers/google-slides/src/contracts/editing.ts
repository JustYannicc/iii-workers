// The functions that change a presentation. Each is one presentations.batchUpdate, which Google
// applies whole or not at all.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  Cell,
  Changed,
  Created,
  Failure,
  GroupedElement,
  newObjectId,
  ObjectId,
  ObjectNotFound,
  objectId,
  Points,
  presentationId,
  revisionId,
} from "./shared.ts";

const requiredRevisionId = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Change only if the presentation is still at this revision (a revision_id from an earlier answer); Google refuses it otherwise.",
  })
);

const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const pageId = ObjectId.annotate({
  description: "The slide to put it on.",
});

/** Where an element goes on its slide, and how big it is. */
const placement = {
  height_pt: Schema.optionalKey(Points),
  width_pt: Schema.optionalKey(Points),
  x_pt: Schema.optionalKey(
    Points.annotate({
      description:
        "From the slide's left edge, in points; 0 when only y_pt is given. Without either, Google picks the place.",
    })
  ),
  y_pt: Schema.optionalKey(
    Points.annotate({
      description:
        "From the slide's top edge, in points; 0 when only x_pt is given. Without either, Google picks the place.",
    })
  ),
};

/** A size is both lengths or neither. */
const wholeSize = Schema.makeFilter(
  (input: { readonly width_pt?: number; readonly height_pt?: number }) =>
    (input.width_pt === undefined) === (input.height_pt === undefined)
      ? true
      : "give both width_pt and height_pt, or neither"
);

const textRange = {
  end_index: Schema.optionalKey(
    Index.annotate({
      description:
        "Where the range ends, exclusive; the end of the text unless given.",
    })
  ),
  start_index: Schema.optionalKey(
    Index.annotate({
      description:
        "Where the range starts, counted from 0; the start unless given.",
    })
  ),
};

export const createPresentation = defineFunction({
  ...writes,
  description:
    "Creates a Google Slides presentation with one blank title slide, in the account's Drive.",
  error: Failure,
  id: "google-slides::presentations::create",
  input: Schema.Struct({ account, title: Schema.String }),
  output: Schema.Struct({
    edit_link: Schema.String,
    presentation_id: Schema.String,
    revision_id: revisionId,
    slide_ids: Schema.Array(Schema.String),
  }),
});

export const batchUpdate = defineFunction({
  ...writes,
  description:
    "Sends Google Slides' own batchUpdate requests, for a change no other function makes, such as {\"updateShapeProperties\": …}. Each request is one object named after its kind, as in Google's reference; all are applied, or none.",
  error: Failure,
  id: "google-slides::presentations::batch-update",
  input: Schema.Struct({
    account,
    presentation_id: presentationId,
    required_revision_id: requiredRevisionId,
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Json)).check(
      Schema.isMinLength(1)
    ),
  }),
  output: Schema.Struct({
    presentation_id: Schema.String,
    replies: Schema.Array(Schema.Record(Schema.String, Schema.Json)).annotate({
      description:
        "One per request, in order; empty for a request that answers nothing.",
    }),
    revision_id: revisionId,
  }),
});

export const createSlide = defineFunction({
  ...writes,
  description:
    "Adds a slide to a Google Slides presentation, at the end unless insertion_index says where, on a predefined layout or one of the deck's own.",
  error: Failure,
  id: "google-slides::google-slides::create",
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
    presentation_id: presentationId,
  }),
  output: Created,
});

export const moveSlides = defineFunction({
  ...writes,
  description:
    "Moves slides of a Google Slides presentation so that they start at insertion_index, keeping their order.",
  error: Failure,
  id: "google-slides::google-slides::move",
  input: Schema.Struct({
    account,
    insertion_index: Index.annotate({
      description: "Where the first one goes, counted from 0 before the move.",
    }),
    presentation_id: presentationId,
    slide_ids: Schema.Array(ObjectId).check(Schema.isMinLength(1)),
  }),
  output: Changed,
});

export const deleteObject = defineFunction({
  ...writes,
  description:
    "Deletes a slide or an element from a Google Slides presentation. Deleting a group deletes what is in it.",
  error: Failure,
  id: "google-slides::objects::delete",
  input: Schema.Struct({
    account,
    object_id: objectId,
    presentation_id: presentationId,
    required_revision_id: requiredRevisionId,
  }),
  output: Changed,
});

export const duplicateObject = defineFunction({
  ...writes,
  description:
    "Copies a slide or an element of a Google Slides presentation. A copied slide goes right after the original; a copied element sits on top of it.",
  error: Failure,
  id: "google-slides::objects::duplicate",
  input: Schema.Struct({
    account,
    object_id: objectId,
    presentation_id: presentationId,
  }),
  output: Created,
});

export const transformObject = defineFunction({
  ...writes,
  description:
    "Moves or scales an element of a Google Slides presentation, keeping its top-left corner where it is unless x_pt or y_pt moves it. absolute (the default) puts it at x_pt, y_pt and sets its scale; relative moves it by x_pt, y_pt and multiplies its scale. What is not given is kept. An element inside a group fails with GroupedElement: transform the group.",
  error: Schema.Union([Failure, ObjectNotFound, GroupedElement]),
  id: "google-slides::objects::transform",
  input: Schema.Struct({
    account,
    mode: Schema.optionalKey(Schema.Literals(["absolute", "relative"])),
    object_id: objectId,
    presentation_id: presentationId,
    scale_x: Schema.optionalKey(Schema.Finite),
    scale_y: Schema.optionalKey(Schema.Finite),
    x_pt: Schema.optionalKey(Points),
    y_pt: Schema.optionalKey(Points),
  }),
  output: Changed,
});

export const createImage = defineFunction({
  ...writes,
  description:
    "Puts an image on a slide of a Google Slides presentation, from a public https address: PNG, JPEG or GIF, under 50 MB. Google fetches it once. Without a size it keeps its own.",
  error: Failure,
  id: "google-slides::images::create",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: presentationId,
    url: Schema.String.check(Schema.isPattern(/^https:\/\//u)).annotate({
      description: "Where Google fetches it; at most 2 kB.",
    }),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const createShape = defineFunction({
  ...writes,
  description:
    "Puts a shape on a slide of a Google Slides presentation: a TEXT_BOX for text, or a RECTANGLE, ROUND_RECTANGLE, ELLIPSE, ARROW_EAST, STAR_5 or any other of Google's shape types. Add text with google-slides::text::insert.",
  error: Failure,
  id: "google-slides::shapes::create",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: presentationId,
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

export const createTable = defineFunction({
  ...writes,
  description:
    "Puts an empty table on a slide of a Google Slides presentation. Fill its cells with google-slides::text::insert and a cell.",
  error: Failure,
  id: "google-slides::tables::create",
  input: Schema.Struct({
    account,
    columns: Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })),
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: presentationId,
    rows: Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })),
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const insertText = defineFunction({
  ...writes,
  description:
    "Inserts text into a shape or a table cell of a Google Slides presentation, at the start unless insertion_index says where. A newline starts a new paragraph.",
  error: Failure,
  id: "google-slides::text::insert",
  input: Schema.Struct({
    account,
    cell: Cell,
    insertion_index: Schema.optionalKey(Index),
    object_id: objectId,
    presentation_id: presentationId,
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Changed,
});

export const deleteText = defineFunction({
  ...writes,
  description:
    "Deletes text from a shape or a table cell of a Google Slides presentation: all of it, or the range given.",
  error: Failure,
  id: "google-slides::text::delete",
  input: Schema.Struct({
    account,
    cell: Cell,
    object_id: objectId,
    presentation_id: presentationId,
    ...textRange,
  }),
  output: Changed,
});

export const replaceText = defineFunction({
  ...writes,
  description:
    "Replaces every occurrence of some text across a Google Slides presentation, or only on the slides given.",
  error: Failure,
  id: "google-slides::text::replace",
  input: Schema.Struct({
    account,
    find: Schema.String.check(Schema.isMinLength(1)),
    match_case: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "false unless given." })
    ),
    presentation_id: presentationId,
    replace_with: Schema.String,
    slide_ids: Schema.optionalKey(
      Schema.Array(ObjectId).annotate({
        description: "Only on these slides; every slide unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    ...Changed.fields,
    occurrences_changed: Schema.Int,
  }),
});

export const styleText = defineFunction({
  ...writes,
  description:
    "Styles text in a shape or a table cell of a Google Slides presentation: all of it, or the range given. Only the style fields given change.",
  error: Failure,
  id: "google-slides::text::style",
  input: Schema.Struct({
    account,
    cell: Cell,
    object_id: objectId,
    presentation_id: presentationId,
    style: Schema.Struct({
      bold: Schema.optionalKey(Schema.Boolean),
      color: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)).annotate({
          description: "The text colour, as #RRGGBB.",
        })
      ),
      font_family: Schema.optionalKey(
        Schema.String.annotate({ description: "Such as Arial or Roboto." })
      ),
      font_size_pt: Schema.optionalKey(Points.check(Schema.isGreaterThan(0))),
      italic: Schema.optionalKey(Schema.Boolean),
      link_url: Schema.optionalKey(
        Schema.String.annotate({ description: "Makes the text a link." })
      ),
      strikethrough: Schema.optionalKey(Schema.Boolean),
      underline: Schema.optionalKey(Schema.Boolean),
    })
      .check(
        Schema.makeFilter((style: Readonly<Record<string, unknown>>) =>
          Object.values(style).some((value) => value !== undefined)
            ? true
            : "give at least one style field"
        )
      )
      .annotate({ description: "At least one field." }),
    ...textRange,
  }),
  output: Changed,
});

export const updateNotes = defineFunction({
  ...writes,
  description:
    "Replaces the speaker notes of a slide of a Google Slides presentation. An empty text clears them.",
  error: Schema.Union([Failure, ObjectNotFound]),
  id: "google-slides::notes::update",
  input: Schema.Struct({
    account,
    presentation_id: presentationId,
    slide_id: objectId,
    text: Schema.String,
  }),
  output: Schema.Struct({
    ...Changed.fields,
    notes_object_id: Schema.String,
  }),
});
