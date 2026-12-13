// The worker's requests to Google Slides as an account: where things are, reading a presentation,
// and one presentations.batchUpdate, through which every change goes.
// https://developers.google.com/workspace/slides/api/reference/rest
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { BatchUpdateAnswer, Presentation } from "./google.ts";
import { service } from "./service.ts";

export const presentationPath = (id: string) => ({
  params: { presentation: id },
  path: `/v1/presentations/{presentation}`,
});

export const pagePath = (presentation: string, page: string) => ({
  params: { ...presentationPath(presentation).params, page },
  path: `${presentationPath(presentation).path}/pages/{page}`,
});

/**
 * The presentation as presentations.get answers it, cut to `fields`: a mask in Google's syntax
 * (comma-separated, dots into a field, parentheses for several of one). The fields
 * Presentation requires are always asked for.
 * https://developers.google.com/workspace/slides/api/guides/field-masks
 */
export const fetchPresentation = (
  account: string | undefined,
  id: string,
  fields: string
) =>
  service
    .send({
      account,
      method: "GET",
      ...presentationPath(id),
      query: { fields: `presentationId,${fields}` },
    })
    .pipe(service.as(Presentation));

// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request
const REQUEST_KINDS = new Set([
  "createImage",
  "createLine",
  "createParagraphBullets",
  "createShape",
  "createSheetsChart",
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
  "refreshSheetsChart",
  "replaceAllShapesWithImage",
  "replaceAllShapesWithSheetsChart",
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
]);

export interface Batch {
  readonly account: string | undefined;
  readonly presentation_id: string;
  readonly requests: readonly Readonly<Record<string, unknown>>[];
  /** Apply only at this revision; Google refuses with 400 otherwise. */
  readonly revision?: string | undefined;
}

/** Send the requests, all applied or none, and answer Google's reply. */
export const apply = Effect.fn("google-slides.apply")(function* apply(
  batch: Batch
) {
  const log = yield* EvlogLogger;
  log.set({
    "google-slides": {
      presentation: batch.presentation_id,
      // The kinds of request Google knows, such as createShape, and how many: never their text,
      // nor a key the caller made up.
      kinds: [
        ...new Set(
          batch.requests.flatMap((request) =>
            Object.keys(request).filter((key) => REQUEST_KINDS.has(key))
          )
        ),
      ],
      requests: batch.requests.length,
    },
  });
  return yield* service
    .send({
      account: batch.account,
      body: {
        requests: batch.requests,
        ...(batch.revision === undefined
          ? {}
          : { writeControl: { requiredRevisionId: batch.revision } }),
      },
      method: "POST",
      params: presentationPath(batch.presentation_id).params,
      path: `${presentationPath(batch.presentation_id).path}:batchUpdate`,
    })
    .pipe(service.as(BatchUpdateAnswer));
});

/** What a change answers: the presentation, and its revision after the change. */
export const changed = (answer: BatchUpdateAnswer) => ({
  presentation_id: answer.presentationId,
  revision_id: answer.writeControl?.requiredRevisionId ?? null,
});

/** What a change that needed none answers: the presentation as it was read. */
export const unchanged = (deck: Presentation) => ({
  presentation_id: deck.presentationId,
  revision_id: deck.revisionId ?? null,
});

/** Where a change goes: the account and the presentation. */
export interface Target {
  readonly account?: string | undefined;
  readonly presentation_id: string;
}

/** One request, and what changed. */
export const changeOne = (
  target: Target,
  request: Readonly<Record<string, unknown>>
) =>
  apply({
    account: target.account,
    presentation_id: target.presentation_id,
    requests: [request],
  }).pipe(Effect.map(changed));

/** The requests that make one object, each answering its id in a reply of the same name. */
export type Making =
  | "createImage"
  | "createLine"
  | "createShape"
  | "createSlide"
  | "createTable"
  | "createVideo"
  | "duplicateObject"
  | "groupObjects";

/** One request that makes an object, and what changed with the new object's id. */
export const createOne = Effect.fn("google-slides.createOne")(
  function* createOne(
    target: Target,
    kind: Making,
    body: Readonly<Record<string, unknown>>
  ) {
    const answer = yield* apply({
      account: target.account,
      presentation_id: target.presentation_id,
      requests: [{ [kind]: body }],
    });
    // https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/response
    const reply = yield* Effect.succeed(answer.replies?.[0]).pipe(
      service.as(
        Schema.Record(
          Schema.Literal(kind),
          Schema.Struct({ objectId: Schema.String })
        )
      )
    );
    const log = yield* EvlogLogger;
    const { objectId } = reply[kind];
    log.set({ "google-slides": { created: objectId } });
    return { ...changed(answer), object_id: objectId };
  }
);
