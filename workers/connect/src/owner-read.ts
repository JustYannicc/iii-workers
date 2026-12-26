// The answer auth::get_token gives a service's own worker for a service only it reads
// (auth.read_by: owner): the key itself, as kept, for a key service; for a client of its own
// (client_credentials), an access token connect mints from the client and when it ends, never the
// client's id or secret. Only for a service whoever runs the engine listed in CONNECT_OWNER_READS,
// and only to its owner by the engine's exact name (keyOwnerOf, the owner every other door asks
// for); every other caller is answered as if nothing were there.
import { Effect, Option, Redacted } from "effect";

import type { AccountRecord } from "./accounts.ts";
import {
  followedAccount,
  modifyAccount,
  namedAccount,
  originOf,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import { readByOwner } from "./contracts.ts";
import type { IssuedCredential, Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { freshToken } from "./deliver.ts";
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

/**
 * The services whose credential the caller reads itself: those declaring auth.read_by owner (a key,
 * or a client whose minted tokens it gets), that whoever runs the engine listed in
 * CONNECT_OWNER_READS, and whose owner is the caller (keyOwnerOf, the same owner every other door
 * asks for).
 */
const ownedReads = Effect.fnUntraced(function* ownedReads(
  caller: string,
  known: readonly Service[]
) {
  const { ownerReads } = yield* Operator;
  const mine: Service[] = [];
  for (const service of known) {
    const reads = readByOwner(service) && ownerReads.includes(service.id);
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
 * A token of a client's own (client_credentials), for its service's own worker: the access token
 * and when it ends, and nothing else of the client or of the token endpoint's answer. Renewed as
 * any use of it is (freshToken); null when the account waits for a person, the client refused
 * among them, which marks it so.
 */
const mintedFor = Effect.fnUntraced(function* mintedFor(
  service: Service,
  record: AccountRecord
) {
  const credentials = yield* Credentials;
  const asked = freshToken(service, record).pipe(
    Effect.flatMap((token) =>
      credentials
        .machineHeld(record, token)
        .pipe(Effect.map((held) => ({ held, token })))
    ),
    Effect.map(Option.some),
    Effect.catchTag("SignInRequired", () =>
      Effect.succeed(
        Option.none<{
          held: Option.Option<{ readonly ends?: number }>;
          token: Redacted.Redacted;
        }>()
      )
    )
  );
  // A token connect no longer holds (another call replaced it meanwhile) answers nothing, as an
  // account waiting for a person does: the owner asks again. Its end is given only when the
  // service gave one, never connect's own guess.
  const minted = yield* asked;
  if (Option.isNone(minted) || Option.isNone(minted.value.held)) {
    return null;
  }
  const { ends } = minted.value.held.value;
  const answer: Mutable<Issued> = {
    access_token: Redacted.value(minted.value.token),
    type: "oauth",
  };
  if (ends !== undefined) {
    answer.expires_at = Math.floor(ends / 1000);
  }
  return answer;
});

/**
 * A key, or a client's minted token, for its service's own worker: the provider names the service
 * (its default account) or <service>::<account>. None when the caller owns no such service, or the
 * provider names none.
 */
export const ownerRead = Effect.fnUntraced(function* ownerRead(
  caller: string,
  provider: string,
  known: readonly Service[]
) {
  const split = provider.lastIndexOf("::");
  const id = split === -1 ? provider : provider.slice(0, split);
  const service = (yield* ownedReads(caller, known)).find(
    (each) => each.id === id
  );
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
      ? Option.some(yield* followedAccount(suite, undefined))
      : (yield* namedAccount(suite, provider.slice(split + 2))).pipe(
          Option.map((named) => named.account)
        );
  // A client's own token, minted here: the client's id and secret stay in connect.
  if (service.auth.type === "client_credentials") {
    const found = Option.isSome(account)
      ? yield* storedAccount({ account: account.value, service: suite })
      : Option.none();
    return Option.some(
      Option.isSome(found) ? yield* mintedFor(service, found.value) : null
    );
  }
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

/** What the wide event says the owner was given: never the token or key itself. */
export const ownerAnswered = (answer: Issued | null) => {
  if (answer === null) {
    return "nothing";
  }
  return answer.type === "oauth"
    ? "minted token, to its owner"
    : "key, to its owner";
};
