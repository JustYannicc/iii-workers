// The contracts of edits of one kind: each is one Google Docs batchUpdate request. Indexes come
// from google-docs::documents::text or google-docs::documents::get; an edit moves the indexes after it.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";

import {
  account,
  documentId,
  Edited,
  editedFields,
  Failure,
  Index,
  namedRangeTarget,
  oneTarget,
  rangeChecked,
  styleChecked,
  rangeFields,
  requiredRevisionId,
  tabId,
  tabIds,
} from "./fields.ts";

const target = {
  account,
  document_id: documentId,
  required_revision_id: requiredRevisionId,
  tab_id: tabId,
};

const at = Schema.optionalKey(
  Index.annotate({
    description:
      "The index to insert at, inside an existing paragraph. The end of the body when left out.",
  })
);

const style = (example: string) =>
  Schema.Record(Schema.String, Schema.Unknown).annotate({
    description: `The style to set, in Google's own field names, such as ${example}.`,
  });

const fields = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Which fields of style to set, comma-separated, such as bold,italic; a field named here but left out of style is reset. The fields given in style when left out.",
  })
);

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

export const insertText = defineFunction({
  ...writes,
  description:
    "Inserts text into a Google Doc at an index; 1 is the start of the body. A line break in the text starts a new paragraph.",
  error: Failure,
  id: "google-docs::text::insert",
  input: Schema.Struct({ ...target, index: Index, text: Schema.String }),
  output: Edited,
});

export const appendText = defineFunction({
  ...writes,
  description:
    "Adds text at the end of a Google Doc's body, or of one tab. Start it with a line break to make it a paragraph of its own.",
  error: Failure,
  id: "google-docs::text::append",
  input: Schema.Struct({ ...target, text: Schema.String }),
  output: Edited,
});

export const replaceAllText = defineFunction({
  ...writes,
  description:
    "Replaces every occurrence of some text in a Google Doc, in every tab unless tab_ids says which.",
  error: Failure,
  id: "google-docs::text::replace-all",
  input: Schema.Struct({
    account,
    document_id: documentId,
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
    tab_ids: tabIds,
  }),
  output: Schema.Struct({
    ...editedFields,
    occurrences_changed: Schema.Int,
  }),
});

export const deleteContent = defineFunction({
  ...writes,
  description:
    "Deletes the content of a Google Doc between two indexes. Google refuses to delete part of a table or the body's last line break.",
  error: Failure,
  id: "google-docs::content::delete",
  input: Schema.Struct({ ...target, ...rangeFields }).check(rangeChecked),
  output: Edited,
});

export const updateTextStyle = defineFunction({
  ...writes,
  description:
    "Styles the text of a Google Doc between two indexes: bold, italic, size, colour, font, a link.",
  error: Failure,
  id: "google-docs::text::update-style",
  input: Schema.Struct({
    ...target,
    ...rangeFields,
    fields,
    style: style(
      '{ "bold": true, "fontSize": { "magnitude": 14, "unit": "PT" }, "link": { "url": "https://example.com" } }'
    ),
  }).check(rangeChecked, styleChecked),
  output: Edited,
});

export const updateParagraphStyle = defineFunction({
  ...writes,
  description:
    "Styles the paragraphs of a Google Doc that overlap a range: heading level, alignment, spacing, indents.",
  error: Failure,
  id: "google-docs::paragraphs::update-style",
  input: Schema.Struct({
    ...target,
    ...rangeFields,
    fields,
    style: style(
      '{ "namedStyleType": "HEADING_1" } or { "alignment": "CENTER" }'
    ),
  }).check(rangeChecked, styleChecked),
  output: Edited,
});

export const createBullets = defineFunction({
  ...writes,
  description:
    "Turns the paragraphs of a Google Doc that overlap a range into a bulleted or numbered list. Leading tabs set each paragraph's nesting level and are removed, which moves later indexes.",
  error: Failure,
  id: "google-docs::paragraphs::bullets",
  input: Schema.Struct({
    ...target,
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

export const insertTable = defineFunction({
  ...writes,
  description:
    "Inserts an empty table into a Google Doc. A line break goes before it, so it starts one index later; fill its cells with google-docs::text::insert at the indexes google-docs::documents::text then shows.",
  error: Failure,
  id: "google-docs::tables::insert",
  input: Schema.Struct({
    ...target,
    columns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    index: at,
    rows: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  output: Edited,
});

export const insertImage = defineFunction({
  ...writes,
  description:
    "Inserts an image into a Google Doc from a public address. Google fetches it once and keeps a copy: PNG, JPEG or GIF, under 50 MB and 25 megapixels. With one of width_pt and height_pt the other keeps the aspect ratio.",
  error: Failure,
  id: "google-docs::images::insert",
  input: Schema.Struct({
    ...target,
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

export const insertPageBreak = defineFunction({
  ...writes,
  description:
    "Inserts a page break into a Google Doc's body, followed by a line break. Not inside a table, header, footer or footnote.",
  error: Failure,
  id: "google-docs::page-breaks::insert",
  input: Schema.Struct({ ...target, index: at }),
  output: Edited,
});

export const createNamedRange = defineFunction({
  ...writes,
  description:
    "Names a range of a Google Doc so it can be found again after edits move its indexes. Names need not be unique.",
  error: Failure,
  id: "google-docs::named-ranges::create",
  input: Schema.Struct({
    ...target,
    ...rangeFields,
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }).check(rangeChecked),
  output: Schema.Struct({ ...editedFields, named_range_id: Schema.String }),
});

export const deleteNamedRange = defineFunction({
  ...writes,
  description:
    "Removes a name from a range of a Google Doc, by name (every range with it) or by id. The text stays.",
  error: Failure,
  id: "google-docs::named-ranges::delete",
  input: Schema.Struct({
    account,
    document_id: documentId,
    ...namedRangeTarget,
    required_revision_id: requiredRevisionId,
    tab_ids: tabIds,
  }).check(oneTarget),
  output: Edited,
});

export const replaceNamedRange = defineFunction({
  ...writes,
  description:
    "Replaces the content of named ranges of a Google Doc with text, by name (every range with it) or by id. A name nobody has changes nothing; an unknown id is refused.",
  error: Failure,
  id: "google-docs::named-ranges::replace",
  input: Schema.Struct({
    account,
    document_id: documentId,
    ...namedRangeTarget,
    required_revision_id: requiredRevisionId,
    tab_ids: tabIds,
    text: Schema.String,
  }).check(oneTarget),
  output: Edited,
});
