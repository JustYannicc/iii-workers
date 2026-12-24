// The handlers of what this worker cannot do yet: each fails with NotOffered, naming why and the
// route planned for it. One that would change something is person-approval's `refusing`, which
// reaches nothing and asks nobody.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  addReaction,
  checkChecklistItem,
  checkSpelling,
  compareDocuments,
  createBookmark,
  describeAddReaction,
  describeEmailDocument,
  describeInsertBuildingBlock,
  describeRunExtension,
  documentActivity,
  duplicateTab,
  editImage,
  emailDocument,
  insertBuildingBlock,
  insertChart,
  insertCitation,
  insertColumnBreak,
  insertDrawing,
  insertEquation,
  insertHorizontalLine,
  insertImageFromDrive,
  insertPageNumbers,
  insertTableOfContents,
  nameVersion,
  restartListNumbering,
  restoreVersion,
  runExtension,
  setDocumentLanguage,
  setWatermark,
  sortTable,
  translateDocument,
  updatePreferences,
} from "./contracts.ts";
import { notYet } from "./planned.ts";

export const restoreVersionLive = implement(
  restoreVersion,
  refusing(restoreVersion, () => notYet(restoreVersion))
);
export const nameVersionLive = implement(
  nameVersion,
  refusing(nameVersion, () => notYet(nameVersion))
);
export const setDocumentLanguageLive = implement(
  setDocumentLanguage,
  refusing(setDocumentLanguage, () => notYet(setDocumentLanguage))
);
export const insertTableOfContentsLive = implement(
  insertTableOfContents,
  refusing(insertTableOfContents, () => notYet(insertTableOfContents))
);
export const insertPageNumbersLive = implement(
  insertPageNumbers,
  refusing(insertPageNumbers, () => notYet(insertPageNumbers))
);
export const createBookmarkLive = implement(
  createBookmark,
  refusing(createBookmark, () => notYet(createBookmark))
);
export const insertEquationLive = implement(
  insertEquation,
  refusing(insertEquation, () => notYet(insertEquation))
);
export const insertDrawingLive = implement(
  insertDrawing,
  refusing(insertDrawing, () => notYet(insertDrawing))
);
export const insertChartLive = implement(
  insertChart,
  refusing(insertChart, () => notYet(insertChart))
);
export const insertHorizontalLineLive = implement(
  insertHorizontalLine,
  refusing(insertHorizontalLine, () => notYet(insertHorizontalLine))
);
export const insertColumnBreakLive = implement(
  insertColumnBreak,
  refusing(insertColumnBreak, () => notYet(insertColumnBreak))
);
export const setWatermarkLive = implement(
  setWatermark,
  refusing(setWatermark, () => notYet(setWatermark))
);
export const insertBuildingBlockLive = implement(
  insertBuildingBlock,
  refusing(insertBuildingBlock, () => notYet(insertBuildingBlock))
);
export const insertImageFromDriveLive = implement(
  insertImageFromDrive,
  refusing(insertImageFromDrive, () => notYet(insertImageFromDrive))
);
export const editImageLive = implement(
  editImage,
  refusing(editImage, () => notYet(editImage))
);
export const checkChecklistItemLive = implement(
  checkChecklistItem,
  refusing(checkChecklistItem, () => notYet(checkChecklistItem))
);
export const restartListNumberingLive = implement(
  restartListNumbering,
  refusing(restartListNumbering, () => notYet(restartListNumbering))
);
export const sortTableLive = implement(
  sortTable,
  refusing(sortTable, () => notYet(sortTable))
);
export const duplicateTabLive = implement(
  duplicateTab,
  refusing(duplicateTab, () => notYet(duplicateTab))
);
export const addReactionLive = implement(
  addReaction,
  refusing(addReaction, () => notYet(addReaction))
);
export const checkSpellingLive = implement(checkSpelling, () =>
  Effect.fail(notYet(checkSpelling))
);
export const compareDocumentsLive = implement(
  compareDocuments,
  refusing(compareDocuments, () => notYet(compareDocuments))
);
export const translateDocumentLive = implement(
  translateDocument,
  refusing(translateDocument, () => notYet(translateDocument))
);
export const insertCitationLive = implement(
  insertCitation,
  refusing(insertCitation, () => notYet(insertCitation))
);
export const updatePreferencesLive = implement(
  updatePreferences,
  refusing(updatePreferences, () => notYet(updatePreferences))
);
export const emailDocumentLive = implement(
  emailDocument,
  refusing(emailDocument, () => notYet(emailDocument))
);
export const documentActivityLive = implement(documentActivity, () =>
  Effect.fail(notYet(documentActivity))
);
export const runExtensionLive = implement(
  runExtension,
  refusing(runExtension, () => notYet(runExtension))
);
export const describeInsertBuildingBlockLive = implementDescription(
  describeInsertBuildingBlock,
  describeInsertBuildingBlock.line
);
export const describeAddReactionLive = implementDescription(
  describeAddReaction,
  describeAddReaction.line
);
export const describeEmailDocumentLive = implementDescription(
  describeEmailDocument,
  describeEmailDocument.line
);
export const describeRunExtensionLive = implementDescription(
  describeRunExtension,
  describeRunExtension.line
);

export const refusals = [
  restoreVersionLive,
  nameVersionLive,
  setDocumentLanguageLive,
  insertTableOfContentsLive,
  insertPageNumbersLive,
  createBookmarkLive,
  insertEquationLive,
  insertDrawingLive,
  insertChartLive,
  insertHorizontalLineLive,
  insertColumnBreakLive,
  setWatermarkLive,
  insertBuildingBlockLive,
  insertImageFromDriveLive,
  editImageLive,
  checkChecklistItemLive,
  restartListNumberingLive,
  sortTableLive,
  duplicateTabLive,
  addReactionLive,
  checkSpellingLive,
  compareDocumentsLive,
  translateDocumentLive,
  insertCitationLive,
  updatePreferencesLive,
  emailDocumentLive,
  documentActivityLive,
  runExtensionLive,
  describeInsertBuildingBlockLive,
  describeAddReactionLive,
  describeEmailDocumentLive,
  describeRunExtensionLive,
] as const;
