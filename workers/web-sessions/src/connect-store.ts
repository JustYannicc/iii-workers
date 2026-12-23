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
//
// A sign-in the site's check could not confirm lives in the same secret under a key of its own,
// `unconfirmed`, beside the session's keys. A web-sessions that does not know the key reads the
// session as before, and reads no session at all where only an unconfirmed sign-in is kept.
import { webClaim } from "connect/contracts";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import { GUEST } from "./account-of.ts";
import { webSession } from "./connect-contracts.ts";
import { compareAndSet } from "./registry.ts";
import { fitted, noteSize, unpacked } from "./session-text.ts";
import type { Held } from "./session-text.ts";
import {
  engineSessions,
  Saved,
  Sessions,
  StoreFailed,
  Unconfirmed,
} from "./store.ts";

const SavedJson = Schema.fromJsonString(Saved);
const KeptJson = Schema.fromJsonString(
  Schema.Struct({ unconfirmed: Unconfirmed })
);
const BothJson = Schema.fromJsonString(
  Schema.Struct({
    ...Saved.fields,
    unconfirmed: Schema.optionalKey(Unconfirmed),
  })
);

/** Connect's empty session: the account exists, nobody signed it in yet. */
export const EMPTY = "{}";

// A value that no longer decodes is as good as none: sign in again.
const savedIn = Schema.decodeOption(SavedJson);
const sessionIn = (raw: string) => savedIn(unpacked(raw));

const unconfirmedIn = (raw: string) =>
  Schema.decodeOption(KeptJson)(unpacked(raw)).pipe(
    Option.map(({ unconfirmed }) => unconfirmed)
  );

/** The JSON of an account's session, its unconfirmed sign-in, both or neither. */
const jsonOf = ({ session, unconfirmed }: Held) => {
  if (session !== undefined) {
    return Schema.encodeSync(BothJson)(
      unconfirmed === undefined ? session : { ...session, unconfirmed }
    );
  }
  return unconfirmed === undefined
    ? EMPTY
    : Schema.encodeSync(KeptJson)({ unconfirmed });
};

const heldBy = (
  session: Option.Option<Saved>,
  unconfirmed: Option.Option<Unconfirmed>
): Held => ({
  session: Option.getOrUndefined(session),
  unconfirmed: Option.getOrUndefined(unconfirmed),
});

/**
 * `ours`, a session from before Connect kept them, put in the place Connect keeps now: none when
 * that place holds a session already. Where only one fits, it comes before a kept sign-in.
 */
export const movedInto = (theirs: string, ours: string) => {
  if (theirs === EMPTY) {
    return Option.some(ours);
  }
  const kept = unconfirmedIn(theirs);
  return Option.isSome(kept) && Option.isNone(sessionIn(theirs))
    ? Option.some(fitted(heldBy(sessionIn(ours), kept), jsonOf).text ?? ours)
    : Option.none<string>();
};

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

/** What an account's secret holds, or none when it is gone; never a visitor's. */
const rawOf = (site: string, account: string, operation: string) =>
  rawAt(connectName(site, account), operation);

/** Replaces the secret with what `next` makes of it, unless it changed meanwhile. */
const rewrite = (
  site: string,
  account: string,
  operation: string,
  {
    fresh = false,
    keeps = false,
    keys,
  }: {
    fresh?: boolean;
    /** The write is there to keep an unconfirmed sign-in: without it, it failed. */
    keeps?: boolean;
    keys?: readonly string[];
  },
  heldFrom: (raw: string) => Held
) =>
  Effect.gen(function* rewriting() {
    // Only a sign-in's first save may bring the account's place into being.
    const place = fresh ? yield* placeOf(site, account, operation) : undefined;
    const raw = yield* rawOf(site, account, operation);
    if (Option.isNone(raw)) {
      return yield* failed(
        operation,
        "the account was removed in Connect; nothing was saved"
      );
    }
    const fits = fitted(heldFrom(raw.value), jsonOf, keys);
    yield* noteSize(fits);
    if (fits.text === undefined || (keeps && fits.unconfirmedLeftOut)) {
      return yield* failed(
        operation,
        "the session is larger than a secret may be, even without what its pages keep; nothing was saved"
      );
    }
    const swapped = yield* swap(
      site,
      account,
      raw.value,
      fits.text,
      operation,
      place
    );
    return yield* swapped
      ? Effect.void
      : failed(
          operation,
          "the session changed or was removed meanwhile; nothing was saved"
        );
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
            : rawOf(site, account, "read a session").pipe(
                Effect.map(Option.flatMap(sessionIn)),
                provide
              ),
        readUnconfirmed: (site, account) =>
          account === GUEST
            ? own.readUnconfirmed(site, account)
            : rawOf(site, account, "read a kept sign-in").pipe(
                Effect.map(Option.flatMap(unconfirmedIn)),
                provide
              ),
        dropUnconfirmed: (site, account) =>
          account === GUEST
            ? own.dropUnconfirmed(site, account)
            : Effect.gen(function* drop() {
                const operation = "drop a kept sign-in";
                const raw = yield* rawOf(site, account, operation);
                if (Option.isNone(raw.pipe(Option.flatMap(unconfirmedIn)))) {
                  return false;
                }
                yield* rewrite(site, account, operation, {}, (current) =>
                  heldBy(sessionIn(current), Option.none())
                );
                return true;
              }).pipe(provide),
        writeUnconfirmed: (site, account, unconfirmed, options) =>
          account === GUEST
            ? own.writeUnconfirmed(site, account, unconfirmed)
            : rewrite(
                site,
                account,
                "keep a sign-in",
                { ...options, keeps: true },
                (current) =>
                  heldBy(sessionIn(current), Option.some(unconfirmed))
              ).pipe(provide),
        remove: (site, account) =>
          account === GUEST
            ? own.remove(site, account)
            : Effect.gen(function* forget() {
                yield* leftover(site, account);
                // Connect removes the secret before it calls forget: nothing is brought back.
                const raw = yield* rawOf(site, account, "forget a session");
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
                const fresh = options?.fresh === true;
                yield* rewrite(
                  site,
                  account,
                  "save a session",
                  options ?? {},
                  (current) =>
                    heldBy(
                      Option.some(saved),
                      options?.signedIn === true
                        ? Option.none()
                        : unconfirmedIn(current)
                    )
                );
                if (fresh) {
                  yield* leftover(site, account);
                }
              }).pipe(provide),
      });
    })
  );
