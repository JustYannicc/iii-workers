import { Id } from "connect/service";
// What a person does in the Docs editor that no Google API offers. Each function has the input and
// output it will keep once iii's browser worker does it in the editor; until then it fails with
// NotOffered. Checked against the Docs API's request list:
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import {
  approvalLine,
  cutName,
  exact,
  line,
  nothing,
} from "person-approval/line";

import {
  account,
  documentId,
  Edited,
  editedFields,
  insertAt,
  plain,
  Position,
  segmentId,
  target,
  documentTitle,
  placed,
} from "./fields.ts";
import { asksLater, BROWSER, Done, runsLater } from "./planned.ts";

const doc = { account, document_id: documentId };
const madeObject = Schema.Struct({ ...editedFields, object_id: Schema.String });

export const restoreVersion = runsLater({
  title: "Restore a version (not offered)",
  capability: "File > Version history > Restore this version",
  id: "google-docs::versions::restore",
  input: Schema.Struct({
    ...doc,
    revision_id: Schema.String.annotate({
      description: "The version, from google-docs::versions::list.",
    }),
  }),
  output: Edited,
  reason:
    "Google's APIs cannot restore an earlier version of a Google Doc; Drive lists its revisions but does not restore them.",
  route: BROWSER,
});

export const nameVersion = runsLater({
  title: "Name a version (not offered)",
  capability: "File > Version history > Name current version",
  id: "google-docs::versions::name",
  input: Schema.Struct({
    ...doc,
    name: Schema.String.check(Schema.isMinLength(1)),
    revision_id: Schema.optionalKey(
      Schema.String.annotate({
        description: "The current version unless given.",
      })
    ),
  }),
  output: Done,
  reason: "Neither the Docs nor the Drive API can name a version.",
  route: BROWSER,
});

export const setDocumentLanguage = runsLater({
  title: "Set the language (not offered)",
  capability: "File > Language",
  id: "google-docs::documents::set-language",
  input: Schema.Struct({
    ...plain,
    language: Schema.String.annotate({
      description: "A language tag such as pt-BR.",
    }),
  }),
  output: Edited,
  reason: "The Docs API cannot set a document's language.",
  route: BROWSER,
});

export const insertTableOfContents = runsLater({
  title: "Insert a contents list (not offered)",
  capability: "Insert > Table of contents",
  id: "google-docs::tables-of-contents::insert",
  input: Schema.Struct({
    ...plain,
    index: insertAt,
    kind: Schema.optionalKey(
      Schema.Literals(["PAGE_NUMBERS", "LINKS"]).annotate({
        description:
          "With page numbers, or as blue links; PAGE_NUMBERS unless given.",
      })
    ),
  }),
  output: Edited,
  reason:
    "The Docs API reads a table of contents but has no request to insert or refresh one.",
  route: BROWSER,
});

export const insertPageNumbers = runsLater({
  title: "Insert page numbers (not offered)",
  capability: "Insert > Page numbers, Page count",
  id: "google-docs::page-numbers::insert",
  input: Schema.Struct({
    ...plain,
    index: insertAt,
    kind: Schema.optionalKey(
      Schema.Literals(["PAGE_NUMBER", "PAGE_COUNT"]).annotate({
        description: "PAGE_NUMBER unless given.",
      })
    ),
    segment_id: segmentId,
  }),
  output: Edited,
  reason: "The Docs API has no request to insert a page number or page count.",
  route: BROWSER,
});

export const createBookmark = runsLater({
  title: "Add a bookmark (not offered)",
  capability: "Insert > Bookmark",
  id: "google-docs::bookmarks::create",
  input: Schema.Struct({ ...plain, index: Position }),
  output: Schema.Struct({ ...editedFields, bookmark_id: Schema.String }),
  reason: "The Docs API has no request to make a bookmark.",
  route: BROWSER,
});

export const insertEquation = runsLater({
  title: "Insert an equation (not offered)",
  capability: "Insert > Equation",
  id: "google-docs::equations::insert",
  input: Schema.Struct({
    ...target,
    equation: Schema.String.annotate({
      description: "As typed in the equation editor, such as \\frac{a}{b}.",
    }),
    index: insertAt,
  }),
  output: Edited,
  reason: "The Docs API reads equations but cannot insert one.",
  route: BROWSER,
});

