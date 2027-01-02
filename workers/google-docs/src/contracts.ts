// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Creating a document and raw batch updates are here; the rest, by what they do, are in
// reading.ts, edits.ts, structure.ts, tables.ts, chips.ts, comments.ts and planned.ts, and every
// contract is exported from this file.
import { Schema } from "effect";
import { change } from "google-suite/asking";
import { resets } from "google-suite/fields";

import { EDITS, editNames, EditRequest } from "./edit-kinds.ts";
import {
  account,
  editedDocumentId,
  editedFields,
  Failure,
  requiredRevisionId,
  suggest,
} from "./fields.ts";
import { saysResets } from "./google-fields.ts";

export { NotWhatWasApproved } from "google-suite/asking";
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
  describeInsertPerson,
  insertDate,
  insertDropdown,
  insertPerson,
  insertRichLink,
  selectDropdown,
  updateDropdownDefinition,
} from "./chips.ts";
export {
  acceptSuggestion,
  createComment,
  deleteComment,
  deleteReply,
  deleteSuggestion,
  describeAcceptSuggestion,
  describeCreateComment,
  describeDeleteComment,
  describeDeleteReply,
  describeDeleteSuggestion,
  describeRejectSuggestion,
  describeReplyComment,
  describeUpdateComment,
  rejectSuggestion,
  replyComment,
  updateComment,
} from "./comment-asks.ts";
export { listComments, listSuggestions } from "./comments.ts";
export { createSuggestion, describeSuggestion } from "./suggesting.ts";
export {
  createBookmark,
  describeInsertBuildingBlock,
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
  describeAddReaction,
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
  describeEmailDocument,
  describeRunExtension,
  documentActivity,
  emailDocument,
  runExtension,
} from "./planned-files.ts";
export {
  copyDocument,
  describePublishDocument,
  describeRequestApproval,
  describeShareDocument,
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

export const createDocument = change({
  title: "Create a document",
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

export const batchUpdate = change({
  title: "Make several changes at once",
  description:
    "Applies several edits to a Google Doc at once, all or none and in order, as Google's own batchUpdate requests: each an object with one key, such as { insertText: { text, location: { index } } }. It takes the kinds that change content or formatting, with the fields Google documents for them; any other is refused, naming the function that does it. A style changes what its request names in fields, where * is every field; one named there without a value, or with an empty one, goes back to the default, which the call has to say in resets. A person can bring back an earlier version under File > Version history. A document published to the web shows the edits there by itself, unless whoever published it turned that off. See developers.google.com/workspace/docs/api/reference/rest/v1/documents/request.",
  error: Failure,
  id: "google-docs::documents::batch-update",
  inputNames: editNames,
  input: Schema.Struct({
    account,
    document_id: editedDocumentId,
    required_revision_id: requiredRevisionId,
    requests: Schema.Array(EditRequest)
      .check(Schema.isMinLength(1))
      .annotate({
        description: `Google's requests, each with one key, one of ${EDITS.join(", ")}.`,
      }),
    resets,
    suggest,
  }).check(saysResets),
  output: Schema.Struct({
    ...editedFields,
    replies: Schema.Array(Schema.Unknown).annotate({
      description:
        "One reply per request, in order, as Google gives them; most are empty, some carry the id of what they made.",
    }),
  }),
});
