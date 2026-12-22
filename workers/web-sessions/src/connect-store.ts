// Sessions kept by Connect, which owns a person's accounts and their credentials. Each account's
// session is a secret Connect owns, `connect.web.<site>.<account>`, empty as `{}`, with Connect
// and web-sessions as its consumers; Connect never reads it (any worker on the engine still can
// add itself: see the README's Whom it trusts). web-sessions reads it by that name with
// `secrets::resolve` and replaces it only with `secrets::compare-and-set` against what it read.
// Only a sign-in's first save asks Connect for the place (`connect::web-sessions::session`,
// which creates an account's empty secret, for an account Connect keeps); every other read, save and
// forget finds the secret there or treats the account as gone, so an account the person removed
// in Connect stays removed, even with a run in flight. A visitor's session is nobody's account
// and stays in web-sessions' own store.
import { webClaim } from "connect/contracts";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { GUEST } from "./account-of.ts";
import { webSession } from "./connect-contracts.ts";
import { compareAndSet } from "./registry.ts";
import { engineSessions, Saved, Sessions, StoreFailed } from "./store.ts";

const SavedJson = Schema.fromJsonString(Saved);

/** Connect's empty session: the account exists, nobody signed it in yet. */
export const EMPTY = "{}";

/** The name of the secret Connect keeps an account's session in, as its contract states it. */
export const connectName = (site: string, account: string) =>
  `connect.web.${site}.${account}`;

const failed = (operation: string, reason: string) =>
  new StoreFailed({ operation, reason });

/** The raw value a secret holds, or none when it is gone. */
const rawAt = (name: string, operation: string) =>
  resolveSecret(`secret://${name}`).pipe(
    Effect.map((value) => Option.some(Redacted.value(value))),
    Effect.catchIf(
      (e) => e.code === "SECRET_NOT_FOUND",
      () => Effect.succeed(Option.none<string>())
    ),
    Effect.mapError((e) => failed(operation, e.message))
  );

/** What a refusal of Connect's means for the person, where it is theirs to fix. */
const REASONS = new Map([
  [
    "NotAKeeper",
    "Connect does not let this worker keep web sessions: name it in CONNECT_WEB_SESSION_KEEPERS",
  ],
  [
    "UnknownService",
    "Connect keeps no web accounts for this site: register its web_session service with Connect",
  ],
  [
    "AccountNotFound",
    "Connect keeps no such account: the person adds it with Connect on Connect's page, which then signs it in",
  ],
]);

/**
 * Where Connect keeps an account's session, and who reads it; creates its empty secret. The name
 * is the one Connect returns; one other than the name every read finds it by is refused, so a
 * session is never saved where the next read would not look.
 */
const placeOf = (site: string, account: string, operation: string) =>
  call(webSession, { account, site }).pipe(
    Effect.mapError((e) => {
      const reason = REASONS.get(e._tag) ?? e.message;
      return e._tag === "AccountNotFound"
        ? new StoreFailed({ operation, reason, code: "account_not_found" })
        : failed(operation, reason);
    }),
    Effect.flatMap(({ consumers, secret }) => {
      const name = secret.replace(/^secret:\/\//u, "");
      return name === connectName(site, account)
        ? Effect.succeed({ consumers, name })
        : Effect.fail(
            failed(
              operation,
              "Connect keeps this account's session under another name than web-sessions reads it by; nothing was saved"
            )
          );
    })
  );

/** Replaces the session if it still holds `expected`; fails when it changed or is gone. */
const swap = (
  site: string,
  account: string,
  expected: string,
  value: string,
  operation: string,
  known?: { readonly consumers: readonly string[]; readonly name: string }
) =>
  Effect.gen(function* replace() {
    // The secret is there, so asking for its place brings nothing into being.
    const place = known ?? (yield* placeOf(site, account, operation));
    const { swapped } = yield* call(compareAndSet, {
      consumers: place.consumers,
      expected,
      name: place.name,
      value,
    }).pipe(Effect.mapError((e) => failed(operation, e.message)));
    return swapped;
  });

/** Sessions in Connect's secrets; a visitor's in web-sessions' own. */
export const connectSessions: Layer.Layer<Sessions, never, IIIWorker> =
  Layer.effect(
    Sessions,
    Effect.gen(function* connect() {
      const engine = yield* Effect.context<IIIWorker>();
      const own = yield* Effect.provide(
        Effect.gen(function* ownStore() {
          return yield* Sessions;
        }),
        engineSessions
      );
      const provide = Effect.provideContext(engine);
      // A session saved before Connect kept them, in web-sessions' own secret: deleted when its
      // account signs in again or is forgotten, so none is left behind for an account Connect has.
      const leftover = (site: string, account: string) =>
        own
          .remove(site, account)
          .pipe(
            Effect.catchTag("StoreFailed", ({ reason }) =>
              Effect.logWarning(`left a session from before Connect: ${reason}`)
            )
          );
      return Sessions.of({
        claim: (site, account, opening) =>
          call(
            webClaim,
            opening === undefined
              ? { site, account }
              : { site, account, opening_id: opening }
          ).pipe(
            Effect.asVoid,
            Effect.mapError(({ _tag }) =>
              failed(
                "start sign-in",
                REASONS.get(_tag) ?? "Connect could not reserve the account"
              )
            ),
            provide
          ),
        read: (site, account) =>
          account === GUEST
            ? own.read(site, account)
            : Effect.gen(function* read() {
                const raw = yield* rawAt(
                  connectName(site, account),
                  "read a session"
                );
                if (Option.isNone(raw) || raw.value === EMPTY) {
                  return Option.none<Saved>();
                }
                // A value that no longer decodes is as good as none: sign in again.
                return yield* Schema.decodeEffect(SavedJson)(raw.value).pipe(
                  Effect.map(Option.some),
                  Effect.orElseSucceed(() => Option.none<Saved>())
                );
              }).pipe(provide),
        remove: (site, account) =>
          account === GUEST
            ? own.remove(site, account)
            : Effect.gen(function* forget() {
                yield* leftover(site, account);
                // Connect removes the secret before it calls forget: nothing is brought back.
                const raw = yield* rawAt(
                  connectName(site, account),
                  "forget a session"
                );
                if (Option.isNone(raw) || raw.value === EMPTY) {
                  return false;
                }
                return yield* swap(
                  site,
                  account,
                  raw.value,
                  EMPTY,
                  "forget a session"
                );
              }).pipe(provide),
        write: (site, account, saved, options) =>
          account === GUEST
            ? own.write(site, account, saved)
            : Effect.gen(function* write() {
                const operation = "save a session";
                // Only a sign-in's first save may bring the account's place into being.
                const place =
                  options?.fresh === true
                    ? yield* placeOf(site, account, operation)
                    : undefined;
                if (place !== undefined) {
                  yield* leftover(site, account);
                }
                const raw = yield* rawAt(connectName(site, account), operation);
                if (Option.isNone(raw)) {
                  return yield* failed(
                    operation,
                    "the account was removed in Connect; nothing was saved"
                  );
                }
                const value = yield* Schema.encodeEffect(SavedJson)(saved).pipe(
                  Effect.orDie
                );
                const swapped = yield* swap(
                  site,
                  account,
                  raw.value,
                  value,
                  operation,
                  place
                );
                return yield* swapped
                  ? Effect.void
                  : failed(
                      operation,
                      "the session changed or was removed meanwhile; nothing was saved"
                    );
              }).pipe(provide),
      });
    })
  );
