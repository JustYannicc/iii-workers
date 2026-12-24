// A key the person already keeps in their password vault, found by its name and connected without
// anyone seeing it: an agent gets names, and says which one to connect to which service. Connect
// reads the value itself, only for a service the item names (vault-key-match.ts), and from there
// keeps, checks and binds it as one pasted on the Connections page. The wide event gets counts, the
// service and codes, never a name or a value.
import { Effect, Option, Redacted } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { listKeys, releaseKey } from "onepassword/contracts";

import { accountsOf, membersOf, onOf, services, suiteOf } from "./accounts.ts";
import { canConnect } from "./connection-status.ts";
import { findVaultKeys, useVaultKey } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { acceptedFor } from "./declared-entries.ts";
import { fitsValue } from "./declared-gate.ts";
import { deliverAll } from "./deliver.ts";
import { signInFailed } from "./failures.ts";
import { endOf, pasteNew } from "./keys.ts";
import { mayUseKeyOf } from "./owner-only.ts";
import { nameOf, say } from "./said.ts";
import { findForStart } from "./start-service.ts";
import { keyName, TokenStore } from "./token-store.ts";
import { answersTo, isFor } from "./vault-key-match.ts";
import { changingLinks } from "./web-links.ts";

/** The most names one search answers. */
export const MOST_FOUND = 20;

/** How long the vault may take to answer. */
const ASK_WITHIN = "10 seconds";

const unreachable = () => signInFailed("store", say("vault-keys.unreachable"));

/** A refusal the vault's worker answered: only its code goes on the wide event. */
const refusedWith = (code: string) =>
  Effect.gen(function* vaultRefused() {
    const log = yield* EvlogLogger;
    log.set({ connect: { vault_refused: code } });
    if (code === "KEYS_NOT_OFFERED") {
      return yield* signInFailed("not_set_up", say("vault-keys.off"));
    }
    if (code === "KEY_NOT_FOUND") {
      return yield* signInFailed("key", say("vault-keys.not-found"));
    }
    return yield* code === "VALUE_MISSING"
      ? signInFailed("key", say("vault-keys.empty"))
      : unreachable();
  });

const keysInVault = call(listKeys, {}, { timeout: ASK_WITHIN }).pipe(
  Effect.mapError(unreachable),
  Effect.flatMap((answer) =>
    "error" in answer
      ? refusedWith(answer.error.code)
      : Effect.succeed(answer.keys)
  )
);

/** Whether a key can connect the service at all: a described key service that is ready for one. */
const takesKey = (service: Service) =>
  canConnect(service) &&
  (service.auth.type === "api_key" ||
    service.auth.type === "client_credentials");

export const findVaultKeysLive = implement(findVaultKeys, ({ query }) =>
  Effect.gen(function* find() {
    const listed = yield* keysInVault;
    const found = listed.filter((key) => answersTo(key, query));
    const known = yield* services.list;
    const log = yield* EvlogLogger;
    log.set({ connect: { vault_keys_found: found.length } });
    return {
      keys: found.slice(0, MOST_FOUND).map((key) => ({
        name: key.title,
        services: known
          .filter(
            (service) =>
              service.site === undefined &&
              takesKey(service) &&
              isFor(key, service, known)
          )
          .map(({ id }) => id),
      })),
      more: found.length > MOST_FOUND,
    };
  })
);

/** Refuses a service whose key is not connect's to take from the vault, before the vault is asked. */
const mayTake = Effect.fnUntraced(function* mayTake(service: Service) {
  // A key only its own worker reads is given by the person alone (auth.read_by: owner).
  if (
    !takesKey(service) ||
    !(yield* mayUseKeyOf(yield* membersOf(suiteOf(service))))
  ) {
    return yield* signInFailed(
      "not_set_up",
      say("vault-keys.takes-no-key", { service: nameOf(service) })
    );
  }
  const declared = yield* acceptedFor(service.id);
  // A copy for another worker rests on the person's own paste.
  if (declared?.handover !== undefined || declared?.entry.kind === "one_time") {
    return yield* signInFailed(
      "not_set_up",
      say("vault-keys.on-the-page", { service: nameOf(service) })
    );
  }
  return declared?.entry.value;
});

