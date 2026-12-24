// Which of Google's batchUpdate requests google-slides::presentations::batch-update takes: those that
// change what is inside the presentation, which a person can take back in the version history. A list
// of what may go, never of what may not: Google adds kinds and fields, and one nobody looked at must
// not run.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
import { Schema } from "effect";
import { whyNotTaken } from "google-suite/fields";
import { fieldName } from "google-suite/words";

import { FIELDS } from "./google-fields.ts";

export const REQUESTS = [
  "createImage",
  "createLine",
  "createParagraphBullets",
  "createShape",
  "createSlide",
  "createTable",
  "createVideo",
  "deleteObject",
  "deleteParagraphBullets",
  "deleteTableColumn",
  "deleteTableRow",
  "deleteText",
  "duplicateObject",
  "groupObjects",
  "insertTableColumns",
  "insertTableRows",
  "insertText",
  "mergeTableCells",
  "replaceAllShapesWithImage",
  "replaceAllText",
  "replaceImage",
  "rerouteLine",
  "ungroupObjects",
  "unmergeTableCells",
  "updateImageProperties",
  "updateLineCategory",
  "updateLineProperties",
  "updatePageElementAltText",
  "updatePageElementTransform",
  "updatePageElementsZOrder",
  "updatePageProperties",
  "updateParagraphStyle",
  "updateShapeProperties",
  "updateSlideProperties",
  "updateSlidesPosition",
  "updateTableBorderProperties",
  "updateTableCellProperties",
  "updateTableColumnProperties",
  "updateTableRowProperties",
  "updateTextStyle",
  "updateVideoProperties",
] as const;
const taken: ReadonlySet<string> = new Set(REQUESTS);

const CHART =
  "it shows the numbers of another file, and this worker's sign-in does not reach Google Sheets";
/** Why each other kind is not taken, and what does it instead. */
const ELSEWHERE: ReadonlyMap<string, string> = new Map([
  ["addCommentReply", "use google-drive::replies::create"],
  ["createSheetsChart", CHART],
  ["deleteComment", "use google-drive::comments::delete"],
  ["deleteCommentReply", "use google-drive::replies::delete"],
  ["insertComment", "use google-drive::comments::create"],
  ["refreshSheetsChart", CHART],
  ["replaceAllShapesWithSheetsChart", CHART],
  ["updateCommentPost", "use google-drive::comments::update"],
]);

type Json = typeof Schema.Json.Type;

/** A video from Drive is another file of the person's, shown to whoever has this one. */
const whyNotHeld = (type: string, field: string, held: Json) =>
  type === "CreateVideoRequest" && field === "source" && held !== "YOUTUBE"
    ? "createVideo takes source YOUTUBE: a video from Drive is not offered yet"
    : undefined;

export const GoogleRequest = Schema.Record(Schema.String, Schema.Json).check(
  Schema.makeFilter((request) => {
    const kinds = Object.keys(request);
    const other = kinds.find((kind) => !taken.has(kind));
    if (other !== undefined) {
      const instead = ELSEWHERE.get(other);
      return instead === undefined
        ? `it takes no request ${fieldName(other)}`
        : `it takes no ${other}: ${instead}`;
    }
    if (kinds.length !== 1) {
      return "each request has one key, its kind, such as createShape";
    }
    return whyNotTaken(FIELDS, "Request", request, whyNotHeld) ?? true;
  })
);
