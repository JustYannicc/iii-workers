// A key the person already keeps in their password vault, found by its name and connected without
// anyone seeing it: an agent gets names, and says which one to connect to which service. Connect
// reads the value itself, only for a service the item names (vault-key-match.ts), and from there
// keeps, checks and binds it as one pasted on the Connections page. The wide event gets counts, the
// service and codes, never a name or a value.
import { Effect, Option, Redacted } from "effect";
import { call, EvlogLogger, implement, saidOnce } from "iii-effect";
import { listKeys, releaseKey } from "onepassword/contracts";

import {
  accountsOf,
  boundOf,
  membersOf,
  onOf,
  services,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityBound } from "./api.ts";
import { functionsList } from "./callees.ts";
import { canConnect } from "./connection-status.ts";
import {
  COPIED_FOR,
  copyVaultKeyFor,
  findVaultKeys,
  MOST_KEY_LENGTH,
  useVaultKey,
  VaultKeysAlike,
  vaultSettingsChanged,
} from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { closedSuite } from "./declared-gate.ts";
import { deliverAll } from "./deliver.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { endOf, pasteNew } from "./keys.ts";
import { mayUseKeyOf } from "./owner-only.ts";
import { ownPlace } from "./place.ts";
import { nameOf, say } from "./said.ts";
import { ownerOf } from "./service-owners.ts";
import { atSite, siteOf } from "./sites.ts";
import { findForStart } from "./start-service.ts";
import { keyName, secretRef, TokenStore } from "./token-store.ts";
import {
  copyNameOf,
  DELETING_COPIES,
  makeCopy,
  NOT_OFFERED,
  plainTitle,
  sweepVaultCopies,
} from "./vault-copies.ts";
import { answersTo, connectsByKey, isFor } from "./vault-key-match.ts";
import { changingLinks } from "./web-links.ts";

/** The most names one search answers. */
export const MOST_FOUND = 20;

/** How long the vault may take to answer. */
const ASK_WITHIN = "10 seconds";

const unreachable = () => signInFailed("store", say("vault-keys.unreachable"));

/** What passes by itself. Any other refusal of the vault's worker waits for the person. */
const PASSING: ReadonlySet<string> = new Set([
  "CALLER_LOOKUP_FAILED",
  "ONEPASSWORD_UNAVAILABLE",
  "RATE_LIMITED",
]);

/** What a key of the vault is asked for: to connect a service, or to be copied for another worker. */
type Purpose = "connect" | "copy";

const notOn = (purpose: Purpose) =>
  signInFailed(
    "not_set_up",
    say(purpose === "copy" ? "vault-keys.copies-off" : "vault-keys.off")
  );

const notFound = (purpose: Purpose) =>
  signInFailed(
    "key",
    say(
      purpose === "copy" ? "vault-keys.copy-not-found" : "vault-keys.not-found"
    )
  );

/** A refusal the vault's worker answered: only its code goes on the wide event. */
const refusedWith = (code: string, purpose: Purpose) =>
  Effect.gen(function* vaultRefused() {
    const log = yield* EvlogLogger;
    log.set({ connect: { vault_refused: code } });
    if (NOT_OFFERED.has(code)) {
      return yield* notOn(purpose);
    }
    if (code === "KEY_NOT_FOUND") {
      return yield* notFound(purpose);
    }
    if (code === "VALUE_MISSING") {
      return yield* signInFailed("key", say("vault-keys.empty"));
    }
    if (code === "KEYS_FORBIDDEN") {
      return yield* signInFailed("store", say("vault-keys.not-known"));
    }
    return yield* PASSING.has(code)
      ? unreachable()
      : signInFailed("store", say("vault-keys.needs-setup"));
  });

/** What the vault's worker lists: the keys, and whether the person lets them be copied. */
const listedFor = (purpose: Purpose, asked: typeof listKeys.input.Type = {}) =>
  call(listKeys, asked, { timeout: ASK_WITHIN }).pipe(
    Effect.mapError(unreachable),
    Effect.flatMap((answer) =>
      "error" in answer
        ? refusedWith(answer.error.code, purpose)
        : Effect.succeed(answer)
    )
  );