/**
 * The account that already works with this very key, so asking again (a lost answer, another chat)
 * uses it rather than making a second one. A key that cannot be read is no match.
 */
const alreadyWith = Effect.fnUntraced(function* alreadyWith(
  service: Service,
  site: string | undefined,
  key: Redacted.Redacted
) {
  const store = yield* TokenStore;
  for (const record of yield* accountsOf(suiteOf(service))) {
    const name =
      record.secret === undefined ? undefined : keyName(record.secret);
    if (
      name !== undefined &&
      record.status === "connected" &&
      record.site === site &&
      service.id in onOf(record)
    ) {
      const kept = yield* store.read(name).pipe(
        Effect.tapError(() =>
          Effect.logWarning("an account's key could not be compared")
        ),
        Effect.orElseSucceed(() => Option.none<Redacted.Redacted>())
      );
      if (
        Option.isSome(kept) &&
        Redacted.value(kept.value) === Redacted.value(key)
      ) {
        return record.account;
      }
    }
  }
});

const notFor = (service: Service) =>
  signInFailed(
    "key",
    say("vault-keys.not-for-service", { service: nameOf(service) })
  );

/** What pasteNew takes, filled one field at a time. */
interface Given {
  fields?: Readonly<Record<string, string>>;
  readonly key: string;
  readonly service: string;
  site?: string;
  user?: string;
}

/** The key as the page would give it, with what the caller said beside it. */
const givenWith = (
  input: typeof useVaultKey.input.Type,
  key: string,
  site: string | undefined
) => {
  const given: Given = { key, service: input.service };
  if (input.fields !== undefined) {
    given.fields = input.fields;
  }
  if (site !== undefined) {
    given.site = site;
  }
  if (input.user !== undefined) {
    given.user = input.user;
  }
  return given;
};

export const useVaultKeyLive = implement(useVaultKey, (input) =>
  Effect.gen(function* use() {
    const service = yield* findForStart(input.service);
    const log = yield* EvlogLogger;
    log.set({ connect: { service: service.id } });
    const declaredValue = yield* mayTake(service);
    const site = input.site?.trim().toLowerCase();
    const known = yield* services.list;
    const named = (yield* keysInVault).filter(
      ({ title }) => title === input.name
    );
    const [only] = named;
    if (only === undefined) {
      return yield* signInFailed("key", say("vault-keys.not-found"));
    }
    if (named.length > 1) {
      return yield* signInFailed("key", say("vault-keys.ambiguous"));
    }
    const released = yield* call(
      releaseKey,
      { id: only.id },
      { timeout: ASK_WITHIN }
    ).pipe(Effect.mapError(unreachable));
    if ("error" in released) {
      return yield* refusedWith(released.error.code);
    }
    // Judged on the item as it was when its key was read, not as it was listed.
    if (
      released.title !== input.name ||
      !isFor(released, service, known, site)
    ) {
      return yield* notFor(service);
    }
    if (!fitsValue(declaredValue, released.value)) {
      return yield* signInFailed(
        "key",
        say("declared.not-shaped", { service: nameOf(service) })
      );
    }
    const connected = yield* changingLinks(
      Effect.gen(function* connectOnce() {
        const same = yield* alreadyWith(
          service,
          site,
          Redacted.make(released.value)
        );
        if (same !== undefined) {
          log.set({ connect: { vault_key_again: true } });
          return same;
        }
        const { account } = yield* pasteNew(
          service,
          givenWith(input, released.value, site),
          false
        );
        return account;
      }),
      service
    );
    yield* endOf(service.id, connected);
    return { account: connected, service: service.id };
  }).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);
