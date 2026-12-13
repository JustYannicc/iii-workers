// The functions that read a presentation and change nothing.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  objectId,
  PageSummary,
  presentationId,
} from "./shared.ts";

export const getPresentation = defineFunction({
  ...reads,
  description:
    "Describes a Google Slides presentation: its title, page size, layouts, and each slide's elements with their kind, position, size and the start of their text. Use the object ids it gives to change the deck. Long decks are cut after slideLimit slides (50 unless changed); read the rest with google-slides::pages::get.",
  error: Failure,
  id: "google-slides::presentations::get",
  input: Schema.Struct({ account, presentation_id: presentationId }),
  output: Schema.Struct({
    edit_link: Schema.String,
    height_pt: Schema.NullOr(Schema.Finite),
    layouts: Schema.Array(
      Schema.Struct({
        display_name: Schema.NullOr(Schema.String),
        name: Schema.NullOr(Schema.String).annotate({
          description: "Such as TITLE_AND_BODY.",
        }),
        object_id: Schema.String,
      })
    ),
    locale: Schema.NullOr(Schema.String),
    presentation_id: Schema.String,
    revision_id: Schema.NullOr(Schema.String),
    slide_count: Schema.Int,
    slides: Schema.Array(PageSummary),
    slides_truncated: Schema.Boolean.annotate({
      description:
        "More slides than the slideLimit setting: the rest are left out.",
    }),
    title: Schema.String,
    width_pt: Schema.NullOr(Schema.Finite),
  }),
});

export const readPresentation = defineFunction({
  ...reads,
  description:
    "Reads the text of a Google Slides presentation, slide by slide in order: the text of each shape and table cell with its object id, and each slide's speaker notes.",
  error: Failure,
  id: "google-slides::presentations::read",
  input: Schema.Struct({ account, presentation_id: presentationId }),
  output: Schema.Struct({
    presentation_id: Schema.String,
    slides: Schema.Array(
      Schema.Struct({
        notes: Schema.NullOr(Schema.String),
        notes_object_id: Schema.NullOr(Schema.String),
        object_id: Schema.String,
        texts: Schema.Array(
          Schema.Struct({
            column: Schema.NullOr(Schema.Int),
            object_id: Schema.String,
            row: Schema.NullOr(Schema.Int),
            text: Schema.String,
          })
        ),
      })
    ),
    title: Schema.String,
    truncated: Schema.Boolean.annotate({
      description:
        "The text was longer than the textLimit setting (100,000 characters unless changed) and was cut there.",
    }),
  }),
});

export const getPage = defineFunction({
  ...reads,
  description:
    "Describes one page of a Google Slides presentation, a slide, layout or master, by its object id: its elements with their kind, position, size and the start of their text.",
  error: Failure,
  id: "google-slides::pages::get",
  input: Schema.Struct({
    account,
    page_id: objectId,
    presentation_id: presentationId,
  }),
  output: PageSummary,
});

export const getThumbnail = defineFunction({
  ...reads,
  description:
    "Renders a slide as a PNG and answers the image itself, base64-encoded: at most 8 MB of PNG, or it fails with UnexpectedAnswer (a large one is about 1600 pixels wide and well under that). Each one counts as an expensive read against Google's quota.",
  error: Failure,
  id: "google-slides::pages::thumbnail",
  input: Schema.Struct({
    account,
    page_id: objectId,
    presentation_id: presentationId,
    size: Schema.optionalKey(
      Schema.Literals(["small", "medium", "large"]).annotate({
        description:
          "small is 200 pixels wide, medium 800, large 1600; Google's default unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    base64: Schema.String.annotate({ description: "The PNG's bytes." }),
    height: Schema.Int,
    mime_type: Schema.Literal("image/png"),
    width: Schema.Int,
  }),
});
