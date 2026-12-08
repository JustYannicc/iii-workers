// How the handlers ask Meet: paths with every id encoded, one GET or a page of a list, and the
// ids and counts each call puts on its wide event (never names, emails or what was said).
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";

const at = encodeURIComponent;

export const paths = {
  conference: (conference: string) => `/v2/conferenceRecords/${at(conference)}`,
  member: (space: string, member: string) =>
    `${paths.space(space)}/members/${at(member)}`,
  participant: (conference: string, participant: string) =>
    `${paths.conference(conference)}/participants/${at(participant)}`,
  space: (space: string) => `/v2/spaces/${at(space)}`,
  transcript: (conference: string, transcript: string) =>
    `${paths.conference(conference)}/transcripts/${at(transcript)}`,
};

export { at };

/** Put ids and counts on the invocation's wide event, under `google-meet`. */
export const note = (fields: Readonly<Record<string, string | number>>) =>
  Effect.gen(function* noted() {
    const log = yield* EvlogLogger;
    log.set({ "google-meet": fields });
  });

/** One resource, decoded with Google's shape. */
export const getOne = <A>(
  account: string | undefined,
  path: string,
  schema: Schema.Codec<A, unknown>
) => service.send({ account, method: "GET", path }).pipe(service.as(schema));

const Token = Schema.Struct({
  nextPageToken: Schema.optionalKey(Schema.String),
});

/**
 * A list answer: the items under `key` (none when Google leaves the key out, as it does for an
 * empty list) and the next page's token.
 */
export const pageOf =
  <A>(key: string, item: Schema.Codec<A, unknown>) =>
  (body: unknown) =>
    Effect.all({
      items: Effect.succeed(
        Predicate.hasProperty(body, key) ? body[key] : []
      ).pipe(service.as(Schema.Array(item))),
      token: Effect.succeed(body).pipe(service.as(Token)),
    }).pipe(
      Effect.map(({ items, token }) => ({
        items,
        next_page_token: token.nextPageToken ?? null,
      }))
    );

/** One page of a list, with its size on the wide event. */
export const getPage = <A>(
  input: {
    readonly account?: string | undefined;
    readonly limit?: number | undefined;
    readonly page_token?: string | undefined;
    readonly filter?: string | undefined;
  },
  path: string,
  key: string,
  item: Schema.Codec<A, unknown>
) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path,
      query: {
        filter: input.filter,
        pageSize: input.limit,
        pageToken: input.page_token,
      },
    })
    .pipe(
      Effect.flatMap(pageOf(key, item)),
      Effect.tap(({ items }) => note({ count: items.length }))
    );