export const insertDrawing = runsLater({
  title: "Insert a drawing (not offered)",
  capability: "Insert > Drawing",
  id: "google-docs::drawings::insert",
  input: Schema.Struct({
    ...target,
    drawing_file_id: Id.annotate({
      description: "A Google Drawings file in Drive.",
    }),
    index: insertAt,
  }),
  output: madeObject,
  reason: "The Docs API cannot insert or edit a drawing.",
  route: BROWSER,
});

export const insertChart = runsLater({
  title: "Insert a chart (not offered)",
  capability: "Insert > Chart from Sheets, and updating linked objects",
  id: "google-docs::charts::insert",
  input: Schema.Struct({
    ...target,
    chart_id: Schema.Int,
    index: insertAt,
    linked: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Keep it linked to the spreadsheet; true unless given.",
      })
    ),
    spreadsheet_id: Id,
  }),
  output: madeObject,
  reason:
    "The Docs API has no request to insert a Sheets chart into a document.",
  route: BROWSER,
});

export const insertHorizontalLine = runsLater({
  title: "Insert a line (not offered)",
  capability: "Insert > Horizontal line",
  id: "google-docs::horizontal-lines::insert",
  input: Schema.Struct({ ...target, index: insertAt }),
  output: Edited,
  reason: "The Docs API reads horizontal lines but cannot insert one.",
  route: BROWSER,
});

export const insertColumnBreak = runsLater({
  title: "Insert a column break (not offered)",
  capability: "Insert > Break > Column break",
  id: "google-docs::column-breaks::insert",
  input: Schema.Struct({ ...target, index: insertAt }),
  output: Edited,
  reason: "The Docs API reads column breaks but cannot insert one.",
  route: BROWSER,
});

export const setWatermark = runsLater({
  title: "Set a watermark (not offered)",
  capability: "Insert > Watermark",
  id: "google-docs::watermarks::set",
  input: Schema.Struct({
    ...plain,
    image_uri: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^https?:\/\//u))
    ),
    remove: Schema.optionalKey(Schema.Boolean),
    text: Schema.optionalKey(Schema.String),
  }).check(
    Schema.makeFilter(
      (input: {
        readonly text?: string;
        readonly image_uri?: string;
        readonly remove?: boolean;
      }) =>
        [
          input.text,
          input.image_uri,
          input.remove === true ? true : undefined,
        ].filter((each) => each !== undefined).length === 1 ||
        "give exactly one of text, image_uri or remove"
    )
  ),
  output: Edited,
  reason: "The Docs API cannot add, change or remove a watermark.",
  route: BROWSER,
});

export const {
  contract: insertBuildingBlock,
  describe: describeInsertBuildingBlock,
} = asksLater({
  title: "Insert a building block (not offered)",
  capability:
    "Insert > Building blocks, and place, finance, stopwatch, timer and variable chips",
  id: "google-docs::building-blocks::insert",
  input: Schema.Struct({
    ...target,
    document_title: documentTitle,
    index: insertAt,
    kind: Schema.String.annotate({
      description:
        "As the Insert menu names it, such as meeting notes, email draft, place chip, finance chip, stopwatch, timer or variable.",
    }),
    value: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A place, a ticker or a variable's value, for the chips that take one.",
      })
    ),
  }),
  line: (input) =>
    approvalLine(
      line`Insert ${cutName(input.kind)}${input.value === undefined ? nothing : line`, ${cutName(input.value)},`} in the Google Doc ${exact(input.document_title)}${placed(input)}. What it does, and whom it tells, depends on its kind`,
      { account: input.account }
    ),
  onBehalf: "sends",
  output: Edited,
  reason:
    "The Docs API inserts person, date, link and dropdown chips only, and no building blocks.",
  route: BROWSER,
});

/** The editor-route functions of the File and Insert menus, for the worker to serve. */
export const insertGaps = [
  restoreVersion,
  nameVersion,
  setDocumentLanguage,
  insertTableOfContents,
  insertPageNumbers,
  createBookmark,
  insertEquation,
  insertDrawing,
  insertChart,
  insertHorizontalLine,
  insertColumnBreak,
  setWatermark,
  insertBuildingBlock,
] as const;
