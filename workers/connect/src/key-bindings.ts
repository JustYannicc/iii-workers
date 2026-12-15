// Which service, and which site, each key connect may send was kept for. A key goes only where it
// was kept for: a reference never reaches a service it was not given for, and a host a caller names
// never receives a key kept for another host.
import { Effect, Option, Schema } from "effect";

import { accountsOf, onOf, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { SignInFailed } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { collection } from "./records.ts";
import { ownerOf } from "./service-owners.ts";

const KeyBindingRecord = Schema.Struct({
  service: Schema.String,
  site: Schema.optionalKey(Schema.String),
});

/** The service a key was kept for, and the site, for a service whose address a person gives. */
export type KeyBinding = typeof KeyBindingRecord.Type;

const bindings = collection("connect.key-bindings", KeyBindingRecord);

const bindingFor = (service: string, site: string | undefined): KeyBinding =>
  site === undefined ? { service } : { service, site };

/** Records the service and site a key in the secret store is for: from now on it goes nowhere else. */
export const bindKey = (
  name: string,
  service: string,
  site: string | undefined
) => bindings.set(name, bindingFor(service, site));

/** Forgets what a key was for, once the key itself is gone. */
export const unbindKey = (name: string) => bindings.remove(name);

/**
 * The name the page saved a service's key under, before connect kept keys itself: one name per
 * service id, since a service id holds only letters, digits and dashes and each dash becomes one
 * underscore.
 */
export const savedKeyName = (service: string) =>
  `${service.toUpperCase().replaceAll("-", "_")}_MAIN_KEY`;

/** The name the page used to save under, when a run of dashes became a single underscore. */
const formerSavedKeyName = (service: string) =>
  `${service.toUpperCase().replaceAll(/[^A-Z0-9]+/gu, "_")}_MAIN_KEY`;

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
 * way, and neither at an address a person gives.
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

const nowhere = (secret: string) =>
  new SignInFailed({
    kind: "key",
    reason: `connect keeps no record that ${secret} was given for this service at this address, so it sends it nowhere. Give the key again on the Connections page.`,
  });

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

/**
 * Refuses, before anything is read or sent, a key reference that was not kept for this service
 * at this site: one bound to another service or another address, and one connect has no record
 * of at all, unless it is the key the page saved for exactly this service before connect kept
 * keys, at an address of the service's own. A key an account already holds for this service and
 * site goes on as it did.
 */
export const keyMayGo = Effect.fnUntraced(function* keyMayGo(
  kept: string,
  secret: string,
  given: Service,
  site: string | undefined,
  known: readonly Service[]
) {
  const bound = yield* bindings.get(kept);
  if (Option.isSome(bound)) {
    const service = known.find((one) => one.id === bound.value.service);
    const same =
      service !== undefined &&
      bound.value.site === site &&
      (yield* takenTogether(service, given));
    return same ? undefined : yield* nowhere(secret);
  }
  const holder = (yield* accountsOf()).find(
    (record) => record.secret === secret
  );
  if (holder !== undefined) {
    return (yield* heldHere(holder, given, site, known))
      ? undefined
      : yield* nowhere(secret);
  }
  return kept === savedKeyName(given.id) && savedKeyUsable(given, known)
    ? undefined
    : yield* nowhere(secret);
});
