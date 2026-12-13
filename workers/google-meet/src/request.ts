// How the handlers ask Meet: paths with every id encoded, one GET or a page of a list, and the
// ids and counts each call puts on its wide event (never names, emails or what was said).
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";

const at = encodeURIComponent;

/** Where a request goes: a path template, and the values connect fills it in with. */
export interface Where {
  readonly path: string;
  readonly params?: Readonly<Record<string, string>> | undefined;
}

/** What lies below `above`: `rest` a template, its values in `params`. */
export const below = (
  above: Where,
  rest: string,
  params: Readonly<Record<string, string>> = {}
): Where => ({
  params: { ...above.params, ...params },
  path: `${above.path}${rest}`,
});

export const paths = {
  conference: (conference: string): Where => ({
    params: { conference },
    path: "/v2/conferenceRecords/{conference}",
  }),
  member: (space: string, member: string): Where =>
    below(paths.space(space), "/members/{member}", { member }),
  participant: (conference: string, participant: string): Where =>
    below(paths.conference(conference), "/participants/{participant}", {
      participant,
    }),
  space: (space: string): Where => ({
    params: { space },
    path: "/v2/spaces/{space}",
  }),
  transcript: (conference: string, transcript: string): Where =>
    below(paths.conference(conference), "/transcripts/{transcript}", {
      transcript,
    }),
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
  where: Where,
  schema: Schema.Codec<A, unknown>
) =>
  service.send({ account, method: "GET", ...where }).pipe(service.as(schema));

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
  where: Where,
  key: string,
  item: Schema.Codec<A, unknown>
) =>
  service
    .send({
      account: input.account,
      method: "GET",
      ...where,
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
