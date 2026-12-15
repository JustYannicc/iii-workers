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
import { copiedOut } from "./answer-kept.ts";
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

/** The headers whose value, a whole number, a caller may need: when to ask again, how many left. */
const COUNTED_HEADER =
  /^(?:retry-after|x-ratelimit-[a-z-]+|ratelimit-[a-z-]+)$/u;
const COUNT = /^\d{1,10}$/u;

/** The request an answer is for, as the check needs it: its path as named, and whether base64. */
interface Asked {
  readonly path: string;
  readonly base64: boolean;
}

/**
 * The answer as the caller may have it: its status, only what its worker declared its path keeps,
 * copied out, and of its headers only counts (Retry-After, rate limits); nothing when the path is
 * not declared, the answer is text or bytes rather than JSON, or it is not of the declared kind
 * at its top. An empty answer stays empty.
 */
const keptOf = (
  discovered: Discovered,
  asked: Asked,
  response: ApiResponse
): ApiResponse | undefined => {
  const declared = discovered.answers.find(({ path }) => path === asked.path);
  if (declared === undefined) {
    return undefined;
  }
  const { body, status } = response;
  // Of the headers only a number of seconds or requests left is kept: a header is no declared
  // field, and a location or a link can carry what the body may not.
  const headers = Object.fromEntries(
    Object.entries(response.headers).flatMap(([name, value]) =>
      COUNTED_HEADER.test(name.toLowerCase()) && COUNT.test(value.trim())
        ? [[name, value.trim()]]
        : []
    )
  );
  if (body === null || body === undefined) {
    return { body, content_type: null, headers, status };
  }
  if (asked.base64 || isText(body)) {
    return undefined;
  }
  const copy = copiedOut(declared.keeps, body);
  return copy === undefined
    ? undefined
    : { body: copy.value, content_type: "application/json", headers, status };
};

/**
 * An answer of a service that lists discovered items, as its caller may have it: nothing of it
 * reaches the caller except the fields its worker declared for that path, of the declared types,
 * copied out of it, with every item token connect knows blanked; `answer` sends the request and
 * blanks the tokens it is given. An answer at a path not declared, not JSON, or not of the
 * declared kind is withheld whole. What is kept is judged again (discovered-check.ts): when it
 * names an item the list read did not hold or still holds a credential's value, the list is read
 * again (once within the few seconds a read stands in, however often it is asked), the answer
 * blanked with what it now holds and copied out again; still unsafe, it is withheld. The list
 * kept for cache_seconds is used, or read before the request when none is kept that recently.
 * The request was sent all the same.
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
    const judged = judgedBy(service, discovered);
    const response = yield* answer(tokensOf(known));
    const log = yield* EvlogLogger;
    const withheld = new ServiceUnavailable({
      reason: `${service.name}'s answer is withheld: its worker did not declare it, or it holds an item or a credential the account's list does not account for. The request was sent; do not repeat a write on this failure alone.`,
      service: service.id,
    });
    const copy = keptOf(discovered, asked, response);
    if (copy === undefined) {
      log.set({ connect: { discovered: { withheld: "undeclared" } } });
      return yield* withheld;
    }
    const found = unsafeIn(judged, copy, false, known);
    if (found === undefined) {
      return copy;
    }
    log.set({ connect: { discovered: { unsafe_answer: found } } });
    if (found === "opaque") {
      return yield* withheld;
    }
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
        unsafeIn(judged, tried, false, items) === undefined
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
    const still =
      again === undefined ? "token" : unsafeIn(judged, again, false, items);
    if (again === undefined || still !== undefined) {
      log.set({ connect: { discovered: { withheld: still } } });
      return yield* withheld;
    }
    return again;
  });
