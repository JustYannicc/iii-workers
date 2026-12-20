// auth::get_token: the slot iii's own workers ask for a sign-in (email, the tailscale admin API, the
// model providers), which nothing serves on a stock engine. Connect answers it only for an account
// a person allowed that very worker on the Accounts page (a delivery, deliver.ts), by the engine's
// name for the caller, exactly; everyone else, an agent's session included, gets null, as if no
// account were there. The token goes in the answer and nowhere else: not on the wide event, not in
// a failure, and the engine keeps no payload of connect's (iii-effect/private).
//
// Where a stock worker takes its credential by reference in its settings (secret://NAME), the
// delivery itself is the route: connect keeps that secret current and the worker never asks.
import { Effect, Option, Redacted } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  chosenDefault,
  modifyAccount,
  originOf,
  services,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import { authGetToken } from "./contracts.ts";
import type { IssuedCredential, Service } from "./contracts.ts";
import { deliveries, deliveryStates, freshToken } from "./deliver.ts";
import { unavailable } from "./failures.ts";
import { Operator } from "./operator.ts";
import { keyOwnerOf } from "./owner-only.ts";
import { ownPlace } from "./place.ts";
import { say } from "./said.ts";
import { atSite, isSite } from "./sites.ts";
import { keyName, TokenStore } from "./token-store.ts";

type Issued = typeof IssuedCredential.Type;
/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Allowed = Effect.Success<typeof deliveries.list>[number];

/**
 * The delivery a provider names among those allowed to the caller: `<anything>::<account>` names
 * the account (the part before it may name its suite or service, and must when two match);
 * otherwise the provider is a suite or service, and its default account when several are allowed.
 * None when it names nothing allowed, or when it could mean more than one: nothing is guessed.
 */
const chosen = Effect.fnUntraced(function* chosen(
  allowed: readonly Allowed[],
  provider: string
) {
  const split = provider.lastIndexOf("::");
  if (split !== -1) {
    const scope = provider.slice(0, split);
    const account = provider.slice(split + 2);
    const named = allowed.filter((each) => each.account === account);
    const scoped = named.filter(
      (each) => each.suite === scope || each.service === scope
    );
    const [only] = scoped.length > 0 ? scoped : named;
    const count = scoped.length > 0 ? scoped.length : named.length;
    return count === 1 && only !== undefined
      ? Option.some(only)
      : Option.none<Allowed>();
  }
  const ofSuite = allowed.filter(
    (each) => each.suite === provider || each.service === provider
  );
  const [first] = ofSuite;
  if (ofSuite.length === 1 && first !== undefined) {
    return Option.some(first);
  }
  const preferred = yield* chosenDefault(first?.suite ?? provider);
  return Option.fromNullishOr(
    ofSuite.find((each) => Option.contains(preferred, each.account))
  );
});

/**
 * The key services the caller reads itself: those declaring auth.read_by owner, that whoever runs
 * the engine listed in CONNECT_OWNER_READS, and whose key owner is the caller (keyOwnerOf, the same
 * owner every other door asks for).
 */
const ownedReads = Effect.fnUntraced(function* ownedReads(caller: string) {
  const { ownerReads } = yield* Operator;
  const mine: Service[] = [];
  for (const service of yield* services.list) {
    const reads =
      service.auth.type === "api_key" &&
      service.auth.read_by === "owner" &&
      ownerReads.includes(service.id);
    if (reads && Option.contains(yield* keyOwnerOf(service.id), caller)) {
      mine.push(service);
    }
  }
  return mine;
});

/** Give a pre-revision key an id before reading it. A concurrent link or read wins. */
const ownerRecord = Effect.fnUntraced(function* ownerRecord(
  service: string,
  account: string
) {
  const name = { service, account };
  const found = yield* storedAccount(name);
  if (Option.isNone(found) || found.value.key_revision !== undefined) {
    return found;
  }
  const key_revision = crypto.randomUUID();
  const written = yield* modifyAccount(name, (current) =>
    current.key_revision === undefined
      ? Option.some({ ...current, key_revision })
      : Option.none()
  );
  return Option.isSome(written)
    ? Option.some(written.value.after)
    : yield* storedAccount(name);
});

/**
 * A key its service's own worker reads: the provider names the service (its default account) or
 * <service>::<account>. None when the caller owns no such service, or the provider names none.
 */
