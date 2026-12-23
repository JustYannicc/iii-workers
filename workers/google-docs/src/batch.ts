import { given, UnexpectedAnswer } from "connect/service";
// How an edit reaches Google: one documents.batchUpdate per call, all of its requests applied or
// none, and the pieces of a request spelled as Google spells them. The wide event gets the
// document's id and the kinds of requests sent, never their text.
import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate#response-body
const BatchAnswer = Schema.Struct({
  commentUpdateState: Schema.optionalKey(Schema.String),
  documentId: Schema.String,
  replies: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  suggestionResponses: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        createdSuggestionIds: Schema.optionalKey(Schema.Array(Schema.String)),
      })
    )
  ),
  writeControl: Schema.optionalKey(
    Schema.Struct({ requiredRevisionId: Schema.optionalKey(Schema.String) })
  ),
});

interface Target {
  readonly account?: string | undefined;
  readonly document_id: string;
  readonly required_revision_id?: string | undefined;
  /** `suggest` proposes the edits for the document's editors to decide on, instead of making them. */
  readonly mode?: "suggest";
}

/** How Google is to apply the requests, or nothing to say when they are plain edits. */
const writeControlOf = (target: Target) => {
  const control = given({
    requiredRevisionId: target.required_revision_id,
    writeMode: target.mode === "suggest" ? "SUGGEST" : undefined,
  });
  return Object.keys(control).length === 0 ? {} : { writeControl: control };
};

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
        suggest: target.mode === "suggest",
      },
    });
    const answer = yield* service
      .send({
        account: target.account,
        body: { requests, ...writeControlOf(target) },
        method: "POST",
        params: { document_id: target.document_id },
        path: `/v1/documents/{document_id}:batchUpdate`,
      })
      .pipe(service.as(BatchAnswer));
    // Google may commit the edit and still fail to save its comment or suggestion threads.
    // https://developers.google.com/workspace/docs/api/how-tos/suggestions
    if (answer.commentUpdateState === "ALL_FAILED_UNKNOWN_REASON") {
      log.set({ document: { threads_saved: false } });
      return yield* new UnexpectedAnswer({
        reason:
          "Google applied the edit but saved none of its comment or suggestion threads (commentUpdateState ALL_FAILED_UNKNOWN_REASON); read the document before trying again",
        service: service.service.name,
      });
    }
    return {
      edited: {
        document_id: answer.documentId,
        revision_id: answer.writeControl?.requiredRevisionId ?? null,
        suggestion_ids: (answer.suggestionResponses ?? []).flatMap(
          (each) => each.createdSuggestionIds ?? []
        ),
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

/** Which tab, and which header, footer or footnote of it; the body of the first tab by default. */
interface Place {
  readonly tab_id?: string | undefined;
  readonly segment_id?: string | undefined;
}

const placeOf = (place: Place) =>
  given({ segmentId: place.segment_id, tabId: place.tab_id });

// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request#Location
/** At an index, or at the end of the segment when there is none. */
export const where = (index: number | undefined, place: Place) =>
  index === undefined
    ? { endOfSegmentLocation: placeOf(place) }
    : { location: { index, ...placeOf(place) } };

/** A location that must name an index, such as a table's start. */
export const at = (index: number, place: Place) => ({
  index,
  ...placeOf(place),
});

export const rangeOf = (
  input: Place & {
    readonly start_index: number;
    readonly end_index: number;
  }
) => ({
  endIndex: input.end_index,
  startIndex: input.start_index,
  ...placeOf(input),
});

export const tabsCriteria = (tabIds: readonly string[] | undefined) =>
  tabIds === undefined ? {} : { tabsCriteria: { tabIds } };

/** The field mask: the one given, or the style's own fields. */
export const fieldsOf = (
  style: Readonly<Record<string, unknown>>,
  fields: string | undefined
) => fields ?? Object.keys(style).join(",");

/** A style's field mask under a prefix, such as textStyle.bold for a named style. */
export const prefixed = (
  prefix: string,
  style: Readonly<Record<string, unknown>> | undefined
) => Object.keys(style ?? {}).map((key) => `${prefix}.${key}`);
