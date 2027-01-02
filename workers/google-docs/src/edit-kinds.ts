// The kinds of request google-docs::documents::batch-update takes: those the worker's own functions
// that run without asking send, but for those that answer what they removed or replaced, since Google
// does not say that the version history keeps it. A list of what may go, never of what may not:
// Google adds kinds and fields, and one nobody looked at must not run.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { fieldName } from "google-suite/words";

import { googleNames, whyNotRequest } from "./google-fields.ts";

export const EDITS = [
  "addDocumentTab",
  "createDropdownDefinition",
  "createFooter",
  "createFootnote",
  "createHeader",
  "createNamedRange",
  "createParagraphBullets",
  "deleteContentRange",
  "deleteFooter",
  "deleteHeader",
  "deleteParagraphBullets",
  "deletePositionedObject",
  "deleteTab",
  "deleteTableColumn",
  "deleteTableRow",
  "insertDate",
  "insertDropdown",
  "insertInlineImage",
  "insertPageBreak",
  "insertRichLink",
  "insertSectionBreak",
  "insertTable",
  "insertTableColumn",
  "insertTableRow",
  "insertText",
  "mergeTableCells",
  "pinTableHeaderRows",
  "replaceAllText",
  "replaceImage",
  "replaceNamedRangeContent",
  "unmergeTableCells",
  "updateDocumentStyle",
  "updateDocumentTabProperties",
  "updateDropdownProperties",
  "updateNamedStyle",
  "updateParagraphStyle",
  "updateSectionStyle",
  "updateTableCellStyle",
  "updateTableColumnProperties",
  "updateTableRowStyle",
  "updateTextStyle",
] as const;
const edits: ReadonlySet<string> = new Set(EDITS);

/** Where each other kind is: with the person's approval, or answering what it removed. */
const ELSEWHERE: ReadonlyMap<string, string> = new Map([
  ["acceptSuggestion", "google-docs::suggestions::accept"],
  ["addCommentReply", "google-docs::comments::reply"],
  ["deleteComment", "google-docs::comments::delete"],
  ["deleteCommentReply", "google-docs::comments::delete-reply"],
  ["deleteDropdownDefinition", "google-docs::dropdowns::delete-definition"],
  ["deleteNamedRange", "google-docs::named-ranges::delete"],
  ["deleteSuggestion", "google-docs::suggestions::delete"],
  ["insertComment", "google-docs::comments::create"],
  ["insertPerson", "google-docs::person-chips::insert"],
  ["rejectSuggestion", "google-docs::suggestions::reject"],
  ["updateCommentPost", "google-docs::comments::update"],
  [
    "updateDropdownDefinitionProperties",
    "google-docs::dropdowns::update-definition",
  ],
]);

export const editNames = () => [...googleNames(), ...ELSEWHERE.keys()];

export const EditRequest = Schema.Record(Schema.String, Schema.Json).check(
  Schema.makeFilter((request) => {
    const kinds = Object.keys(request);
    const other = kinds.find((kind) => !edits.has(kind));
    if (other !== undefined) {
      const instead = ELSEWHERE.get(other);
      return instead === undefined
        ? `it takes no request ${fieldName(other)}`
        : `it takes no ${other}: use ${instead}`;
    }
    if (kinds.length !== 1) {
      return "each request has one key, its kind";
    }
    return whyNotRequest(request) ?? true;
  })
);
