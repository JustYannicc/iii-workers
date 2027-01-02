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
import { AnswerTooLarge } from "./contracts.ts";
import type { Discovered, Service } from "./contracts.ts";
import { credentialOf } from "./credential-parts.ts";
import { Credentials } from "./credentials.ts";
import { choose, itemsOf } from "./discovered-bounds.ts";
import type { Item, Refusal } from "./discovered-bounds.ts";
import {
  fromSaid,
  isMaybeMade,
  requestRefused,
  signInRequired,
  unavailable as serviceUnavailable,
} from "./failures.ts";
import { namedInputs } from "./inputs.ts";
import { observeRefusal, rateLimitObserver } from "./limits.ts";
import { kindSaid, nameOf, say, statusSaid } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";
import { beforeUse } from "./token-use.ts";
import { traceWithoutUrl } from "./traced.ts";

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

/** The longest a service may have its list kept (cache_seconds). */
const LONGEST_KEPT_MS = 60 * 60 * 1000;

/**
 * What the reads of an account's items are kept under: the account by its id, and the credential it
 * holds, so what was read for one account is never used for another stored under its name since, nor
 * for one signed in anew.
 */
export const discoveryKey = (service: Service, record: AccountRecord) =>
  JSON.stringify([
    service.id,
    record.account,
    record.account_id ?? record.connected_at,
    credentialOf(record),
  ]);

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
            // One no account asks for any more, removed or signed in anew, is not kept for good.
            for (const [other, { at: then }] of reads) {
              if (at - then > LONGEST_KEPT_MS) {
                reads.delete(other);
                // At worst its list is read twice at once, should someone ask for it just now.
                if (other !== key) {
                  locks.delete(other);
                }
              }
            }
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
  record: AccountRecord,
  token: Redacted.Redacted
) {
  const client = yield* HttpClient.HttpClient;
  const url = yield* urlOf(service, {
    method: "GET",
    path: discovered.from.path,
    query: discovered.from.query,
  });
  const unavailable = (reason: Said) =>
    serviceUnavailable(
      service.id,
      say("discovered.not-listed", { reason, service: nameOf(service) })
    );
  const { most_answer_megabytes: megabytes } = yield* settings.get;
  const most = Math.floor(megabytes * 1024 * 1024);
  yield* beforeUse(record);
  const response = yield* traceWithoutUrl(
    "GET",
    undefined,
    manual(
      client.execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeaders(service.api.headers ?? {}),
          credential(service, token),
          HttpClientRequest.acceptJson
        )
      )
    )
  ).pipe(
    Effect.timeout("30 seconds"),
    // The transport's own message names the address and its text, so only the kind is said.
    Effect.mapError((failure) =>
      unavailable(
        kindSaid(failure._tag === "TimeoutError" ? "timeout" : "transport")
      )
    )
  );
  if (response.status === 401) {
    return "refused" as const;
  }
  if (response.status < 200 || response.status >= 300) {
    yield* observeRefusal(record, service.id, response);
    return yield* unavailable(statusSaid(response.status));
  }
  const bytes = yield* readCapped(
    response,
    most,
    (size) => new AnswerTooLarge({ bytes: size, most, service: service.id })
  ).pipe(
    Effect.catchTag("HttpClientError", () =>
      Effect.fail(unavailable(kindSaid("transport")))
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
        ? say("discovered.not-json")
        : say("discovered.not-certain")
    );
  }
  const items = itemsOf(discovered, read.json);
  // Two items under one id cannot be told apart: whichever came first would get the other's
  // requests. Such a list is refused whole.
  const ids = new Set(items.map(({ id }) => id));
  if (ids.size !== items.length) {
    return yield* unavailable(say("discovered.same-id"));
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
      const first = yield* readItems(service, discovered, record, token);
      if (first !== "refused") {
        return { items: yield* discovery.keep(key, first, forced), token };
      }
      const renewed = yield* credentials.token(service, record, token);
      const second = yield* readItems(service, discovered, record, renewed);
      if (second !== "refused") {
        return {
          items: yield* discovery.keep(key, second, forced),
          token: renewed,
        };
      }
      const reason = say("discovered.renewed-refused", {
        service: nameOf(service),
      });
      return yield* signInRequired({
        account: record.account,
        reason,
        service: record.service,
        sign_in_url: yield* credentials.broken(service, record, reason),
      });
    })
  );
});

/** Each of connect's own refusals of an address (discovered-bounds.ts), by its phrase. */
const REFUSALS = [
  ["unreadable", "discovered.refusal.unreadable"],
  ["not_https", "discovered.refusal.not_https"],
  ["host", "discovered.refusal.host"],
  ["certificate", "discovered.refusal.certificate"],
  ["address", "discovered.refusal.address"],
  ["private", "discovered.refusal.private"],
] as const satisfies readonly (readonly [Refusal, string])[];

/** Counts joined by a comma, as one sentence. */
const listed = (parts: readonly Said[]): Said | undefined => {
  const [first, ...rest] = parts;
  if (first === undefined) {
    return undefined;
  }
  const others = listed(rest);
  return others === undefined
    ? first
    : say("discovered.listed", { first, rest: others });
};

/** Why no address of a target was used, as counts per bound: never the addresses themselves. */
const summary = (refused: Readonly<Partial<Record<Refusal, number>>>): Said =>
  listed(
    REFUSALS.flatMap(([why, phrase]) => {
      const count = refused[why];
      return count === undefined
        ? []
        : [say("discovered.refused", { count, why: say(phrase) })];
    })
  ) ?? say("discovered.lists-none");

type Tried =
  | { readonly _tag: "Answered"; readonly response: ApiResponse }
  | { readonly _tag: "TokenRefused"; readonly response: ApiResponse }
  | { readonly _tag: "NoneAnswered"; readonly reason: Said }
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
      return yield* requestRefused(say("discovered.path-only"));
    }
    // An input fills only where its declaration says, at the service's own origin: a body that
    // names one is refused here, not sent with the marker as it is.
    const body = Schema.decodeUnknownOption(Schema.Json)(request.body);
    if (
      request.body !== undefined &&
      (Option.isNone(body) || namedInputs(body.value).length > 0)
    ) {
      return yield* requestRefused(
        say("discovered.no-input", { service: nameOf(service) })
      );
    }
    const credentials = yield* Credentials;
    const discovery = yield* Discovery;
    const key = discoveryKey(service, record);

    const onRateLimit = yield* rateLimitObserver(record, service.id);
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
                ? say("discovered.no-token")
                : say("discovered.no-address", {
                    refused: summary(choice.refused),
                  }),
          } satisfies Tried;
        }
        const token = Redacted.make(item.token);
        let last = say("said.nothing");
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
          // The address is the service's choice: no span records it (api.ts).
          const sent = yield* send(
            at,
            token,
            request,
            [accountToken, ...others],
            false,
            "listed",
            "request",
            { refused: onRateLimit }
          ).pipe(
            // send's own failure, in connect's words. A change that may have been made at one address
            // is not sent to the next.
            Effect.catchTag("ServiceUnavailable", (failure) =>
              isMaybeMade(failure)
                ? Effect.fail(failure)
                : Effect.succeed({ unavailable: fromSaid(failure) })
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
          reason: say("discovered.none-answered", {
            count: choice.origins.length,
            last,
          }),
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
    // The target is the caller's, and the list's ids the service's, so it is not repeated.
    return yield* serviceUnavailable(
      service.id,
      final._tag === "NotListed"
        ? say("discovered.no-such-target", { service: nameOf(service) })
        : say("discovered.target-failed", {
            reason: final.reason,
            service: nameOf(service),
          })
    );
  }
);
