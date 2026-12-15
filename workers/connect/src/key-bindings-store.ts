// The records of what each secret connect may send was kept for: a key for a service (at a site,
// for a service whose address a person gives) or an OAuth app's client secret for a suite, the
// origins it was approved for, and a reservation while the call storing it runs. key-bindings.ts
// and client-secrets.ts say what each record allows.
//
// They live in connect's state scope `connect.key-bindings`. Agents are denied `state::*`; a worker
// on the engine can write any scope, as it can connect's accounts: workers on the engine are
// trusted to be who they say, and this keeps out callers, not other workers' code.
import { Effect, Option, Schema } from "effect";

import { collection } from "./records.ts";

const KeyBindingRecord = Schema.Struct({
  /** A key's service, or an app's suite. */
  service: Schema.String,
  site: Schema.optionalKey(Schema.String),
  /** What it is: absent for a key, `client` for an OAuth app's client secret. */
  purpose: Schema.optionalKey(Schema.Literal("client")),
  /** The origins it may be sent to, as approved when it was kept. */
  origins: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Reserved by the call that is storing it: used by nobody else until that call binds it. */
  pending: Schema.optionalKey(Schema.Literal(true)),
});

/** What a secret was kept for. */
export type KeyBinding = typeof KeyBindingRecord.Type;

export const bindings = collection("connect.key-bindings", KeyBindingRecord);

/**
 * Reserves a name for a secret this call is about to store, before anything is written: whether
 * it was free. Nobody else's link takes a reserved name.
 */
export const reserveKey = (name: string, service: string) =>
  bindings.create(name, { pending: true, service });

/** Whether a name is reserved by a call still storing it. */
export const isReserved = (name: string) =>
  bindings
    .get(name)
    .pipe(
      Effect.map((found) => Option.exists(found, (b) => b.pending === true))
    );

/** Releases a reservation still pending: whether it was, so whoever reserved it removes the secret. */
export const releaseKey = (name: string) =>
  bindings.takeIf(name, (binding) => binding.pending === true);

/** Binds a key to its service, site and the origins approved now: from now on it goes nowhere else. */
export const bindKey = (
  name: string,
  service: string,
  site: string | undefined,
  origins: readonly string[]
) =>
  bindings.set(
    name,
    site === undefined
      ? { origins: [...origins], service }
      : { origins: [...origins], service, site }
  );

/**
 * Binds an unbound OAuth app's client secret to its suite and exactly where the app signs in (its
 * issuer and token endpoint, with any site filled in), by compare-and-set: whether it was unbound.
 */
export const bindClientSecret = (
  name: string,
  suite: string,
  signsInAt: string
) =>
  bindings.create(name, {
    origins: [signsInAt],
    purpose: "client",
    service: suite,
  });
