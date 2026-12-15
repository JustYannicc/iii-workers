// The rule for an OAuth app's client secret: it is read only once it is bound as that suite's
// client secret for exactly where the app signs in, so no key, and no secret kept for another
// address, is ever sent to a token endpoint, least of all one at an address a caller names.
import { Effect, Option } from "effect";

import { accountsOf } from "./accounts.ts";
import { bindClientSecret, bindings } from "./key-bindings-store.ts";
import type { KeyBinding } from "./key-bindings-store.ts";

/** Names connect gives keys: the page's saved key, and a key it kept from a paste. */
const KEY_NAME = /_MAIN_KEY$|_KEY_[0-9A-F]{8}$/u;

/** The name the page's client secret field keeps a suite's client secret under. */
export const clientSecretName = (suite: string) =>
  `${suite
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")}_CLIENT_SECRET`;

/** Whether an account holds a reference as its key. */
const heldAsKey = (name: string) =>
  accountsOf().pipe(
    Effect.map((records) =>
      records.some((record) => record.secret === `secret://${name}`)
    )
  );

/** Where an app signs in, as a client secret's binding is checked against it. */
interface AppPlace {
  /** Its issuer and token endpoint, with any site filled in. */
  readonly signsInAt: string;
  /** Whether that address is one a caller names (a site). */
  readonly sited: boolean;
  readonly suite: string;
}

const boundForApp = (binding: KeyBinding, { signsInAt, suite }: AppPlace) =>
  binding.purpose === "client" &&
  binding.pending !== true &&
  binding.service === suite &&
  (binding.origins ?? []).includes(signsInAt);

/** Binds an unbound secret to this app, or finds it bound meanwhile: whether it is this app's now. */
const bindForApp = Effect.fnUntraced(function* bindForApp(
  name: string,
  place: AppPlace
) {
  if (yield* bindClientSecret(name, place.suite, place.signsInAt)) {
    return true;
  }
  const bound = yield* bindings.get(name);
  return Option.isSome(bound) && boundForApp(bound.value, place);
});

/** Whether a name is a key's: one connect gives keys, or one an account holds as its key. */
const isKey = Effect.fnUntraced(function* isKey(name: string) {
  return KEY_NAME.test(name) || (yield* heldAsKey(name));
});

/**
 * Why connect::clients::set may not take a reference as an app's client secret, or nothing, binding
 * it to the app when it may. A secret bound to anything else and a key are refused, and an unbound
 * secret is taken only under the name the page's field keeps this suite's client secret, or when
 * the app set for this same place before already used it.
 */
export const keepClientSecret = Effect.fnUntraced(function* keepClientSecret(
  name: string,
  place: AppPlace,
  /** The app set for this suite before, if any. */
  before:
    | { readonly client_secret?: string; readonly signs_in_at?: string }
    | undefined
) {
  const bound = yield* bindings.get(name);
  if (Option.isSome(bound)) {
    return boundForApp(bound.value, place)
      ? undefined
      : `secret://${name} was kept for something else; give the client secret again`;
  }
  if (yield* isKey(name)) {
    return `secret://${name} is a key, not a client secret`;
  }
  // The app's own secret goes on only for the place it was set for; one with no place recorded,
  // only at an address of the service's own.
  const usedHere =
    before?.client_secret === `secret://${name}` &&
    (before.signs_in_at === place.signsInAt ||
      (before.signs_in_at === undefined && !place.sited));
  if (!usedHere && name !== clientSecretName(place.suite)) {
    return `give the client secret in its field on the Connections page, which keeps it as ${clientSecretName(place.suite)}`;
  }
  return (yield* bindForApp(name, place))
    ? undefined
    : `secret://${name} was kept for something else; give the client secret again`;
});

/**
 * Whether an app's client secret may go to where the app signs in, checked before it is read:
 * bound as this suite's client secret for exactly this place. A client secret set before connect
 * kept them (the app's own record names it, not a caller) goes on only for an app at an address of
 * the service's own, where it was set for, and when it is no key; it is bound there on that first
 * use.
 */
export const clientSecretMayGo = Effect.fnUntraced(function* clientSecretMayGo(
  name: string,
  place: AppPlace,
  setFor: string | undefined
) {
  const bound = yield* bindings.get(name);
  if (Option.isSome(bound)) {
    return boundForApp(bound.value, place);
  }
  if (place.sited || setFor !== place.signsInAt || (yield* isKey(name))) {
    return false;
  }
  return yield* bindForApp(name, place);
});