const keysInVault = Effect.map(listedFor("connect"), ({ keys }) => keys);

/** An item with its key, read now. */
const opened = (id: string, purpose: Purpose = "connect") =>
  call(releaseKey, purpose === "copy" ? { for: purpose, id } : { id }, {
    timeout: ASK_WITHIN,
  }).pipe(
    Effect.mapError(unreachable),
    Effect.flatMap((answer) =>
      "error" in answer
        ? refusedWith(answer.error.code, purpose)
        : Effect.succeed(answer)
    )
  );

const sameOwner = (one: Option.Option<string>, other: Option.Option<string>) =>
  Option.isSome(one) && Option.contains(other, one.value);

/** Why a key of the vault may not connect a service, or none when it may. */
const whyNotTaken = Effect.fnUntraced(function* whyNotTaken(service: Service) {
  const suite = suiteOf(service);
  const takesKey = canConnect(service) && connectsByKey(service);
  // A key only its own worker reads is given by the person alone (auth.read_by: owner).
  const members = yield* membersOf(suite);
  if (!takesKey || !(yield* mayUseKeyOf(members))) {
    return "vault-keys.takes-no-key" as const;
  }
  // Any worker may put a service into a suite, and take its name with it: which of them gets a key
  // is what the person sees on the page.
  const owner = yield* ownerOf(service.id);
  for (const member of members) {
    if (!sameOwner(owner, yield* ownerOf(member.id))) {
      return "vault-keys.shared-suite" as const;
    }
  }
  // A declared suite's keys begin on connect's page alone, whichever of its services is named.
  return (yield* closedSuite(suite)) === undefined
    ? undefined
    : ("vault-keys.on-the-page" as const);
});

export const findVaultKeysLive = implement(findVaultKeys, ({ query }) =>
  Effect.gen(function* find() {
    const listed = yield* keysInVault;
    const found = listed.filter((key) => answersTo(key, query));
    const known = yield* services.list;
    const log = yield* EvlogLogger;
    log.set({ connect: { vault_keys_found: found.length } });
    const keys = yield* Effect.forEach(found.slice(0, MOST_FOUND), (key) =>
      Effect.filter(
        known.filter(
          (service) => service.site === undefined && isFor(key, service, known)
        ),
        (service) =>
          Effect.map(whyNotTaken(service), (why) => why === undefined)
      ).pipe(
        Effect.map((taken) => ({
          name: key.title,
          services: taken.map(({ id }) => id),
        }))
      )
    );
    return { keys, more: found.length > MOST_FOUND };
  })
);

/**
 * Whether an account has the user and fields this call would give it: with others it is another
 * account. A user the service does not take says nothing, as when a key is linked.
 */
const saysTheSame = (
  { auth }: Service,
  record: AccountRecord,
  { fields = {}, user }: typeof useVaultKey.input.Type
) => {
  const takesUser =
    auth.type === "client_credentials" ||
    (auth.type === "api_key" && auth.in === "basic");
  const asked = auth.type === "api_key" ? (auth.fields ?? []) : [];
  return (
    (!takesUser || user === undefined || record.user === user) &&
    Object.keys(fields).every((name) =>
      asked.some((field) => field.name === name)
    ) &&
    asked.every(
      (field) =>
        record.fields?.[field.name] ===
        (fields[field.name] ?? field.default ?? "").trim()
    )
  );
};

/** Whether calls of the service work with the account as it is: signed in, where it is asked now. */
const worksFor = (service: Service, record: AccountRecord) =>
  record.status === "connected" &&
  onOf(record)[service.id] === boundOf(service) &&
  identityBound(service, record);

/**
 * Who already holds this very key: an account that works with it, so asking again (a lost answer,
 * another chat) uses that one, or only ones that do not work now, which the person looks at rather
 * than getting a second beside them. A key that cannot be read is no match.
 */
