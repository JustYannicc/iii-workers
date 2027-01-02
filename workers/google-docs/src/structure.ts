// The contracts of a document's make-up rather than its words: page setup, named styles,
// sections, headers, footers and footnotes, tabs, and images already in the document. Each is one
// Google Docs batchUpdate request.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { change, IN_HISTORY } from "google-suite/asking";

import {
  account,
  editedDocumentId,
  Edited,
  editedFields,
  Failure,
  HISTORY,
  fieldMask,
  insertAt,
  neverSuggested,
  plain,
  Position,
  rangeChecked,
  rangeFields,
  requiredRevisionId,
  styleChecked,
  styleOf,
  target,
} from "./fields.ts";

/** A document without a tab: tabs are what these change. */
const whole = {
  account,
  document_id: editedDocumentId,
  required_revision_id: requiredRevisionId,
  suggest: neverSuggested,
};

export const NamedStyleType = Schema.Literals([
  "NORMAL_TEXT",
  "TITLE",
  "SUBTITLE",
  "HEADING_1",
  "HEADING_2",
  "HEADING_3",
  "HEADING_4",
  "HEADING_5",
  "HEADING_6",
]);

const uri = Schema.String.check(
  Schema.isPattern(/^https?:\/\//u),
  Schema.isMaxLength(2048)
).annotate({ description: "A public http or https address of the image." });

export const updateDocumentStyle = change({
  title: "Change the page setup",
  description:
    "Sets up the pages of a Google Doc, or of one tab, as File > Page setup does: size, margins, background colour, and whether the first page or even pages get their own header and footer.",
  error: Failure,
  id: "google-docs::documents::update-style",
  input: Schema.Struct({
    ...plain,
    fields: fieldMask,
    style: styleOf(
      "DocumentStyle",
      '{ "marginTop": { "magnitude": 36, "unit": "PT" } } or { "useFirstPageHeaderFooter": true }'
    ),
  }).check(styleChecked),
  output: Edited,
});

export const updateNamedStyle = change({
  title: "Change a text style",
  description:
    "Changes what a named style such as Normal text or Heading 1 looks like across a Google Doc, as Format > Paragraph styles > Update to match does.",
  error: Failure,
  id: "google-docs::named-styles::update",
  input: Schema.Struct({
    ...plain,
    fields: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Which fields to set, such as textStyle.bold,paragraphStyle.alignment; namedStyleType is always added. Those given in text_style and paragraph_style when left out.",
      })
    ),
    named_style_type: NamedStyleType,
    paragraph_style: Schema.optionalKey(
      styleOf(
        "ParagraphStyle",
        '{ "spaceAbove": { "magnitude": 12, "unit": "PT" } }'
      )
    ),
    text_style: Schema.optionalKey(
      styleOf("TextStyle", '{ "fontSize": { "magnitude": 20, "unit": "PT" } }')
    ),
  }).check(
    Schema.makeFilter(
      (input: {
        readonly fields?: string;
        readonly paragraph_style?: object;
        readonly text_style?: object;
      }) =>
        input.fields !== undefined ||
        Object.keys(input.text_style ?? {}).length > 0 ||
        Object.keys(input.paragraph_style ?? {}).length > 0 ||
        "give text_style, paragraph_style or fields"
    )
  ),
  output: Edited,
});

export const insertSectionBreak = change({
  title: "Insert a section break",
  description:
    "Starts a new section of a Google Doc's body, on the next page or continuing on the same one, as Insert > Break > Section break does. A line break goes before it.",
  error: Failure,
  id: "google-docs::sections::insert",
  input: Schema.Struct({
    ...target,
    index: insertAt,
    type: Schema.optionalKey(
      Schema.Literals(["NEXT_PAGE", "CONTINUOUS"]).annotate({
        description: "NEXT_PAGE unless given.",
      })
    ),
  }),
  output: Edited,
});

export const updateSectionStyle = change({
  title: "Format a section",
  description:
    "Sets the columns, margins and page numbering of the sections of a Google Doc that overlap a range, as Format > Columns does. columnProperties is every column there is then.",
  error: Failure,
  id: "google-docs::sections::update-style",
  input: Schema.Struct({
    ...plain,
    ...rangeFields,
    fields: fieldMask,
    style: styleOf(
      "SectionStyle",
      '{ "columnProperties": [{}, {}] } for two columns, or { "marginLeft": { "magnitude": 36, "unit": "PT" } }'
    ),
  }).check(rangeChecked, styleChecked),
  output: Edited,
});

const sectionBreakIndex = Schema.optionalKey(
  Position.annotate({
    description:
      "The index of the section break that starts the section; the first section, and so the whole document unless others have their own, when left out.",
  })
);

const fillIt = (kind: string) =>
  `Fill it with google-docs::text::insert or google-docs::text::append and its ${kind}_id as segment_id. Google refuses a second one of the same kind.`;

