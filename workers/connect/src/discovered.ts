// Requests to an origin an account discovers (api.discovered): connect reads the list of items
// itself with the account's token, keeps it for cache_seconds, and sends to one of a target's
// addresses inside the bounds (discovered-bounds.ts), with that item's own token. Neither token
// is passed on, and no redirect is followed.
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  Semaphore,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { AccountRecord } from "./accounts.ts";
import { AnswerNamesTrusted, readAnswerJson } from "./answer-json.ts";
import {
  credential,
  manual,
  readCapped,
  send,
  urlOf,
  withClientId,
} from "./api.ts";
import type { ApiRequest, ApiResponse } from "./api.ts";
import {
  AnswerTooLarge,
  RequestRefused,
  ServiceUnavailable,
  SignInRequired,
} from "./contracts.ts";
import type { Discovered, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { choose, itemsOf } from "./discovered-bounds.ts";
import type { Item, Refusal } from "./discovered-bounds.ts";
import { namedInputs } from "./inputs.ts";
import { settings } from "./settings.ts";

/** One read of an account's items, and when it was made. */
interface Read {
  readonly at: number;
  readonly items: readonly Item[];
  /** Read because the one before did not hold what was asked: the next few seconds stand on it. */
  readonly forced: boolean;
}

export interface DiscoveryCalls {
  /** The account's items as last read, if that read is younger than `seconds`. */
  readonly kept: (
    key: string,
    seconds: number
  ) => Effect.Effect<Read | undefined>;
  /** The account's items as last read, however long ago. */
  readonly last: (key: string) => Effect.Effect<Read | undefined>;
  readonly keep: (
    key: string,
    items: readonly Item[],
    forced?: boolean
  ) => Effect.Effect<Read>;
  /** `effect`, run while no other read of the same account's items runs. */
  readonly serial: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
}

/** How long a read stands in for a new one, whatever asks: a caller naming targets at random costs one read of the list per this, not one per call. */
const MOST_READS_EVERY_MS = 10_000;

/** What the reads of an account's items are kept under. */
export const discoveryKey = (service: Service, record: AccountRecord) =>
  `${service.id}\u0000${record.account}`;

/** What connect has read of each account's items, in memory only: a restart reads them again. */
export class Discovery extends Context.Service<Discovery, DiscoveryCalls>()(
  "connect/Discovery"
) {}

export const discoveryLive: Layer.Layer<Discovery> = Layer.sync(
  Discovery,
  () => {
    const reads = new Map<string, Read>();
    const locks = new Map<string, Semaphore.Semaphore>();
    const lockOf = (key: string) => {
      const known = locks.get(key);
      if (known !== undefined) {
        return known;
      }
      const made = Semaphore.makeUnsafe(1);
      locks.set(key, made);
      return made;
    };
    return Discovery.of({
      serial: (key, effect) =>
        effect.pipe(Semaphore.withPermits(lockOf(key), 1)),
      keep: (key, items, forced = false) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            const read = { at, forced, items };
            reads.set(key, read);
            return read;
          })
        ),
      last: (key) => Effect.sync(() => reads.get(key)),
      kept: (key, seconds) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            const read = reads.get(key);
            return read !== undefined && now - read.at < seconds * 1000
              ? read
              : undefined;
          })
        ),
    });
  }
);

/**
 * The account's items, read from `from` with its token: an answer that is not a readable list is
 * a failure, never an empty list. A refused token comes back as `refused`.
 */
