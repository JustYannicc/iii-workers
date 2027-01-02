// The contracts of edits of one kind: each is one Google Docs batchUpdate request. Indexes come
// from google-docs::documents::text or google-docs::documents::get; an edit moves the indexes after it.
import { Schema } from "effect";
import { change, IN_HISTORY } from "google-suite/asking";

import {
  account,
  editedDocumentId,
  Edited,
  editedFields,
  Failure,
  HISTORY,
  fieldMask as fields,
  inSegment,
  insertIndex,
  insertAt as at,
  namedRangeTarget,
  plainInSegment,
  oneTarget,
  rangeChecked,
  rangeFields,
  requiredRevisionId,
  styleChecked,
  styleOf as style,
  neverSuggested,
  suggest,
  tabIds,
  target,
} from "./fields.ts";

export const BulletPreset = Schema.Literals([
  "BULLET_DISC_CIRCLE_SQUARE",
  "BULLET_DIAMONDX_ARROW3D_SQUARE",
  "BULLET_CHECKBOX",
  "BULLET_ARROW_DIAMOND_DISC",
  "BULLET_STAR_CIRCLE_SQUARE",
  "BULLET_ARROW3D_CIRCLE_SQUARE",
  "BULLET_LEFTTRIANGLE_DIAMOND_DISC",
  "BULLET_DIAMONDX_HOLLOWDIAMOND_SQUARE",
  "BULLET_DIAMOND_CIRCLE_SQUARE",
  "NUMBERED_DECIMAL_ALPHA_ROMAN",
  "NUMBERED_DECIMAL_ALPHA_ROMAN_PARENS",
  "NUMBERED_DECIMAL_NESTED",
  "NUMBERED_UPPERALPHA_ALPHA_ROMAN",
  "NUMBERED_UPPERROMAN_UPPERALPHA_DECIMAL",
  "NUMBERED_ZERODECIMAL_ALPHA_ROMAN",
]);

export const insertText = change({
  title: "Insert text",
  description:
    "Inserts text into a Google Doc at an index; 1 is the start of the body. A line break in the text starts a new paragraph.",
  error: Failure,
  id: "google-docs::text::insert",
  input: Schema.Struct({
    ...inSegment,
    index: insertIndex,
    text: Schema.String,
  }),
  output: Edited,
});

export const appendText = change({
  title: "Add text at the end",
  description:
    "Adds text at the end of a Google Doc's body, or of one tab. Start it with a line break to make it a paragraph of its own.",
  error: Failure,
  id: "google-docs::text::append",
  input: Schema.Struct({ ...inSegment, text: Schema.String }),
  output: Edited,
});

export const replaceAllText = change({
  title: "Replace text everywhere",
  description:
    "Replaces every occurrence of some text in a Google Doc, in every tab unless tab_ids says which.",
  error: Failure,
  id: "google-docs::text::replace-all",
  input: Schema.Struct({
    account,
    document_id: editedDocumentId,
    find: Schema.String.check(Schema.isMinLength(1)),
    match_case: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "false unless given." })
    ),
    regex: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "find is a regular expression (RE2), false unless given.",
      })
    ),
    replace_with: Schema.String,
    required_revision_id: requiredRevisionId,
    suggest,
    tab_ids: tabIds,
  }),
  keeps: IN_HISTORY,
  output: Schema.Struct({
    ...editedFields,
    occurrences_changed: Schema.Int,
  }),
});

export const deleteContent = change({
  title: "Delete part of a document",
  description: `Deletes the content of a Google Doc between two indexes. Google refuses to delete part of a table or the body's last line break. Across the end of a paragraph the two become one, which can change its style, its list, and images and bookmarks beside it. ${HISTORY}`,
  error: Failure,
  id: "google-docs::content::delete",
  input: Schema.Struct({ ...inSegment, ...rangeFields }).check(rangeChecked),
  keeps: IN_HISTORY,
  output: Edited,
});

export const updateTextStyle = change({
  title: "Format text",
  description:
    "Styles the text of a Google Doc between two indexes: bold, italic, size, colour, font, a link. Google gives a new link its own colour and an underline unless the call sets them, moves a link the range overlaps to the new address, and gives text whose link is taken off the style of the text before it.",
  error: Failure,
  id: "google-docs::text::update-style",
  input: Schema.Struct({
    ...inSegment,
    ...rangeFields,
    fields,
    style: style(
      "TextStyle",
      '{ "bold": true, "fontSize": { "magnitude": 14, "unit": "PT" }, "link": { "url": "https://example.com" } }'
    ),
  }).check(rangeChecked, styleChecked),
  output: Edited,
});

export const updateParagraphStyle = change({
  title: "Format paragraphs",
  description:
    "Styles the paragraphs of a Google Doc that overlap a range: heading level, alignment, spacing, indents. Google changes other parts of a paragraph's style with its heading level, before those the call gives.",
  error: Failure,
  id: "google-docs::paragraphs::update-style",
  input: Schema.Struct({
    ...inSegment,
    ...rangeFields,
    fields,
    style: style(
      "ParagraphStyle",
      '{ "namedStyleType": "HEADING_1" } or { "alignment": "CENTER" }'
    ),
  }).check(rangeChecked, styleChecked),
  output: Edited,
});

