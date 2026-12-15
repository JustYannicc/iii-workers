// Nothing of a discovered service's answer reaches the caller except its status, the fields its
// worker declared for that path, of the declared types (answer-kept.ts), and a count in its
// Retry-After or rate-limit headers. Every item token the list holds is blanked before anything
// is copied; a kept string that may hold a credential is blanked on its own (discovered-check.ts);
// and an answer naming an item the list read did not hold has the list read again first.

import { Effect, Option, Redacted, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { copiedOut } from "./answer-kept.ts";
import { scrubAll } from "./api.ts";
import type { ApiResponse } from "./api.ts";
import { ServiceUnavailable } from "./contracts.ts";
import type { Discovered, Service } from "./contracts.ts";
import type { Item } from "./discovered-bounds.ts";
import {
  blankedSuspicious,
  judgedBy,
  namesUnknownItem,
} from "./discovered-check.ts";
import { Discovery, discoveryKey, readList } from "./discovered.ts";

const isText = Schema.is(Schema.String);
const isJson = Schema.is(Schema.Json);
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

/** The headers whose value, a whole number, a caller may need: when to ask again, how many left. */
const COUNTED_HEADERS = new Set([
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "retry-after",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
]);
const COUNT = /^\d{1,10}$/u;

/** The request an answer is for, as the check needs it: its path as named, and whether base64. */
interface Asked {
  readonly path: string;
  readonly base64: boolean;
}

/**
 * The answer as the caller may have it: its status, only what its worker declared its path keeps,
 * copied out, and of its headers only counts (Retry-After, rate limits). Nothing when the path is
 * not declared, or a 2xx answer is text or bytes rather than JSON or not of the declared kind at
 * its top. An empty answer, and one whose status is not 2xx, comes back as status and counts.
 */
const keptOf = (
  discovered: Discovered,
  asked: Asked,
  response: ApiResponse
): ApiResponse | undefined => {
  const declared = (discovered.answers ?? []).find(
    ({ path }) => path === asked.path
  );
  if (declared === undefined) {
    return undefined;
  }
  const { body, status } = response;
  // Of the headers only a number of seconds or requests left is kept: a header is no declared
  // field, and a location or a link can carry what the body may not.
  const headers = Object.fromEntries(
    Object.entries(response.headers).flatMap(([name, value]) =>
      COUNTED_HEADERS.has(name.toLowerCase()) && COUNT.test(value.trim())
        ? [[name, value.trim()]]
        : []
    )
  );
  // A refusal, an error or a redirect is its status and its counts: what it says is no field
  // the worker declared, and the caller still learns when to ask again.
  const answered = status >= 200 && status < 300;
  if (body === null || body === undefined || !answered) {
    return { body: null, content_type: null, headers, status };
  }
  if (asked.base64 || isText(body)) {
    return undefined;
  }
  const copy = copiedOut(declared.keeps, body);
  return copy === undefined
    ? undefined
    : { body: copy.value, content_type: "application/json", headers, status };
};

/** The ids of these items. */
const idsOf = (items: readonly Item[]) => new Set(items.map(({ id }) => id));

/** The answer with each kept string that may hold a credential blanked, that string alone. */
const withSuspiciousBlanked = (copy: ApiResponse): ApiResponse => ({
  ...copy,
  body: isJson(copy.body) ? blankedSuspicious(copy.body) : copy.body,
});

/**
 * An answer of a service that lists discovered items, as its caller may have it: nothing of it
 * reaches the caller except its status, the fields its worker declared for that path, of the
 * declared types, copied out of it, and the counts of its headers; every item token connect knows
 * is blanked before; `answer` sends the request and blanks the tokens it is given. An answer at a
 * path not declared, not JSON, or not of the declared kind is withheld whole. A kept string that
 * may hold a credential is blanked on its own. An answer that names an item the list read did not
 * hold has the list read again (once within the few seconds a read stands in, however often it is
 * asked), blanked with what it now holds and copied out again; still naming one, it is withheld.
 * The list kept for cache_seconds is used, or read before the request when none is kept that
 * recently. The request was sent all the same.
 */
export const answeredWithItems = <E, R>(
  service: Service,
  discovered: Discovered,
  record: AccountRecord,
  asked: Asked,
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
    const judged = judgedBy(discovered);
    const response = yield* answer(tokensOf(known));
    const log = yield* EvlogLogger;
    const withheld = new ServiceUnavailable({
      reason: `${service.name}'s answer is withheld: its worker did not declare it, or it names an item the account's list does not hold. The request was sent; do not repeat a write on this failure alone.`,
      service: service.id,
    });
    const copy = keptOf(discovered, asked, response);
    if (copy === undefined) {
      log.set({ connect: { discovered: { withheld: "undeclared" } } });
      return yield* withheld;
    }
    if (
      !isJson(copy.body) ||
      !namesUnknownItem(judged, copy.body, idsOf(known))
    ) {
      return withSuspiciousBlanked(copy);
    }
    log.set({ connect: { discovered: { unknown_item: true } } });
    const againKept = (items: readonly Item[]) => {
      const blanked = blankedWith(response, asked.base64, tokensOf(items));
      return blanked === undefined
        ? undefined
        : keptOf(discovered, asked, blanked);
    };
    const holds = (items: readonly Item[]) => {
      const tried = againKept(items);
      return (
        tried !== undefined &&
        !(
          isJson(tried.body) &&
          namesUnknownItem(judged, tried.body, idsOf(items))
        )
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
    const again = againKept(items);
    if (
      again === undefined ||
      (isJson(again.body) && namesUnknownItem(judged, again.body, idsOf(items)))
    ) {
      log.set({ connect: { discovered: { withheld: "unknown_item" } } });
      return yield* withheld;
    }
    return withSuspiciousBlanked(again);
  });
