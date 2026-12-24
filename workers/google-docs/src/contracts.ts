// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Creating a document and raw batch updates are here; the rest, by what they do, are in
// reading.ts, edits.ts, structure.ts, tables.ts, chips.ts, comments.ts and planned.ts, and every
// contract is exported from this file.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  documentId,
  editedFields,
  Failure,
  requiredRevisionId,
  suggest,
} from "./fields.ts";

export { NeedsPersonApproval } from "person-approval/contract";
export {
  Edited,
  Failure,
  NotOffered,
  PatternTooSlow,
  SegmentNotFound,
  Tab,
  TabNotFound,
} from "./fields.ts";
export {
  createDropdownDefinition,
  deleteDropdownDefinition,
  insertDate,
  insertDropdown,
  insertPerson,
  insertRichLink,
  selectDropdown,
  updateDropdownDefinition,
} from "./chips.ts";
export {
  acceptSuggestion,
  createSuggestion,
  describeSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  listComments,
  listSuggestions,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "./comments.ts";
export {
  createBookmark,
  insertBuildingBlock,
  insertChart,
  insertColumnBreak,
  insertDrawing,
  insertEquation,
  insertHorizontalLine,
  insertPageNumbers,
  insertTableOfContents,
  nameVersion,
  restoreVersion,
  setDocumentLanguage,
  setWatermark,
} from "./planned-editor.ts";
export {
  addReaction,
  checkChecklistItem,
  checkSpelling,
  compareDocuments,
  duplicateTab,
  editImage,
  insertCitation,
  insertImageFromDrive,
  restartListNumbering,
  sortTable,
  translateDocument,
  updatePreferences,
} from "./planned-tools.ts";
export {
  documentActivity,
  emailDocument,
  runExtension,
} from "./planned-files.ts";
export {
  copyDocument,
  documentDetails,
  ExportFormat,
  exportDocument,
  listVersions,
  moveDocument,
  publishDocument,
  renameDocument,
  requestApproval,
  shareDocument,
  starDocument,
  trashDocument,
} from "./files.ts";
export {
  createFooter,
  createFootnote,
  createHeader,
  createTab,
  deleteFooter,
  deleteHeader,
  deletePositionedObject,
  deleteTab,
  insertSectionBreak,
  NamedStyleType,
  replaceImage,
  updateDocumentStyle,
  updateNamedStyle,
  updateSectionStyle,
  updateTab,
} from "./structure.ts";
export {
  deleteTableColumn,
  deleteTableRow,
  insertTableColumn,
  insertTableRow,
  mergeTableCells,
  pinTableHeaderRows,
  unmergeTableCells,
  updateTableCellStyle,
  updateTableColumns,
  updateTableRowStyle,
} from "./tables.ts";
export {
  appendText,
  BulletPreset,
  createBullets,
  createNamedRange,
  deleteContent,
  deleteNamedRange,
  insertImage,
  insertPageBreak,
  insertTable,
  insertText,
  removeBullets,
  replaceAllText,
  replaceNamedRange,
  updateParagraphStyle,
  updateTextStyle,
} from "./edits.ts";
export {
  countDocument,
  findText,
  getDocument,
  getText,
  NamedRange,
  Paragraph,
  Table,
} from "./reading.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";

export const createDocument = defineFunction({
  ...writes,
  description:
    "Creates a blank Google Doc with a title, in the account's Drive. Fill it with google-docs::text::insert or google-docs::text::append. The google-drive worker makes it, so that only the account can open it even where an organisation has new files start open to everyone in it: without that worker it fails with ServiceUnavailable, and without Google Drive turned on for the account with SignInRequired, whose link turns it on.",
  error: Failure,
  id: "google-docs::documents::create",
  input: Schema.Struct({
    account,
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Schema.Struct({
    document_id: Schema.String,
    revision_id: Schema.NullOr(Schema.String).annotate({
      description:
        "null when the document was made but could not be read back.",
    }),
    title: Schema.String,
    web_link: Schema.String.annotate({
      description: "Where a person opens it in the browser.",
    }),
  }),
});

export const batchUpdate = defineFunction({
  ...writes,
  description:
    "Applies Google Docs batchUpdate requests as Google spells them, for what the other functions do not cover, such as headers, footers, table rows or deleting bullets. Each request is an object with one key, such as { insertText: { text, location: { index } } }; they apply in order, all or none. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
  error: Failure,
  id: "google-docs::documents::batch-update",
  input: Schema.Struct({
    account,
    document_id: documentId,
    required_revision_id: requiredRevisionId,
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(
      Schema.isMinLength(1)
    ),
    suggest,
  }),
  output: Schema.Struct({
    ...editedFields,
    replies: Schema.Array(Schema.Unknown).annotate({
      description:
        "One reply per request, in order, as Google gives them; most are empty, some carry the id of what they made.",
    }),
  }),
});
