// Every answer of a service that lists discovered items has each item's token blanked, as the
// list holds them: the list kept for cache_seconds, read again before the request once that has
// passed. An answer can still name an item that read did not hold, one added since, whose token
// connect does not know and so could not blank, at the list's path or any other. Before an answer
// is handed back it is judged (discovered-check.ts): one that names an item the list does not
// hold, or holds a credential's value, makes connect read the list again and blank the answer
// with what it now holds; still unsafe, or not JSON and mentioning a credential at all, it is
// withheld.
import { Effect, Option, Redacted, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { scrubAll } from "./api.ts";
import type { ApiResponse } from "./api.ts";
import { ServiceUnavailable } from "./contracts.ts";
import type { Discovered, Service } from "./contracts.ts";
import type { Item } from "./discovered-bounds.ts";
import { judgedBy, unsafeIn } from "./discovered-check.ts";
import { Discovery, discoveryKey, readList } from "./discovered.ts";

const isText = Schema.is(Schema.String);
const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/** The tokens of these items, to blank. */
const tokensOf = (items: readonly Item[]) =>
  items.flatMap(({ token }) =>
    token === undefined ? [] : [Redacted.make(token)]
  );

/**
 * The answer with these tokens blanked from its body and headers, whatever their length, as send
 * blanks the tokens it is given beside its own; nothing when its body no longer reads as JSON.
 */
const blankedWith = (
  response: ApiResponse,
  base64: boolean,
  tokens: readonly Redacted.Redacted[]
): ApiResponse | undefined => {
  const scrub = (text: string, encoding: BufferEncoding) =>
    scrubAll(Buffer.from(text, encoding), [], tokens).toString(encoding);
  const headers = Object.fromEntries(
    Object.entries(response.headers).map(([name, value]) => [
      name,
      scrub(value, "utf-8"),
    ])
  );
  const { body } = response;
  if (body === null || body === undefined) {
    return { ...response, headers };
  }
  if (isText(body)) {
    return {
      ...response,
      body: scrub(body, base64 ? "base64" : "utf-8"),
      headers,
    };
  }
  const parsed = parseJson(scrub(JSON.stringify(body), "utf-8"));
  return Option.isSome(parsed)
    ? { ...response, body: parsed.value, headers }
    : undefined;
};

/**
 * An answer of a service that lists discovered items, with every item's token blanked: `answer`
 * sends the request and blanks the tokens it is given. The list kept for cache_seconds is used,
 * or read before the request when none is kept that recently. When the answer names an item that
 * read did not hold or still holds a credential's value, the list is read again (once within the
 * few seconds a read stands in, however often it is asked) and the answer blanked with what it
 * now holds. Still unsafe, or not JSON and mentioning a credential or an item at all, the answer
 * is withheld: what to blank in it is not known. The request was sent all the same.
 */
export const answeredWithItems = <E, R>(
  service: Service,
  discovered: Discovered,
  record: AccountRecord,
  base64: boolean,
  answer: (
    blank: readonly Redacted.Redacted[]
  ) => Effect.Effect<ApiResponse, E, R>
) =>
  Effect.gen(function* checkedAnswer() {
    const kept = yield* (yield* Discovery).kept(
      discoveryKey(service, record),
      discovered.cache_seconds
    );
    const known =
      kept?.items ?? (yield* readList(service, discovered, record)).items.items;
    const judged = judgedBy(service, discovered);
    const response = yield* answer(tokensOf(known));
    const found = unsafeIn(judged, response, base64, known);
    if (found === undefined) {
      return response;
    }
    const log = yield* EvlogLogger;
    log.set({ connect: { discovered: { unsafe_answer: found } } });
    const withheld = new ServiceUnavailable({
      reason: `${service.name} answered with an item or a credential the account's list does not account for, so the answer is withheld: what in it to blank is not known. The request was sent; do not repeat a write on this failure alone.`,
      service: service.id,
    });
    // An answer that is not JSON and mentions a credential is not made safe by any read.
    if (found === "opaque") {
      return yield* withheld;
    }
    const holds = (items: readonly Item[]) => {
      const tried = blankedWith(response, base64, tokensOf(items));
      return (
        tried !== undefined &&
        unsafeIn(judged, tried, base64, items) === undefined
      );
    };
    // The request went out before this read: a read that fails withholds the answer the same way,
    // so the caller is told the request was sent whatever stopped the read.
    const fresh = yield* readList(service, discovered, record, holds).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({ connect: { discovered: { reread_failed: failure._tag } } });
        })
      ),
      Effect.mapError(() => withheld)
    );
    const { items } = fresh.items;
    const blanked = blankedWith(response, base64, tokensOf(items));
    const still =
      blanked === undefined
        ? "token"
        : unsafeIn(judged, blanked, base64, items);
    if (blanked === undefined || still !== undefined) {
      log.set({ connect: { discovered: { withheld: still } } });
      return yield* withheld;
    }
    return blanked;
  });
