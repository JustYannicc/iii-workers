// What a key connect may send was kept for, and the rule that it goes nowhere else: a reference
// never reaches another service or purpose, a host a caller names never receives a key kept for
// another, and a service registered again at a new address does not inherit it. The records are
// in key-bindings-store.ts; an app's client secret has its own rule, in client-secrets.ts.
import { Effect, Option } from "effect";

import { accountsOf, membersOf, onOf, originOf, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { canConnect } from "./connection-status.ts";
import type { Service } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { bindings } from "./key-bindings-store.ts";
import type { KeyBinding } from "./key-bindings-store.ts";
import { say } from "./said.ts";
import { formerSavedKeyName, savedKeyName } from "./secret-names.ts";
import { ownerOf } from "./service-owners.ts";

export { savedKeyName } from "./secret-names.ts";

/** The origins a service's key is sent to: its API's and, when it asks elsewhere, its identity's. */
export const destinationsOf = (service: Service): readonly string[] => {
  const identity =
    service.identity?.url === undefined
      ? undefined
      : new URL(service.identity.url).origin;
  const api = originOf(service.api.base_url);
  return identity === undefined || identity === api ? [api] : [api, identity];
};

/**
 * Whether a key saved on the page for a service may be connected as that service's: only for a
 * service whose address is its own (a key saved without an address was approved for none), and
 * only when no other service's key could have been saved under the same name.
 */
export const savedKeyUsable = (
  service: Pick<Service, "id" | "site">,
  known: readonly Pick<Service, "id">[]
) =>
  service.site === undefined &&
  !known.some(
    (other) =>
      other.id !== service.id &&
      formerSavedKeyName(other.id) === savedKeyName(service.id)
  );

/**
 * Whether two services take the same key as one: the same suite and worker, taking it the same
 * way, and neither at an address a person gives. Where each may send it is the binding's to say.
 */
export const takenTogether = Effect.fnUntraced(function* takenTogether(
  one: Service,
  other: Service
) {
  if (one.id === other.id) {
    return true;
  }
  if (
    suiteOf(one) !== suiteOf(other) ||
    one.site !== undefined ||
    other.site !== undefined ||
    JSON.stringify(one.auth) !== JSON.stringify(other.auth)
  ) {
    return false;
  }
  const owner = yield* ownerOf(one.id);
  return (
    Option.isSome(owner) &&
    Option.contains(yield* ownerOf(other.id), owner.value)
  );
});

/** The suite's key services one key turns on: the same worker's, taking the key the same way. */
export const turnedOnTogether = Effect.fnUntraced(function* turnedOnTogether(
  service: Service
) {
  const together: Service[] = [];
  for (const member of yield* membersOf(suiteOf(service))) {
    if (
      member.id !== service.id &&
      canConnect(member) &&
      (yield* takenTogether(member, service))
    ) {
      together.push(member);
    }
  }
  return together;
});

// The key's reference is not said: a failure names no secret's name.
const nowhere = () => signInFailed("key", say("key-bindings.nowhere"));

/** Whether an account already holds the key for this service at this site. */
const heldHere = Effect.fnUntraced(function* heldHere(
  holder: AccountRecord,
  given: Service,
  site: string | undefined,
  known: readonly Service[]
) {
  if (holder.service !== suiteOf(given) || holder.site !== site) {
    return false;
  }
  for (const id of Object.keys(onOf(holder))) {
    const on = known.find((service) => service.id === id);
    if (on !== undefined && (yield* takenTogether(on, given))) {
      return true;
    }
  }
  return false;
});

/** Where a key is to go: the service as asked for, at its site, and the services known. */
interface KeyGoing {
  readonly at: Service;
  readonly given: Service;
  readonly known: readonly Service[];
  readonly site: string | undefined;
}

/**
 * The origins a binding approves: as kept, or, for a binding from before origins were kept, those
 * the account holding the key uses now. With no account holding it, none.
 */
const approvedBy = Effect.fnUntraced(function* approvedBy(
  binding: KeyBinding,
  secret: string
) {
  if (binding.origins !== undefined) {
    return binding.origins;
  }
  const holder = (yield* accountsOf()).find(
    (record) => record.secret === secret
  );
  if (holder === undefined) {
    return [];
  }
  const origins = Object.values(onOf(holder));
  return holder.identity_origin === undefined
    ? origins
    : [...origins, holder.identity_origin];
});

/** The origins a binding lets a key go to here, or none when it may not go to this service and site. */
const boundHere = Effect.fnUntraced(function* boundHere(
  binding: KeyBinding,
  secret: string,
  { at, given, known, site }: KeyGoing
) {
  const service = known.find((one) => one.id === binding.service);
  if (
    binding.purpose !== undefined ||
    binding.pending === true ||
    service === undefined ||
    binding.site !== site ||
    !(yield* takenTogether(service, given))
  ) {
    return;
  }
  const origins = yield* approvedBy(binding, secret);
  return destinationsOf(at).every((origin) => origins.includes(origin))
    ? origins
    : undefined;
});

/**
 * Refuses, before anything is read or sent, a key reference not kept for this service at this
 * site and address: one bound to another service, purpose, site or origin, one another call has
 * reserved, and one connect has no record of at all, unless it is the key the page saved for
 * exactly this service before connect kept keys, at an address of the service's own. A key an
 * account already holds for this service and site goes on as it did. Answers the origins the key
 * was approved for, when it is bound. `at` is the service at the site, as the key would be sent.
 */
export const keyMayGo = Effect.fnUntraced(function* keyMayGo(
  kept: string,
  secret: string,
  going: KeyGoing
) {
  const { given, known, site } = going;
  const bound = yield* bindings.get(kept);
  if (Option.isSome(bound)) {
    const origins = yield* boundHere(bound.value, secret, going);
    return origins ?? (yield* nowhere());
  }
  const holder = (yield* accountsOf()).find(
    (record) => record.secret === secret
  );
  if (holder !== undefined) {
    return (yield* heldHere(holder, given, site, known))
      ? undefined
      : yield* nowhere();
  }
  return kept === savedKeyName(given.id) && savedKeyUsable(given, known)
    ? undefined
    : yield* nowhere();
});
