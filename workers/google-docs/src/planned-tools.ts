import { Id } from "connect/service";
// What a person does in the Docs editor's Format and Tools menus, image options, tables, tabs and
// reactions that
// that no Google API offers. Each function has the input and output it will keep once iii's browser
// worker does it in the editor; until then it fails with NotOffered.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { approvalLine, cut, exact, line, nothing } from "person-approval/line";

import {
  account,
  documentId,
  Edited,
  editedFields,
  insertAt,
  plain,
  Position,
  segmentId,
  tabId,
  tableStart,
  target,
  documentTitle,
  placed,
} from "./fields.ts";
import { asksLater, BROWSER, Done, readsLater, runsLater } from "./planned.ts";
import { TabMade } from "./structure.ts";

const doc = { account, document_id: documentId };
const madeObject = Schema.Struct({ ...editedFields, object_id: Schema.String });
const points = Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0)));

export const insertImageFromDrive = runsLater({
  title: "Insert a Drive picture (not offered)",
  capability: "Insert > Image from Drive, Photos, the camera or an upload",
  id: "google-docs::images::insert-from-drive",
  input: Schema.Struct({
    ...target,
    file_id: Id.annotate({ description: "An image in Drive or Photos." }),
    height_pt: points,
    index: insertAt,
    width_pt: points,
  }),
  output: madeObject,
  reason:
    "The Docs API takes an image only by a public address that Google fetches; a Drive or Photos file has none unless it is shared publicly.",
  route: BROWSER,
});

const fraction = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);

export const editImage = runsLater({
  title: "Edit a picture (not offered)",
  capability: "Image options: alt text, size, crop, recolour, text wrapping",
  id: "google-docs::images::edit",
  input: Schema.Struct({
    ...plain,
    alt_text: Schema.optionalKey(Schema.String),
    crop: Schema.optionalKey(
      Schema.Struct({
        bottom: fraction,
        left: fraction,
        right: fraction,
        top: fraction,
      }).annotate({
        description: "How much to cut from each side, as a share of the image.",
      })
    ),
    height_pt: points,
    object_id: Schema.String,
    title: Schema.optionalKey(Schema.String),
    width_pt: points,
    wrap: Schema.optionalKey(
      Schema.Literals([
        "IN_LINE",
        "WRAP_TEXT",
        "BREAK_TEXT",
        "BEHIND_TEXT",
        "IN_FRONT_OF_TEXT",
      ])
    ),
  }),
  output: Edited,
  reason:
    "The Docs API can replace or remove an image but not change its alt text, size, crop, colour or wrapping.",
  route: BROWSER,
});

export const checkChecklistItem = runsLater({
  title: "Tick a checklist item (not offered)",
  capability: "Tick or untick a checklist item",
  id: "google-docs::checklists::check",
  input: Schema.Struct({
    ...target,
    checked: Schema.Boolean,
    index: Position.annotate({
      description: "Any index in the item's paragraph.",
    }),
    segment_id: segmentId,
  }),
  output: Edited,
  reason:
    "The Docs API makes checklists but has no field for whether an item is ticked.",
  route: BROWSER,
});

export const restartListNumbering = runsLater({
  title: "Restart a list's numbers (not offered)",
  capability: "Format > Bullets and numbering > Restart numbering",
  id: "google-docs::lists::restart-numbering",
  input: Schema.Struct({
    ...target,
    index: Position.annotate({
      description: "Any index in the paragraph to restart at.",
    }),
    start_at: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    ),
  }),
  output: Edited,
  reason: "The Docs API cannot restart or continue a numbered list's count.",
  route: BROWSER,
});

export const sortTable = runsLater({
  title: "Sort a table (not offered)",
  capability: "Sort a table by a column",
  id: "google-docs::tables::sort",
  input: Schema.Struct({
    ...target,
    column: Position,
    descending: Schema.optionalKey(Schema.Boolean),
    header_rows: Schema.optionalKey(
      Position.annotate({ description: "Rows at the top left in place." })
    ),
    segment_id: segmentId,
    table_start_index: tableStart,
  }),
  output: Edited,
  reason: "The Docs API has no request to sort a table's rows.",
  route: BROWSER,
});

export const duplicateTab = runsLater({
  title: "Copy a tab (not offered)",
  capability: "Duplicate a tab",
  id: "google-docs::tabs::duplicate",
  input: Schema.Struct({ ...doc, tab_id: Schema.String }),
  output: Schema.Struct({ ...editedFields, tab: TabMade }),
  reason: "The Docs API adds empty tabs only; it cannot copy one.",
  route: BROWSER,
});