const holderOf = Effect.fnUntraced(function* holderOf(
  service: Service,
  site: string | undefined,
  key: Redacted.Redacted,
  input: typeof useVaultKey.input.Type
) {
  const store = yield* TokenStore;
  const holders: AccountRecord[] = [];
  for (const record of yield* accountsOf(suiteOf(service))) {
    const name =
      record.secret === undefined ? undefined : keyName(record.secret);
    if (
      name !== undefined &&
      record.site === site &&
      saysTheSame(service, record, input)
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
        holders.push(record);
      }
    }
  }
  const working = holders.find((record) =>
    worksFor(atSite(service, site), record)
  );
  return { held: holders.length > 0, working: working?.account };
});

const notFor = (service: Service) =>
  signInFailed(
    "key",
    say(
      service.site === undefined
        ? "vault-keys.not-for-service"
        : "vault-keys.not-for-site",
      { service: nameOf(service) }
    )
  );

const anotherKey = (service: Service) =>
  signInFailed(
    "already_connected",
    say("vault-keys.another-key", { service: nameOf(service) })
  );

/**
 * Whether an account of a service that cannot say whose a key is waits for a new one, or was linked
 * at an address the service has left. This key may be meant for it, which only the person can tell:
 * a second account would leave it the default.
 */
const waitsForKey = (service: Service, site: string | undefined) =>
  service.identity === undefined
    ? Effect.map(accountsOf(suiteOf(service)), (records) =>
        records.some((record) => {
          const bound = onOf(record)[service.id];
          return (
            bound !== undefined &&
            record.site === site &&
            (record.status !== "connected" ||
              bound !== boundOf(atSite(service, site)))
          );
        })
      )
    : Effect.succeed(false);

/** The key as it can be sent, without the space around it a copy leaves; none when it cannot be. */
const sendable = (value: string) => {
  const key = value.trim();
  return key.length > MOST_KEY_LENGTH || /\p{Cc}/u.test(key) ? undefined : key;
};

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
    const refused = yield* whyNotTaken(service);
    if (refused !== undefined) {
      return yield* signInFailed(
        "not_set_up",
        say(refused, { service: nameOf(service) })
      );
    }
    // Judged before the vault is asked; none for a service with one address for everybody.
    const site = yield* siteOf(
      service,
      "",
      undefined,
      input.site,
      yield* ownPlace
    );
    const known = yield* services.list;
    const wanted = input.name.trim();
    const named = (yield* keysInVault).filter(
      ({ title }) => title.trim() === wanted
    );
    const [only] = named;
    if (only === undefined) {
      return yield* signInFailed("key", say("vault-keys.not-found"));
    }
    if (named.length > 1) {
      return yield* signInFailed("key", say("vault-keys.ambiguous"));
    }
    const released = yield* opened(only.id);
    // Judged on the item as it was when its key was read, not as it was listed.
    if (
      released.title.trim() !== wanted ||
      !isFor(released, service, known, site)
    ) {
      return yield* notFor(service);
    }
    const key = sendable(released.value);
    if (key === undefined) {
      return yield* signInFailed("key", say("vault-keys.not-a-key"));
    }
    const connected = yield* changingLinks(
      Effect.gen(function* connectOnce() {
        const { held, working } = yield* holderOf(
          service,
          site,
          Redacted.make(key),
          input
        );
        if (working !== undefined) {
          log.set({ connect: { vault_key_again: true } });
          return working;
        }
        if (held || (yield* waitsForKey(service, site))) {
          return yield* anotherKey(service);
        }
        const { account } = yield* pasteNew(
          service,
          givenWith(input, key, site),
          {
            fromVault: wanted,
            allowed: (now) =>
              Effect.flatMap(whyNotTaken(now), (why) =>
                why === undefined && isFor(released, now, known, site)
                  ? Effect.void
                  : Effect.fail(notFor(now))
              ),
          }
        ).pipe(
          // Said of a key the page was given: here it is the person who is connected already.
          Effect.mapError((failure) =>
            failure._tag === "SignInFailed" &&
            failure.kind === "already_connected"
              ? anotherKey(service)
              : failure
          )
        );
        return account;
      }),
      service
    );
    yield* endOf(service.id, connected);
    return { account: connected, service: service.id };
  }).pipe(Effect.tap(() => deliverAll().pipe(Effect.ignore)))
);