const readItems = Effect.fnUntraced(function* readItems(
  service: Service,
  discovered: Discovered,
  token: Redacted.Redacted
) {
  const client = yield* HttpClient.HttpClient;
  const url = yield* urlOf(service, {
    method: "GET",
    path: discovered.from.path,
    query: discovered.from.query,
  });
  const unavailable = (reason: string) =>
    new ServiceUnavailable({
      reason: `${service.name} did not list what the account reaches: ${reason}`,
      service: service.id,
    });
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  const response = yield* manual(
    client.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeaders(service.api.headers ?? {}),
        credential(service, token),
        HttpClientRequest.acceptJson
      )
    )
  ).pipe(
    Effect.timeout("30 seconds"),
    Effect.mapError((failure) => unavailable(failure._tag))
  );
  if (response.status === 401) {
    return "refused" as const;
  }
  if (response.status < 200 || response.status >= 300) {
    return yield* unavailable(`status ${response.status}`);
  }
  const bytes = yield* readCapped(
    response,
    most,
    (size) => new AnswerTooLarge({ bytes: size, most, service: service.id })
  ).pipe(
    Effect.catchTag("HttpClientError", (failure) =>
      Effect.fail(unavailable(failure._tag))
    )
  );
  // Read as every service answer is: names that cannot be trusted, or nesting past the bound,
  // and nothing of it is walked.
  const read = readAnswerJson(
    bytes.toString("utf-8"),
    Option.getOrUndefined(yield* AnswerNamesTrusted)
  );
  if ("unread" in read) {
    return yield* unavailable(
      read.unread === "not_json"
        ? "its answer is not JSON"
        : "its answer cannot be read with certainty"
    );
  }
  const items = itemsOf(discovered, read.json);
  // Two items under one id cannot be told apart: whichever came first would get the other's
  // requests. Such a list is refused whole.
  const ids = new Set(items.map(({ id }) => id));
  if (ids.size !== items.length) {
    return yield* unavailable("it lists more than one item under the same id");
  }
  return items;
});

/**
 * The account's items, read from `from` with its token, one read at a time per account: a read
 * that finished in the last few seconds, while this one waited its turn, stands in for it. One
 * that does not `hold` what the caller needs is read past once in those seconds, never more: a
 * caller who keeps asking for what the list does not hold costs one more read, not one each. A
 * refused token is renewed once, as for any request.
 */
export const readList = Effect.fn("connect.readList")(function* readList(
  given: Service,
  discovered: Discovered,
  record: AccountRecord,
  holds: (items: readonly Item[]) => boolean = () => true
) {
  // The list is asked for as the account's every request is: with the client id it sends.
  const service = withClientId(given, record.client_id);
  const credentials = yield* Credentials;
  const discovery = yield* Discovery;
  const key = discoveryKey(service, record);
  return yield* discovery.serial(
    key,
    Effect.gen(function* freshRead() {
      const now = yield* Clock.currentTimeMillis;
      const last = yield* discovery.last(key);
      const recent = last !== undefined && now - last.at < MOST_READS_EVERY_MS;
      // Read because the last read did not hold what was asked: the next ten seconds stand on it.
      const forced = last !== undefined && !holds(last.items);
      if (recent && (!forced || last.forced)) {
        return {
          items: last,
          token: yield* credentials.token(service, record),
        };
      }
      const token = yield* credentials.token(service, record);
      const first = yield* readItems(service, discovered, token);
      if (first !== "refused") {
        return { items: yield* discovery.keep(key, first, forced), token };
      }
      const renewed = yield* credentials.token(service, record, token);
      const second = yield* readItems(service, discovered, renewed);
      if (second !== "refused") {
        return {
          items: yield* discovery.keep(key, second, forced),
          token: renewed,
        };
      }
      const reason = `${service.name} refused a sign-in that had just been renewed.`;
      return yield* new SignInRequired({
        account: record.account,
        reason,
        service: record.service,
        sign_in_url: yield* credentials.broken(service, record, reason),
      });
    })
  );
});

/** Why no address of a target was used, as counts per bound: never the addresses themselves. */
const summary = (refused: Readonly<Partial<Record<Refusal, number>>>) => {
  const parts = Object.entries(refused).map(
    ([why, count]) => `${why} ${count}`
  );
  return parts.length === 0 ? "it lists none" : parts.join(", ");
};

type Tried =
  | { readonly _tag: "Answered"; readonly response: ApiResponse }
  | { readonly _tag: "TokenRefused"; readonly response: ApiResponse }
  | { readonly _tag: "NoneAnswered"; readonly reason: string }
  | { readonly _tag: "NotListed" };

/**
 * Send to a target as an account: its addresses one after another until one answers, with the
 * item's token and nothing of the account's. The list is read again, once, when the target is
 * not in it, none of its addresses answers, or the target refuses its token.
 */