export const createBullets = change({
  title: "Turn paragraphs into a list",
  description:
    "Turns the paragraphs of a Google Doc that overlap a range into a bulleted or numbered list. Leading tabs alone set each paragraph's nesting level, so one that is nested in a list already needs them; they are removed, which moves later indexes.",
  error: Failure,
  id: "google-docs::paragraphs::bullets",
  input: Schema.Struct({
    ...inSegment,
    ...rangeFields,
    preset: Schema.optionalKey(
      BulletPreset.annotate({
        description:
          "The kind of list: BULLET_* for bullets, NUMBERED_* for numbers. BULLET_DISC_CIRCLE_SQUARE when left out.",
      })
    ),
  }).check(rangeChecked),
  output: Edited,
});

export const removeBullets = change({
  title: "Turn a list into paragraphs",
  description:
    "Takes the paragraphs of a Google Doc that overlap a range out of their list, keeping their indent.",
  error: Failure,
  id: "google-docs::paragraphs::remove-bullets",
  input: Schema.Struct({ ...inSegment, ...rangeFields }).check(rangeChecked),
  keeps:
    "The text and its indent stay, google-docs::paragraphs::bullets makes a list of it again, and the file's version history keeps the list as it was.",
  output: Edited,
});

export const insertTable = change({
  title: "Insert a table",
  description:
    "Inserts an empty table into a Google Doc. A line break goes before it, so it starts one index later; fill its cells with google-docs::text::insert at the indexes google-docs::documents::text then shows.",
  error: Failure,
  id: "google-docs::tables::insert",
  input: Schema.Struct({
    ...inSegment,
    columns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    index: at,
    rows: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  output: Edited,
});

export const insertImage = change({
  title: "Insert a picture",
  description:
    "Inserts an image into a Google Doc from a public address. Google fetches it once and keeps a copy: PNG, JPEG or GIF, under 50 MB and 25 megapixels. With one of width_pt and height_pt the other keeps the aspect ratio.",
  error: Failure,
  id: "google-docs::images::insert",
  input: Schema.Struct({
    ...inSegment,
    height_pt: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
    index: at,
    uri: Schema.String.check(
      Schema.isPattern(/^https?:\/\//u),
      Schema.isMaxLength(2048)
    ).annotate({ description: "A public http or https address of the image." }),
    width_pt: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  }),
  output: Schema.Struct({
    ...editedFields,
    object_id: Schema.NullOr(Schema.String).annotate({
      description: "The id of the image in the document.",
    }),
  }),
});

export const insertPageBreak = change({
  title: "Insert a page break",
  description:
    "Inserts a page break into a Google Doc's body, followed by a line break. Not inside a table, header, footer or footnote.",
  error: Failure,
  id: "google-docs::page-breaks::insert",
  input: Schema.Struct({ ...target, index: at }),
  output: Edited,
});

export const createNamedRange = change({
  title: "Name a part of the text",
  description:
    "Names a range of a Google Doc so it can be found again after edits move its indexes. Names need not be unique, and every person and app with access to the document can read them.",
  error: Failure,
  id: "google-docs::named-ranges::create",
  input: Schema.Struct({
    ...plainInSegment,
    ...rangeFields,
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }).check(rangeChecked),
  output: Schema.Struct({ ...editedFields, named_range_id: Schema.String }),
});

export const deleteNamedRange = change({
  title: "Remove the name of a part",
  description:
    "Removes a name from a range of a Google Doc, by name (every range with it) or by id. The text stays. It answers the ranges it removed in before, which google-docs::named-ranges::create makes again, under new ids.",
  error: Failure,
  id: "google-docs::named-ranges::delete",
  input: Schema.Struct({
    account,
    document_id: editedDocumentId,
    ...namedRangeTarget,
    required_revision_id: requiredRevisionId,
    suggest: neverSuggested,
    tab_ids: tabIds,
  }).check(oneTarget),
  keeps:
    "The text stays, and it answers each range it took the name from in before, which google-docs::named-ranges::create names again under a new id.",
  output: Schema.Struct({
    ...editedFields,
    before: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        named_range_id: Schema.String,
        ranges: Schema.Array(
          Schema.Struct({
            end_index: Schema.Int,
            segment_id: Schema.NullOr(Schema.String),
            start_index: Schema.Int,
            tab_id: Schema.String,
          })
        ),
      })
    ),
  }),
});

export const replaceNamedRange = change({
  title: "Replace a named part",
  description: `Replaces the content of named ranges of a Google Doc with text, by name (every range with it) or by id. A name nobody has changes nothing; an unknown id is refused. Where a named range is in several parts, the text goes into the first, and Google deletes the others with their content. ${HISTORY}`,
  error: Failure,
  id: "google-docs::named-ranges::replace",
  input: Schema.Struct({
    account,
    document_id: editedDocumentId,
    ...namedRangeTarget,
    required_revision_id: requiredRevisionId,
    suggest,
    tab_ids: tabIds,
    text: Schema.String,
  }).check(oneTarget),
  keeps: IN_HISTORY,
  output: Edited,
});
