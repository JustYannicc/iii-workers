// How an edit reaches Google: one documents.batchUpdate per call, all of its requests applied or
// none, and the pieces of a request spelled as Google spells them. The wide event gets the
// document's id and the kinds of requests sent, never their text.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { given } from "signalbox-connect/service";

import { service } from "./service.ts";

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate#response-body
const BatchAnswer = Schema.Struct({
  documentId: Schema.String,
  replies: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.optionalKey(Schema.String) })
  ),
});

interface Target {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly required_revision_id?: string | undefined;
}

/** Send requests to one document as one batchUpdate; all apply or none. */
export const edit = (
  target: Target,
  requests: readonly Readonly<Record<string, unknown>>[]
) =>
  Effect.gen(function* send() {
    const log = yield* EvlogLogger;
    log.set({
      document: {
        id: target.document_id,
        // The kinds of request, as Google names them; a key that is not a name is not logged.
        requests: requests.map((each) =>
          Object.keys(each)
            .map((kind) => (/^[A-Za-z]{1,64}$/u.test(kind) ? kind : "?"))
            .join("+")
        ),
        revision_required: target.required_revision_id !== undefined,
      },
    });
    const answer = yield* service
      .send({
        account: target.account,
        body: {
          requests,
          ...(target.required_revision_id === undefined
            ? {}
            : {
                writeControl: {
                  requiredRevisionId: target.required_revision_id,
                },
              }),
        },
        method: "POST",
        path: `/v1/documents/${encodeURIComponent(target.document_id)}:batchUpdate`,
      })
      .pipe(service.as(BatchAnswer));
    return {
      edited: {
        document_id: answer.documentId,
        revision_id: answer.writeControl?.requiredRevisionId ?? null,
      },
      replies: answer.replies ?? [],
    };
  });

/** One request, answering only what every edit answers. */
export const one = (
  target: Target,
  request: Readonly<Record<string, unknown>>
) => edit(target, [request]).pipe(Effect.map(({ edited }) => edited));

/** The first reply's field, as Google names it, such as createNamedRange.namedRangeId. */
export const replied = <A>(
  replies: readonly unknown[],
  schema: Schema.Codec<A, unknown>
) => Effect.succeed(replies[0] ?? {}).pipe(service.as(schema));

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#Location
export const where = (index: number | undefined, tabId: string | undefined) =>
  index === undefined
    ? { endOfSegmentLocation: given({ tabId }) }
    : { location: given({ index, tabId }) };

export const rangeOf = (input: {
  readonly start_index: number;
  readonly end_index: number;
  readonly tab_id?: string | undefined;
}) =>
  given({
    endIndex: input.end_index,
    startIndex: input.start_index,
    tabId: input.tab_id,
  });

export const tabsCriteria = (tabIds: readonly string[] | undefined) =>
  tabIds === undefined ? {} : { tabsCriteria: { tabIds } };

/** The field mask: the one given, or the style's own fields. */
export const fieldsOf = (
  style: Readonly<Record<string, unknown>>,
  fields: string | undefined
) => fields ?? Object.keys(style).join(",");