export const sendToTarget = Effect.fn("connect.sendToTarget")(
  function* sendToTarget(
    given: Service,
    discovered: Discovered,
    record: AccountRecord,
    request: ApiRequest,
    target: string
  ) {
    // The client id a sign-in by code (or an OAuth app) sends with every request goes here too.
    const service = withClientId(given, record.client_id);
    // Only a path under the target goes there: never the identity address a request may name
    // instead, which would take the item's token past the bounds.
    if (request.url !== undefined) {
      return yield* new RequestRefused({
        reason:
          "a request to a target goes to a path of it, not to another address",
      });
    }
    // An input fills only where its declaration says, at the service's own origin: a body that
    // names one is refused here, not sent with the marker as it is.
    const body = Schema.decodeUnknownOption(Schema.Json)(request.body);
    if (
      request.body !== undefined &&
      (Option.isNone(body) || namedInputs(body.value).length > 0)
    ) {
      return yield* new RequestRefused({
        reason: `${service.name}: a request to a target carries no input of the person's`,
      });
    }
    const credentials = yield* Credentials;
    const discovery = yield* Discovery;
    const key = discoveryKey(service, record);

    const fresh = readList(service, discovered, record);

    const attempt = (items: readonly Item[], accountToken: Redacted.Redacted) =>
      Effect.gen(function* attemptTarget() {
        const item = items.find(({ id }) => id === target);
        const choice = choose(discovered, items, target);
        if (item === undefined || choice === undefined) {
          return { _tag: "NotListed" } satisfies Tried;
        }
        if (item.token === undefined || choice.origins.length === 0) {
          return {
            _tag: "NoneAnswered",
            reason:
              item.token === undefined
                ? "it comes with no token"
                : `no address of it may carry its token (${summary(choice.refused)})`,
          } satisfies Tried;
        }
        const token = Redacted.make(item.token);
        let last = "";
        for (const origin of choice.origins) {
          const at: Service = {
            ...service,
            api: { ...service.api, base_url: origin },
          };
          // The account's token is handed as a filled secret: blanked in the answer, and with it
          // no redirect is followed, so nothing goes past the address the bounds chose.
          const others = items.flatMap((each) =>
            each.token === undefined || each === item
              ? []
              : [Redacted.make(each.token)]
          );
          const sent = yield* send(at, token, request, [
            accountToken,
            ...others,
          ]).pipe(
            Effect.catchTag("ServiceUnavailable", (failure) =>
              Effect.succeed({ unavailable: failure.reason })
            )
          );
          if ("unavailable" in sent) {
            last = sent.unavailable;
          } else {
            return sent.status === 401
              ? ({ _tag: "TokenRefused", response: sent } satisfies Tried)
              : ({ _tag: "Answered", response: sent } satisfies Tried);
          }
        }
        return {
          _tag: "NoneAnswered",
          reason: `none of its ${choice.origins.length} addresses answered: ${last}`,
        } satisfies Tried;
      });

    // A read within cache_seconds is used; so is one from the last few seconds, which is also
    // final: a missing or silent target is not a reason to read the list again so soon.
    const now = yield* Clock.currentTimeMillis;
    const last = yield* discovery.last(key);
    const recent =
      last !== undefined && now - last.at < MOST_READS_EVERY_MS
        ? last
        : undefined;
    const usable =
      (yield* discovery.kept(key, discovered.cache_seconds)) ?? recent;
    const known =
      usable === undefined
        ? yield* fresh
        : { items: usable, token: yield* credentials.token(service, record) };
    const first = yield* attempt(known.items.items, known.token);
    if (first._tag === "Answered") {
      return first.response;
    }
    // What a read made just now says is final; an older read is read again first.
    const final =
      usable === undefined || recent !== undefined
        ? first
        : yield* fresh.pipe(
            Effect.flatMap(({ items, token }) => attempt(items.items, token))
          );
    if (final._tag === "Answered" || final._tag === "TokenRefused") {
      return final.response;
    }
    return yield* new ServiceUnavailable({
      reason:
        final._tag === "NotListed"
          ? `${service.name} lists no ${target} for this account`
          : `${service.name}: ${target}: ${final.reason}`,
      service: service.id,
    });
  }
);
