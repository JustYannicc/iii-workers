// The kinds of request google-docs::documents::batch-update takes: those the worker's own functions
// that run without asking send, each kept by the document's version history. A list of what may go,
// never of what may not: Google adds kinds, and one nobody looked at must not run.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { fieldName } from "google-suite/words";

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
  "updateDropdownDefinitionProperties",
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
]);

export const EditRequest = Schema.Record(Schema.String, Schema.Unknown).check(
  Schema.makeFilter((request) => {
    const kinds = Object.keys(request);
    const other = kinds.find((kind) => !edits.has(kind));
    if (other !== undefined) {
      const instead = ELSEWHERE.get(other);
      return instead === undefined
        ? `it takes no request ${fieldName(other)}`
        : `it takes no ${other}: use ${instead}`;
    }
    return kinds.length === 1 || "each request has one key, its kind";
  })
);
