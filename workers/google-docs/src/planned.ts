// What a person can do in Google Docs that no Google API offers yet. Each is a function all the
// same, so the gap shows to every caller: it fails with NotOffered, saying why and which route is
// planned. The route for all of these is iii's stock `browser` worker driving the Docs editor in a
// profile where the account is signed in to Google; nobody has signed one in, so none is built.
import { Effect, Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction, implement } from "iii-effect";

import { account, documentId, Failure, NotOffered } from "./fields.ts";

const BROWSER =
  "iii's browser worker in the Docs editor, once a person has signed the account in to Google in its profile";

interface Gap {
  readonly id: string;
  /** What a person does, as the editor's menus say it. */
  readonly capability: string;
  readonly reason: string;
  readonly mark: typeof reads | typeof writes;
}

const gapOf = new Map<string, Gap>();

/** A function for something no Google API offers: it fails with NotOffered, saying why. */
const notOffered = (gap: Gap) => {
  gapOf.set(gap.id, gap);
  return defineFunction({
    ...gap.mark,
    description: `${gap.capability}. Not offered yet: ${gap.reason} Planned route: ${BROWSER}. Fails with NotOffered until then.`,
    error: Schema.Union([Failure, NotOffered]),
    id: gap.id,
    input: Schema.Struct({ account, document_id: documentId }),
    output: Schema.Struct({}),
  });
};

export const restoreVersion = notOffered({
  capability: "File > Version history > Restore this version",
  id: "google-docs::versions::restore",
  mark: writes,
  reason:
    "Google's APIs cannot restore an earlier version of a Google Doc; Drive lists its revisions but does not restore them.",
});

export const nameVersion = notOffered({
  capability: "File > Version history > Name current version",
  id: "google-docs::versions::name",
  mark: writes,
  reason: "Neither the Docs nor the Drive API can name a version.",
});

export const setDocumentLanguage = notOffered({
  capability: "File > Language",
  id: "google-docs::documents::set-language",
  mark: writes,
  reason: "The Docs API cannot set a document's language.",
});

export const insertTableOfContents = notOffered({
  capability: "Insert > Table of contents",
  id: "google-docs::tables-of-contents::insert",
  mark: writes,
  reason:
    "The Docs API reads a table of contents but has no request to insert or refresh one.",
});

export const insertPageNumbers = notOffered({
  capability: "Insert > Page numbers",
  id: "google-docs::page-numbers::insert",
  mark: writes,
  reason: "The Docs API has no request to insert a page number or page count.",
});

export const createBookmark = notOffered({
  capability: "Insert > Bookmark",
  id: "google-docs::bookmarks::create",
  mark: writes,
  reason: "The Docs API has no request to make a bookmark.",
});

export const insertEquation = notOffered({
  capability: "Insert > Equation",
  id: "google-docs::equations::insert",
  mark: writes,
  reason: "The Docs API reads equations but cannot insert one.",
});

export const insertDrawing = notOffered({
  capability: "Insert > Drawing",
  id: "google-docs::drawings::insert",
  mark: writes,
  reason: "The Docs API cannot insert or edit a drawing.",
});

export const insertChart = notOffered({
  capability: "Insert > Chart (from Google Sheets)",
  id: "google-docs::charts::insert",
  mark: writes,
  reason:
    "The Docs API has no request to insert a linked Sheets chart into a document.",
});

export const insertHorizontalLine = notOffered({
  capability: "Insert > Horizontal line",
  id: "google-docs::horizontal-lines::insert",
  mark: writes,
  reason: "The Docs API reads horizontal lines but cannot insert one.",
});

export const insertColumnBreak = notOffered({
  capability: "Insert > Break > Column break",
  id: "google-docs::column-breaks::insert",
  mark: writes,
  reason: "The Docs API reads column breaks but cannot insert one.",
});

export const setWatermark = notOffered({
  capability: "Insert > Watermark",
  id: "google-docs::watermarks::set",
  mark: writes,
  reason: "The Docs API cannot add, change or remove a watermark.",
});

export const insertBuildingBlock = notOffered({
  capability:
    "Insert > Building blocks, and place, finance, timer and variable chips",
  id: "google-docs::building-blocks::insert",
  mark: writes,
  reason:
    "The Docs API inserts person, date, link and dropdown chips only, and no building blocks.",
});

export const insertImageFromDrive = notOffered({
  capability: "Insert > Image from Drive, Photos or the camera",
  id: "google-docs::images::insert-from-drive",
  mark: writes,
  reason:
    "The Docs API takes an image only by a public address that Google fetches; a Drive or Photos file has none unless it is shared publicly.",
});

export const editImage = notOffered({
  capability: "Image options: alt text, crop, size, recolour and text wrap",
  id: "google-docs::images::edit",
  mark: writes,
  reason:
    "The Docs API can replace or remove an image but not change its alt text, crop, size, colour or wrapping.",
});

export const checkChecklistItem = notOffered({
  capability: "Ticking a checklist item",
  id: "google-docs::checklists::check",
  mark: writes,
  reason:
    "The Docs API makes checklists but has no field for whether an item is ticked.",
});

export const restartListNumbering = notOffered({
  capability: "Format > Bullets and numbering > Restart numbering",
  id: "google-docs::lists::restart-numbering",
  mark: writes,
  reason: "The Docs API cannot restart or continue a numbered list's count.",
});

export const sortTable = notOffered({
  capability: "Sort a table by a column",
  id: "google-docs::tables::sort",
  mark: writes,
  reason: "The Docs API has no request to sort a table's rows.",
});

export const duplicateTab = notOffered({
  capability: "Duplicate a tab",
  id: "google-docs::tabs::duplicate",
  mark: writes,
  reason: "The Docs API adds empty tabs only; it cannot copy one.",
});

export const addReaction = notOffered({
  capability: "Emoji reactions on text or a comment",
  id: "google-docs::reactions::add",
  mark: writes,
  reason: "The Docs API cannot read or add emoji reactions.",
});

export const checkSpelling = notOffered({
  capability: "Tools > Spelling and grammar",
  id: "google-docs::spelling::check",
  mark: reads,
  reason: "No Google API offers Docs' spelling and grammar suggestions.",
});

export const compareDocuments = notOffered({
  capability: "Tools > Compare documents",
  id: "google-docs::documents::compare",
  mark: writes,
  reason: "No Google API compares two documents into a third with suggestions.",
});

export const translateDocument = notOffered({
  capability: "Tools > Translate document",
  id: "google-docs::documents::translate",
  mark: writes,
  reason: "No Google API makes Docs' translated copy of a document.",
});

export const insertCitation = notOffered({
  capability: "Tools > Citations",
  id: "google-docs::citations::insert",
  mark: writes,
  reason: "The Docs API has no request for citations or a bibliography.",
});

export const updatePreferences = notOffered({
  capability:
    "Tools > Preferences (substitutions, smart quotes, automatic links)",
  id: "google-docs::preferences::update",
  mark: writes,
  reason: "No Google API reads or sets a person's Docs preferences.",
});

/** Every function for what is not offered yet. */
const contracts = [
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
];

/** Ids of the functions that say a capability is not offered yet. */
export const plannedIds = contracts.map((contract) => contract.id);

export const plannedContracts = contracts;

export const plannedHandlers = contracts.map((contract) => {
  const gap = gapOf.get(contract.id);
  return implement(contract, () =>
    Effect.fail(
      new NotOffered({
        capability: gap?.capability ?? contract.id,
        planned_route: BROWSER,
        reason: gap?.reason ?? "",
      })
    )
  );
});
