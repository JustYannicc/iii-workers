// The functions that change text: in a shape or a table cell, across the deck, its paragraphs,
// and a slide's speaker notes.
import { Schema } from "effect";
import { change, IN_HISTORY } from "google-suite/asking";

import {
  account,
  Cell,
  Changed,
  Failure,
  HISTORY,
  Index,
  ObjectId,
  ObjectNotFound,
  objectId,
  Points,
  editedPresentationId,
  textRange,
} from "./shared.ts";

export const insertText = change({
  title: "Insert text",
  description:
    "Inserts text into a shape or a table cell of a Google Slides presentation, at the start unless insertion_index says where. A newline starts a new paragraph.",
  error: Failure,
  id: "google-slides::text::insert",
  input: Schema.Struct({
    account,
    cell: Cell,
    insertion_index: Schema.optionalKey(Index),
    object_id: objectId,
    presentation_id: editedPresentationId,
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Changed,
});

export const deleteText = change({
  title: "Delete text",
  description: `Deletes text from a shape or a table cell of a Google Slides presentation: all of it, or the range given. Across the end of a paragraph the two become one, which can change its style and its list. ${HISTORY}`,
  error: Failure,
  id: "google-slides::text::delete",
  input: Schema.Struct({
    account,
    cell: Cell,
    object_id: objectId,
    presentation_id: editedPresentationId,
    ...textRange,
  }),
  keeps: IN_HISTORY,
  output: Changed,
});

export const replaceText = change({
  title: "Replace text everywhere",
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
    presentation_id: editedPresentationId,
    replace_with: Schema.String,
    slide_ids: Schema.optionalKey(
      Schema.Array(ObjectId).annotate({
        description: "Only on these slides; every slide unless given.",
      })
    ),
  }),
  keeps: IN_HISTORY,
  output: Schema.Struct({
    ...Changed.fields,
    occurrences_changed: Schema.Int,
  }),
});

export const styleText = change({
  title: "Format text",
  description:
    "Styles text in a shape or a table cell of a Google Slides presentation: all of it, or the range given. Only the style fields given change, except that Google gives a new link its own colour and an underline unless the call sets them, moves a link the range overlaps to the new address, and styles the bullet of a list paragraph the range covers whole like its text.",
  error: Failure,
  id: "google-slides::text::style",
  input: Schema.Struct({
    account,
    cell: Cell,
    object_id: objectId,
    presentation_id: editedPresentationId,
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

export const updateNotes = change({
  title: "Write speaker notes",
  description: `Replaces the speaker notes of a slide of a Google Slides presentation, which whoever can open it can read. An empty text clears them. text is all of the notes as they shall be. What stands between the first and the last word that differs from the notes there is put in anew: it loses its bold and links, and Google gives it the look of the text beside it. The rest keeps them, but where paragraphs go, their lists can change too. Notes with a slide number Google fills in are put in anew whole, and the number is plain text then. ${HISTORY}`,
  error: Schema.Union([Failure, ObjectNotFound]),
  id: "google-slides::notes::update",
  input: Schema.Struct({
    account,
    presentation_id: editedPresentationId,
    slide_id: objectId,
    text: Schema.String,
  }),
  output: Schema.Struct({
    ...Changed.fields,
    before: Schema.Struct({ text: Schema.String }).annotate({
      description: "The notes as they were, without bold, links and lists.",
    }),
    notes_object_id: Schema.String,
  }),
});