const ownerRead = Effect.fnUntraced(function* ownerRead(
  caller: string,
  provider: string
) {
  const split = provider.lastIndexOf("::");
  const id = split === -1 ? provider : provider.slice(0, split);
  const service = (yield* ownedReads(caller)).find((each) => each.id === id);
  if (service === undefined) {
    return Option.none<Issued | null>();
  }
  const suite = suiteOf(service);
  // A key its own worker reads is the key of its own accounts, never a suite's it joined.
  if (suite !== service.id) {
    return Option.some(null);
  }
  const account =
    split === -1
      ? yield* accountFor(suite, undefined).pipe(Effect.option)
      : Option.some(provider.slice(split + 2));
  const record = Option.isSome(account)
    ? yield* ownerRecord(suite, account.value)
    : Option.none();
  if (Option.isNone(record)) {
    return Option.some(null);
  }
  // The account's address is judged again, as at every use of a credential: one that no longer
  // fits connect's site rules gets nothing.
  const place = yield* ownPlace;
  const { site } = record.value;
  if (
    service.site !== undefined &&
    site !== undefined &&
    !isSite(service, site, place)
  ) {
    return Option.some(null);
  }
  // Read as it is kept, whatever the account's state: the owner's own report set that state,
  // and the owner needs the key to check it again.
  const name = keyName(record.value.secret);
  const key =
    name === undefined
      ? Option.none<Redacted.Redacted>()
      : yield* (yield* TokenStore)
          .read(name)
          .pipe(
            Effect.catchTag("TokenStoreFailed", () =>
              Effect.fail(
                unavailable(service.id, say("auth-token.store-silent"))
              )
            )
          );
  if (Option.isNone(key)) {
    return Option.some(null);
  }
  const value = Redacted.value(key.value);
  const answer: Mutable<Issued> = {
    api_key: value,
    password: value,
    type: "api_key",
    origin: originOf(atSite(service, site).api.base_url),
    username: record.value.identity.name,
  };
  if (record.value.key_revision !== undefined) {
    answer.key_revision = record.value.key_revision;
  }
  if (record.value.fields !== undefined) {
    answer.fields = record.value.fields;
  }
  return Option.some<Issued | null>(answer);
});

/** The answer for a token of this account: as an OAuth token, or as a key. */
const issued = (
  service: Service,
  token: Redacted.Redacted,
  username: string,
  expiresAt: string | undefined
): Issued | null => {
  const value = Redacted.value(token);
  if (service.auth.type === "api_key") {
    return { api_key: value, password: value, type: "api_key", username };
  }
  if (
    service.auth.type !== "oauth2" &&
    service.auth.type !== "client_credentials"
  ) {
    return null;
  }
  const ends = expiresAt === undefined ? Number.NaN : Date.parse(expiresAt);
  return Number.isNaN(ends)
    ? { access_token: value, type: "oauth", username }
    : {
        access_token: value,
        expires_at: Math.floor(ends / 1000),
        type: "oauth",
        username,
      };
};

export const authGetTokenLive = implement(authGetToken, ({ provider }) =>
  Effect.gen(function* authGetTokenHandler() {
    const log = yield* EvlogLogger;
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    log.set({ connect: { auth: { caller: caller ?? "unnamed", provider } } });
    if (caller === undefined) {
      return null;
    }
    // A key its own worker reads, for that worker alone.
    const owned = yield* ownerRead(caller, provider);
    if (Option.isSome(owned)) {
      log.set({
        connect: {
          auth: {
            answered: owned.value === null ? "nothing" : "key, to its owner",
          },
        },
      });
      return owned.value;
    }
    const allowed = (yield* deliveries.list).filter(
      (each) => each.worker === caller
    );
    const pick = yield* chosen(allowed, provider);
    if (Option.isNone(pick)) {
      log.set({ connect: { auth: { answered: "nothing allowed" } } });
      return null;
    }
    const { account, suite } = pick.value;
    const service = yield* services.get(pick.value.service);
    const record = yield* storedAccount({ account, service: suite });
    if (Option.isNone(service) || Option.isNone(record)) {
      log.set({ connect: { auth: { answered: "account gone" } } });
      return null;
    }
    // Still what the person allowed: the same check the Accounts page shows as allowed.
    const confirmed = (yield* deliveryStates(service.value)).some(
      (state) =>
        state.worker === caller && state.account === account && state.confirmed
    );
    if (!confirmed || suiteOf(service.value) !== suite) {
      log.set({ connect: { auth: { answered: "no longer allowed" } } });
      return null;
    }
    const token = yield* freshToken(service.value, record.value).pipe(
      Effect.map(Option.some),
      Effect.catchTag("SignInRequired", () =>
        Effect.succeed(Option.none<Redacted.Redacted>())
      )
    );
    if (Option.isNone(token)) {
      log.set({ connect: { auth: { account, answered: "needs a sign-in" } } });
      return null;
    }
    const now = Option.getOrElse(
      yield* storedAccount(record.value),
      () => record.value
    );
    log.set({ connect: { auth: { account, answered: "token" } } });
    return issued(
      service.value,
      token.value,
      now.identity.name,
      now.expires_at
    );
  })
);
