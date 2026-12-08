// Changing a document: each edit is one documents.batchUpdate (batch.ts), and creating one is
// documents.create. The wide event gets the document's id and what was asked, never its text.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  edit,
  fieldsOf,
  one,
  rangeOf,
  replied,
  tabsCriteria,
  where,
} from "./batch.ts";
import {
  appendText,
  batchUpdate,
  createBullets,
  createDocument,
  createNamedRange,
  deleteContent,
  deleteNamedRange,
  insertImage,
  insertPageBreak,
  insertTable,
  insertText,
  replaceAllText,
  removeBullets,
  replaceNamedRange,
  updateParagraphStyle,
  updateTextStyle,
} from "./contracts.ts";
import { service } from "./service.ts";

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents#Document
const Created = Schema.Struct({
  documentId: Schema.String,
  revisionId: Schema.optionalKey(Schema.String),
  title: Schema.String,
});

export const createDocumentLive = implement(
  createDocument,
  ({ account, title }) =>
    Effect.gen(function* create() {
      const log = yield* EvlogLogger;
      // https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/create
      const created = yield* service
        .send({
          account,
          body: { title },
          method: "POST",
          path: "/v1/documents",
        })
        .pipe(service.as(Created));
      log.set({ document: { id: created.documentId } });
      return {
        document_id: created.documentId,
        revision_id: created.revisionId ?? null,
        title: created.title,
        web_link: `https://docs.google.com/document/d/${encodeURIComponent(created.documentId)}/edit`,
      };
    })
);

export const batchUpdateLive = implement(batchUpdate, (input) =>
  edit(input, input.requests).pipe(
    Effect.map(({ edited, replies }) => ({ ...edited, replies }))
  )
);

export const insertTextLive = implement(insertText, (input) =>
  one(input, {
    insertText: { ...where(input.index, input), text: input.text },
  })
);

export const appendTextLive = implement(appendText, (input) =>
  one(input, {
    insertText: { ...where(undefined, input), text: input.text },
  })
);

const ReplaceAllReply = Schema.Struct({
  replaceAllText: Schema.optionalKey(
    Schema.Struct({ occurrencesChanged: Schema.optionalKey(Schema.Int) })
  ),
});

export const replaceAllTextLive = implement(replaceAllText, (input) =>
  Effect.gen(function* replace() {
    const log = yield* EvlogLogger;
    const { edited, replies } = yield* edit(input, [
      {
        replaceAllText: {
          containsText: given({
            matchCase: input.match_case ?? false,
            searchByRegex: input.regex,
            text: input.find,
          }),
          replaceText: input.replace_with,
          ...tabsCriteria(input.tab_ids),
        },
      },
    ]);
    const reply = yield* replied(replies, ReplaceAllReply);
    // Google leaves a count of 0 out.
    const occurrences = reply.replaceAllText?.occurrencesChanged ?? 0;
    log.set({ document: { occurrences } });
    return { ...edited, occurrences_changed: occurrences };
  })
);

export const deleteContentLive = implement(deleteContent, (input) =>
  one(input, { deleteContentRange: { range: rangeOf(input) } })
);

export const updateTextStyleLive = implement(updateTextStyle, (input) =>
  one(input, {
    updateTextStyle: {
      fields: fieldsOf(input.style, input.fields),
      range: rangeOf(input),
      textStyle: input.style,
    },
  })
);

export const updateParagraphStyleLive = implement(
  updateParagraphStyle,
  (input) =>
    one(input, {
      updateParagraphStyle: {
        fields: fieldsOf(input.style, input.fields),
        paragraphStyle: input.style,
        range: rangeOf(input),
      },
    })
);

export const createBulletsLive = implement(createBullets, (input) =>
  one(input, {
    createParagraphBullets: {
      bulletPreset: input.preset ?? "BULLET_DISC_CIRCLE_SQUARE",
      range: rangeOf(input),
    },
  })
);

export const removeBulletsLive = implement(removeBullets, (input) =>
  one(input, { deleteParagraphBullets: { range: rangeOf(input) } })
);

export const insertTableLive = implement(insertTable, (input) =>
  one(input, {
    insertTable: {
      columns: input.columns,
      rows: input.rows,
      ...where(input.index, input),
    },
  })
);

const points = (magnitude: number | undefined) =>
  magnitude === undefined ? undefined : { magnitude, unit: "PT" };

const ImageReply = Schema.Struct({
  insertInlineImage: Schema.optionalKey(
    Schema.Struct({ objectId: Schema.optionalKey(Schema.String) })
  ),
});

export const insertImageLive = implement(insertImage, (input) =>
  Effect.gen(function* insert() {
    const size = given({
      height: points(input.height_pt),
      width: points(input.width_pt),
    });
    const { edited, replies } = yield* edit(input, [
      {
        insertInlineImage: {
          uri: input.uri,
          ...where(input.index, input),
          ...(Object.keys(size).length === 0 ? {} : { objectSize: size }),
        },
      },
    ]);
    const reply = yield* replied(replies, ImageReply);
    return {
      ...edited,
      object_id: reply.insertInlineImage?.objectId ?? null,
    };
  })
);

export const insertPageBreakLive = implement(insertPageBreak, (input) =>
  one(input, { insertPageBreak: where(input.index, input) })
);

const NamedRangeReply = Schema.Struct({
  createNamedRange: Schema.Struct({ namedRangeId: Schema.String }),
});

export const createNamedRangeLive = implement(createNamedRange, (input) =>
  Effect.gen(function* create() {
    const { edited, replies } = yield* edit(input, [
      { createNamedRange: { name: input.name, range: rangeOf(input) } },
    ]);
    const reply = yield* replied(replies, NamedRangeReply);
    return {
      ...edited,
      named_range_id: reply.createNamedRange.namedRangeId,
    };
  })
);

export const deleteNamedRangeLive = implement(deleteNamedRange, (input) =>
  one(input, {
    deleteNamedRange: {
      ...given({ name: input.name, namedRangeId: input.named_range_id }),
      ...tabsCriteria(input.tab_ids),
    },
  })
);

export const replaceNamedRangeLive = implement(replaceNamedRange, (input) =>
  one(input, {
    replaceNamedRangeContent: {
      ...given({
        namedRangeId: input.named_range_id,
        namedRangeName: input.name,
      }),
      text: input.text,
      ...tabsCriteria(input.tab_ids),
    },
  })
);

/** Every function that changes a document, to serve together. */
export const handlers = [
  createDocumentLive,
  batchUpdateLive,
  insertTextLive,
  appendTextLive,
  replaceAllTextLive,
  deleteContentLive,
  updateTextStyleLive,
  updateParagraphStyleLive,
  createBulletsLive,
  removeBulletsLive,
  insertTableLive,
  insertImageLive,
  insertPageBreakLive,
  createNamedRangeLive,
  deleteNamedRangeLive,
  replaceNamedRangeLive,
] as const;
