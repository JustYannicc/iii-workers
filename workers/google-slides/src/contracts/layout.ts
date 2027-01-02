// Typed changes a person makes often in Google Slides beyond adding and moving things: skipping a
// slide, its background, grouping, alt text, stacking order, bullets and alignment, lines and
// YouTube videos. Each is one presentations.batchUpdate request.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Schema } from "effect";
import { change } from "google-suite/asking";

import {
  account,
  Cell,
  Changed,
  Created,
  Failure,
  newObjectId,
  ObjectId,
  objectId,
  pageId,
  placement,
  editedPresentationId,
  textRange,
  wholeSize,
} from "./shared.ts";

const Color = Schema.String.check(
  Schema.isPattern(/^#[0-9A-Fa-f]{6}$/u)
).annotate({ description: "As #RRGGBB." });

export const skipSlide = change({
  title: "Skip or show a slide",
  description:
    "Skips a slide when presenting, or stops skipping it. The slide stays in the deck.",
  error: Failure,
  id: "google-slides::slides::skip",
  input: Schema.Struct({
    account,
    presentation_id: editedPresentationId,
    skipped: Schema.Boolean,
    slide_id: objectId,
  }),
  output: Changed,
});

export const setBackground = change({
  title: "Set a slide's background",
  description:
    "Fills a slide's background with one colour, in place of a picture there.",
  error: Failure,
  id: "google-slides::slides::background",
  input: Schema.Struct({
    account,
    color: Color,
    presentation_id: editedPresentationId,
    slide_id: objectId,
  }),
  output: Changed,
});

export const groupObjects = change({
  title: "Group objects",
  description:
    "Groups two or more elements of one slide, so they move and scale together. Tables, videos and placeholders cannot be grouped.",
  error: Failure,
  id: "google-slides::objects::group",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    object_ids: Schema.Array(ObjectId).check(Schema.isMinLength(2)),
    presentation_id: editedPresentationId,
  }),
  output: Created,
});

export const ungroupObjects = change({
  title: "Ungroup objects",
  description: "Ungroups groups, keeping their members where they are.",
  error: Failure,
  id: "google-slides::objects::ungroup",
  input: Schema.Struct({
    account,
    group_ids: Schema.Array(ObjectId).check(Schema.isMinLength(1)),
    presentation_id: editedPresentationId,
  }),
  output: Changed,
});

export const setAltText = change({
  title: "Describe an object",
  description:
    "Sets the alt text of an element: its title and description, read by screen readers.",
  error: Failure,
  id: "google-slides::objects::alt-text",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    object_id: objectId,
    presentation_id: editedPresentationId,
    title: Schema.optionalKey(Schema.String),
  }).check(
    Schema.makeFilter((input) =>
      input.title === undefined && input.description === undefined
        ? "give title, description or both"
        : true
    )
  ),
  output: Changed,
});

export const orderObjects = change({
  title: "Bring objects forward or back",
  description:
    "Brings elements of one slide to the front or forward, or sends them backward or to the back.",
  error: Failure,
  id: "google-slides::objects::order",
  input: Schema.Struct({
    account,
    object_ids: Schema.Array(ObjectId).check(Schema.isMinLength(1)),
    operation: Schema.Literals(["front", "forward", "backward", "back"]),
    presentation_id: editedPresentationId,
  }),
  output: Changed,
});

export const setBullets = change({
  title: "Turn text into a list",
  description:
    "Makes the paragraphs of a shape or table cell a bulleted or numbered list, or plain paragraphs again: all of its text, or the range given. Leading tabs alone set each paragraph's level, so one that is nested in a list already needs them; they are removed, which moves later indexes. Straight after a list of the same preset, they join it.",
  error: Failure,
  id: "google-slides::text::bullets",
  input: Schema.Struct({
    account,
    cell: Cell,
    object_id: objectId,
    preset: Schema.Literals([
      "none",
      "BULLET_DISC_CIRCLE_SQUARE",
      "BULLET_DIAMONDX_ARROW3D_SQUARE",
      "BULLET_CHECKBOX",
      "BULLET_ARROW_DIAMOND_DISC",
      "BULLET_STAR_CIRCLE_SQUARE",
      "BULLET_ARROW3D_CIRCLE_SQUARE",
      "BULLET_LEFTTRIANGLE_DIAMOND_DISC",
      "BULLET_DIAMONDX_HOLLOWDIAMOND_SQUARE",
      "BULLET_DIAMOND_CIRCLE_SQUARE",
      "NUMBERED_DIGIT_ALPHA_ROMAN",
      "NUMBERED_DIGIT_ALPHA_ROMAN_PARENS",
      "NUMBERED_DIGIT_NESTED",
      "NUMBERED_UPPERALPHA_ALPHA_ROMAN",
      "NUMBERED_UPPERROMAN_UPPERALPHA_DIGIT",
      "NUMBERED_ZERODIGIT_ALPHA_ROMAN",
    ]).annotate({
      description:
        "Google's bullet glyphs, such as BULLET_DISC_CIRCLE_SQUARE or NUMBERED_DIGIT_ALPHA_ROMAN; none removes the bullets.",
    }),
    presentation_id: editedPresentationId,
    ...textRange,
  }),
  output: Changed,
});

export const alignText = change({
  title: "Align text",
  description:
    "Aligns the paragraphs of a shape or table cell: start, center, end or justified; all of its text, or the range given.",
  error: Failure,
  id: "google-slides::text::align",
  input: Schema.Struct({
    account,
    alignment: Schema.Literals(["start", "center", "end", "justified"]),
    cell: Cell,
    object_id: objectId,
    presentation_id: editedPresentationId,
    ...textRange,
  }),
  output: Changed,
});

export const createLine = change({
  title: "Add a line",
  description:
    "Draws a line on a slide inside the box given: straight from its top-left to its bottom-right corner, or a bent or curved connector.",
  error: Failure,
  id: "google-slides::lines::create",
  input: Schema.Struct({
    account,
    category: Schema.optionalKey(
      Schema.Literals(["straight", "bent", "curved"])
    ),
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: editedPresentationId,
    ...placement,
  }).check(wholeSize),
  output: Created,
});

export const createVideo = change({
  title: "Add a video",
  description:
    "Puts a YouTube video on a slide by its video id (the v= of its link). A video from Drive needs a Drive scope this worker does not ask for: google-slides::videos::create-from-drive says so.",
  error: Failure,
  id: "google-slides::videos::create",
  input: Schema.Struct({
    account,
    object_id: newObjectId,
    page_id: pageId,
    presentation_id: editedPresentationId,
    youtube_id: Schema.String.check(Schema.isPattern(/^[\w-]{6,20}$/u)),
    ...placement,
  }).check(wholeSize),
  output: Created,
});