/** The most a copy holds. */
const MOST_COPY_BYTES = 48 * 1024;

/** The host of a website as an item holds it: an address, or a bare host. */
const hostOf = (website: string) => {
  const address = website.includes("://") ? website : `https://${website}`;
  return URL.canParse(address) ? new URL(address).host : "";
};

/** A person takes "NPM Publish" and "npm-publish" for one, and is shown only the copy's name. */
const foldedTitle = (title: string) => plainTitle(title)?.toLowerCase();

/**
 * Whether the engine has the function a copy for this worker is for. It came after that worker's
 * refusal to take a copy for anything else: without it, a copy could only be misused.
 */
const canTakeCopies = (worker: keyof typeof COPIED_FOR) =>
  call(functionsList, { include_internal: true }, { timeout: ASK_WITHIN }).pipe(
    Effect.mapError(() =>
      signInFailed("store", say("vault-keys.copy-engine-silent"))
    ),
    Effect.map(({ functions }) =>
      functions.some(({ function_id: id }) => id === COPIED_FOR[worker])
    )
  );

/**
 * What the vault's worker lists for a copy, refused unless the person lets keys be copied. One from
 * before that setting does not say, and would release the key all the same.
 */
const listedForCopy = (asked?: typeof listKeys.input.Type) =>
  listedFor("copy", asked).pipe(
    Effect.filterOrFail(
      ({ copies }) => copies === true,
      () => notOn("copy")
    )
  );

/** The key of an item for a copy: whole, with its line breaks. A key file is no key without its last one. */
const keyForCopy = (id: string, wanted: string) =>
  Effect.gen(function* readWhole() {
    const released = yield* opened(id, "copy");
    if (released.title.trim() !== wanted) {
      return yield* notFound("copy");
    }
    if (Buffer.byteLength(released.value) > MOST_COPY_BYTES) {
      return yield* signInFailed("key", say("vault-keys.copy-too-big"));
    }
    return Redacted.make(released.value);
  });

export const copyVaultKeyForLive = implement(
  copyVaultKeyFor,
  ({ name, worker }) =>
    Effect.gen(function* copyFor() {
      // Before anything else: while copying is off, the vault is not read, not even for names.
      yield* listedForCopy({ without_keys: true });
      const wanted = name.trim();
      const secret = yield* copyNameOf(worker, wanted);
      if (!(yield* canTakeCopies(worker))) {
        return yield* signInFailed("not_set_up", say("vault-keys.copy-no-use"));
      }
      const { keys: listed } = yield* listedForCopy();
      const only = listed.find(({ title }) => title.trim() === wanted);
      if (only === undefined) {
        return yield* notFound("copy");
      }
      const alike = listed.filter(
        ({ title }) => foldedTitle(title) === foldedTitle(wanted)
      );
      if (alike.length > 1) {
        return yield* new VaultKeysAlike({
          items: alike.map(({ title, websites }) => ({
            name: title,
            websites: websites.map(hostOf).filter((host) => host !== ""),
          })),
        });
      }
      const until = yield* makeCopy(
        secret,
        worker,
        keyForCopy(only.id, wanted)
      ).pipe(
        Effect.catchTag("TokenStoreFailed", (failure) =>
          Effect.fail(signInFailed("store", fromSaid(failure)))
        )
      );
      const log = yield* EvlogLogger;
      log.set({ connect: { vault_key_copied_for: worker } });
      return { until, value_from: secretRef(secret) };
    })
);

export const vaultSettingsChangedLive = implement(vaultSettingsChanged, () =>
  sweepVaultCopies.pipe(saidOnce(DELETING_COPIES), Effect.as({}))
);
