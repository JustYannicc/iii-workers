// The client secrets connect keeps itself, pasted on the Connections page
// (connect::clients::keep-secret): each under a name of its own, `<SUITE>_CLIENT_SECRET_<32 HEX>`.
// Connect never deletes one: a secret a new app displaced, one a save lost, and one a failed save
// half made stay in the secret store as unreferenced items, until they are removed there.
import { randomBytes } from "node:crypto";

import { Effect, Option, Predicate, Redacted } from "effect";

import { clientSecretName, keepClientSecret } from "./client-secrets.ts";
import { serviceRejected } from "./failures.ts";
import { bindClientSecret } from "./key-bindings-store.ts";
import { heldBesides } from "./oauth-clients.ts";
import type { Clients, Held } from "./oauth-clients.ts";
import { say, suiteNameOf } from "./said.ts";
import { keyName, TokenStore } from "./token-store.ts";

const RANDOM_BYTES = 16;

/** A fresh name for a suite's client secret pasted on the page: 128 random bits, as hex. */
export const keptName = (suite: string) =>
  `${clientSecretName(suite)}_${randomBytes(RANDOM_BYTES).toString("hex").toUpperCase()}`;

/** The one refusal a save gives for anything that went wrong while keeping the secret. */
export const notKept = () => serviceRejected(say("services.not-kept"));

/** How many fresh names a save tries before it gives up: a taken name is never reused. */
const NAME_TRIES = 3;

/**
 * Reserves a fresh name by binding it to the suite and where its client signs in, then stores the
 * pasted secret under it: the name, or none when every try found its name bound or held in the
 * store, or the store refused. The value is only ever written under a name this call has just
 * bound, and nothing that was there is touched; a binding left without a value is inert, since
 * nothing reads through a binding no client names.
 */
const storeFresh = Effect.fnUntraced(function* storeFresh(
  suite: string,
  at: string,
  secret: string
) {
  const store = yield* TokenStore;
  for (let attempt = 0; attempt < NAME_TRIES; attempt += 1) {
    const name = keptName(suite);
    // Bound create-only: a name already bound is somebody else's.
    const bound = yield* bindClientSecret(name, suite, at);
    // Written only where nothing is stored: an item already under the name is left as it is.
    const written =
      bound &&
      (yield* store
        .write(name, Redacted.make(secret), Option.none())
        .pipe(Effect.orElseSucceed(() => false)));
    if (written) {
      return Option.some(name);
    }
  }
  return Option.none<string>();
});

/** A client's secret as given: a reference, or the value pasted on connect's page. */
export type GivenSecret = string | { readonly pasted: string };

/** Whether another client of the suite than `except`, one for agents included, names this secret. */
export const secretShared = (
  view: Clients,
  reference: string,
  except?: Pick<Held, "agents" | "client_ref">
) =>
  heldBesides(view, except).some(
    ({ client_secret: secret }) => secret === reference
  );

/**
 * The reference a client's secret is kept under, from what was given: a reference checked and
 * bound to the suite and where the client signs in, or a pasted value kept under a fresh name.
 * Refused for a sign-in, a key, a secret kept for anything else, and another client's secret. The
 * value is never said, nor its name.
 */
export const secretFor = Effect.fnUntraced(function* secretFor(
  given: GivenSecret,
  place: {
    readonly suite: string;
    readonly at: string;
    readonly sited: boolean;
  },
  view: Clients,
  before: Held | undefined
) {
  if (!Predicate.isString(given)) {
    // A state call that fails is a defect in connect's records: said as the same fixed refusal.
    const name = yield* storeFresh(place.suite, place.at, given.pasted).pipe(
      Effect.catchDefect(() => Effect.succeed(Option.none<string>()))
    );
    return Option.isSome(name) ? `secret://${name.value}` : yield* notKept();
  }
  const name = keyName(given);
  if (name === undefined) {
    return yield* serviceRejected(say("services.client-secret-is-sign-in"));
  }
  if (secretShared(view, given, before)) {
    if (
      heldBesides(view).some(
        (held) => held.client_secret === given && held.signs_in_at !== place.at
      )
    ) {
      return yield* serviceRejected(say("client-secrets.kept-for-else"));
    }
    return yield* serviceRejected(
      say("oauth-clients.secret-shared", {
        suite: suiteNameOf({ id: place.suite }),
      })
    );
  }
  const why = yield* keepClientSecret(
    name,
    { signsInAt: place.at, sited: place.sited, suite: place.suite },
    before
  );
  if (why !== undefined) {
    return yield* serviceRejected(why);
  }
  return given;
});