export const createHeader = change({
  title: "Add a header",
  description: `Adds a header to a Google Doc, or to one section of it, as Insert > Headers and footers does. ${fillIt("header")}`,
  error: Failure,
  id: "google-docs::headers::create",
  input: Schema.Struct({ ...plain, section_break_index: sectionBreakIndex }),
  output: Schema.Struct({ ...editedFields, header_id: Schema.String }),
});

export const createFooter = change({
  title: "Add a footer",
  description: `Adds a footer to a Google Doc, or to one section of it, as Insert > Headers and footers does. ${fillIt("footer")}`,
  error: Failure,
  id: "google-docs::footers::create",
  input: Schema.Struct({ ...plain, section_break_index: sectionBreakIndex }),
  output: Schema.Struct({ ...editedFields, footer_id: Schema.String }),
});

export const deleteHeader = change({
  title: "Delete a header",
  description: `Removes a header from a Google Doc, with what it says. ${HISTORY}`,
  error: Failure,
  id: "google-docs::headers::delete",
  input: Schema.Struct({ ...plain, header_id: Schema.String }),
  keeps: IN_HISTORY,
  output: Edited,
});

export const deleteFooter = change({
  title: "Delete a footer",
  description: `Removes a footer from a Google Doc, with what it says. ${HISTORY}`,
  error: Failure,
  id: "google-docs::footers::delete",
  input: Schema.Struct({ ...plain, footer_id: Schema.String }),
  keeps: IN_HISTORY,
  output: Edited,
});

export const createFootnote = change({
  title: "Add a footnote",
  description:
    "Adds a footnote at an index of a Google Doc's body, as Insert > Footnote does. Write its text with google-docs::text::insert or google-docs::text::append and its footnote_id as segment_id.",
  error: Failure,
  id: "google-docs::footnotes::create",
  input: Schema.Struct({ ...target, index: insertAt }),
  output: Schema.Struct({ ...editedFields, footnote_id: Schema.String }),
});

const tabFields = {
  icon_emoji: Schema.optionalKey(
    Schema.String.annotate({
      description: "One emoji shown as the tab's icon.",
    })
  ),
  index: Schema.optionalKey(
    Position.annotate({
      description: "Where the tab goes among its siblings, from 0.",
    })
  ),
  parent_tab_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Nest the tab under this one; a top-level tab when left out.",
    })
  ),
  title: Schema.optionalKey(Schema.String),
};

export const TabMade = Schema.Struct({
  icon_emoji: Schema.NullOr(Schema.String),
  index: Schema.Int,
  nesting_level: Schema.Int,
  parent_tab_id: Schema.NullOr(Schema.String),
  tab_id: Schema.String,
  title: Schema.String,
});

export const createTab = change({
  title: "Add a tab",
  description:
    "Adds a tab to a Google Doc, as the + beside Document tabs does, at the top level or under another tab.",
  error: Failure,
  id: "google-docs::tabs::create",
  input: Schema.Struct({ ...whole, ...tabFields }),
  output: Schema.Struct({ ...editedFields, tab: TabMade }),
});

export const updateTab = change({
  title: "Change a tab",
  description:
    "Renames a tab of a Google Doc, gives it an icon, or moves it: to another position or under another tab.",
  error: Failure,
  id: "google-docs::tabs::update",
  input: Schema.Struct({ ...whole, ...tabFields, tab_id: Schema.String }).check(
    Schema.makeFilter(
      (input: Readonly<Record<string, unknown>>) =>
        ["title", "icon_emoji", "index", "parent_tab_id"].some(
          (field) => input[field] !== undefined
        ) || "give title, icon_emoji, index or parent_tab_id"
    )
  ),
  output: Edited,
});

export const deleteTab = change({
  title: "Delete a tab",
  description: `Deletes a tab of a Google Doc with everything in it, the tabs nested under it included. ${HISTORY}`,
  error: Failure,
  id: "google-docs::tabs::delete",
  input: Schema.Struct({ ...whole, tab_id: Schema.String }),
  keeps: IN_HISTORY,
  output: Edited,
});

export const replaceImage = change({
  title: "Replace a picture",
  description:
    "Replaces an image of a Google Doc with another from a public address, as Image options > Replace image does: the new one fills the old one's box, cropped to fit. Google takes some effects of the old image off.",
  error: Failure,
  id: "google-docs::images::replace",
  input: Schema.Struct({
    ...plain,
    object_id: Schema.String.annotate({
      description:
        "The image's id: inlineObjectId in google-docs::documents::get, or object_id from google-docs::images::insert.",
    }),
    uri,
  }),
  keeps:
    "The file's version history keeps the version with the old image, which a person who may edit the file can restore; this function takes only an image at a public address.",
  output: Edited,
});

export const deletePositionedObject = change({
  title: "Delete a placed object",
  description: `Removes an image placed beside the text (a positioned object, as opposed to one in line) from a Google Doc. An image in line is removed with google-docs::content::delete. ${HISTORY}`,
  error: Failure,
  id: "google-docs::positioned-objects::delete",
  input: Schema.Struct({ ...plain, object_id: Schema.String }),
  keeps: IN_HISTORY,
  output: Edited,
});