export const { contract: addReaction, describe: describeAddReaction } =
  asksLater({
    title: "React with an emoji (not offered)",
    capability: "React with an emoji to text or a comment",
    id: "google-docs::reactions::add",
    input: Schema.Struct({
      ...doc,
      document_title: documentTitle,
      comment_id: Schema.optionalKey(Schema.String),
      emoji: Schema.String,
      end_index: Schema.optionalKey(Position),
      start_index: Schema.optionalKey(Position),
      tab_id: tabId,
    }).check(
      Schema.makeFilter(
        (input: {
          readonly comment_id?: string;
          readonly start_index?: number;
          readonly end_index?: number;
        }) =>
          (input.comment_id === undefined) !==
            (input.start_index === undefined ||
              input.end_index === undefined) ||
          "give comment_id, or start_index and end_index, not both"
      )
    ),
    line: (input) =>
      approvalLine(
        line`React with ${cut(input.emoji)} to ${input.comment_id === undefined ? line`characters ${input.start_index ?? 0} to ${input.end_index ?? 0}` : line`the comment ${exact(input.comment_id)}`} of the Google Doc ${exact(input.document_title)}${input.tab_id === undefined ? nothing : placed({ tab_id: input.tab_id })}: others in the document may see that`,
        { account: input.account }
      ),
    onBehalf: "sends",
    output: Done,
    reason: "The Docs API cannot read or add emoji reactions.",
    route: BROWSER,
  });

export const checkSpelling = readsLater({
  title: "Check spelling (not offered)",
  capability: "Tools > Spelling and grammar",
  id: "google-docs::spelling::check",
  input: Schema.Struct({ ...doc, tab_id: tabId }),
  output: Schema.Struct({
    issues: Schema.Array(
      Schema.Struct({
        end_index: Schema.Int,
        kind: Schema.Literals(["SPELLING", "GRAMMAR"]),
        start_index: Schema.Int,
        suggestions: Schema.Array(Schema.String),
        text: Schema.String,
      })
    ),
  }),
  reason: "No Google API offers Docs' spelling and grammar suggestions.",
  route: BROWSER,
});

const Made = Schema.Struct({
  document_id: Schema.String,
  web_link: Schema.String,
});

export const compareDocuments = runsLater({
  title: "Compare documents (not offered)",
  capability: "Tools > Compare documents",
  id: "google-docs::documents::compare",
  input: Schema.Struct({
    ...doc,
    other_document_id: Id.annotate({
      description: "The document to compare with.",
    }),
    title: Schema.optionalKey(Schema.String),
  }),
  output: Made,
  reason: "No Google API compares two documents into a third with suggestions.",
  route: BROWSER,
});

export const translateDocument = runsLater({
  title: "Translate a document (not offered)",
  capability: "Tools > Translate document",
  id: "google-docs::documents::translate",
  input: Schema.Struct({
    ...doc,
    language: Schema.String.annotate({
      description: "A language tag such as fr.",
    }),
    title: Schema.optionalKey(Schema.String),
  }),
  output: Made,
  reason: "No Google API makes Docs' translated copy of a document.",
  route: BROWSER,
});

export const insertCitation = runsLater({
  title: "Insert a citation (not offered)",
  capability: "Tools > Citations",
  id: "google-docs::citations::insert",
  input: Schema.Struct({
    ...target,
    index: insertAt,
    source: Schema.Record(Schema.String, Schema.Unknown).annotate({
      description:
        "The source as the Citations panel asks for it: type, authors, title, publisher, date, address.",
    }),
    style: Schema.optionalKey(Schema.Literals(["APA", "MLA", "CHICAGO"])),
  }),
  output: Edited,
  reason: "The Docs API has no request for citations or a bibliography.",
  route: BROWSER,
});

export const updatePreferences = runsLater({
  title: "Change your preferences (not offered)",
  capability:
    "Tools > Preferences: substitutions, smart quotes, automatic links",
  id: "google-docs::preferences::update",
  input: Schema.Struct({
    account,
    preferences: Schema.Record(Schema.String, Schema.Unknown).annotate({
      description:
        "As the Preferences dialog names them, such as smart quotes: false.",
    }),
  }),
  output: Done,
  reason: "No Google API reads or sets a person's Docs preferences.",
  route: BROWSER,
});

/** The editor-route functions of the Format and Tools menus, for the worker to serve. */
export const toolGaps = [
  insertImageFromDrive,
  editImage,
  checkChecklistItem,
  restartListNumbering,
  sortTable,
  duplicateTab,
  addReaction,
  checkSpelling,
  compareDocuments,
  translateDocument,
  insertCitation,
  updatePreferences,
] as const;
