// Accounts that are API keys. The person picks a key the secret store already holds; connect
// keeps only its name, reads the key at each use, and is the only one that sends it anywhere.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountFor,
  accountsOf,
  announceConnected,
  findService,
  now,
  onOf,
  originOf,
  personConflict,
  publicAccount,
  saveAccount,
  setDefault,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { identityBinding, whoIs } from "./api.ts";
import { isOAuth, linkKey, SignInFailed } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { atSite, siteOf } from "./sites.ts";
import { keyName } from "./token-store.ts";

const refused = (reason: string) => new SignInFailed({ kind: "key", reason });

/**
 * Whose a key is, tried before anything is written: a key that cannot be read, or that the
 * service refuses, links nothing. A service with nothing to ask takes the key on trust.
 */
const whoseKey = Effect.fnUntraced(function* whoseKey(
  service: Service,
  trial: AccountRecord,
  secret: string
) {
  const key = yield* (yield* Credentials).trial(service, trial).pipe(
    Effect.catchTag("SignInRequired", () =>
      Effect.fail(
        refused(
          `connect could not find ${secret} in the secret store. Check the name, and that connect may read it.`
        )
      )
    ),
    Effect.catchTag("ServiceUnavailable", ({ reason }) =>
      Effect.fail(refused(`connect could not read ${secret}: ${reason}`))
    )
  );
  const answer = yield* whoIs(service, key).pipe(
    Effect.mapError(({ message }) =>
      refused(`${service.name} could not be asked whose the key is: ${message}`)
    )
  );
  if (Option.isSome(answer) && answer.value.identity === undefined) {
    const { status } = answer.value;
    return yield* refused(
      status === 401 || status === 403
        ? `${service.name} refused the key.`
        : `${service.name} answered HTTP ${status} when asked whose the key is.`
    );
  }
  return Option.isSome(answer)
    ? (answer.value.identity ?? trial.identity)
    : trial.identity;
});

/** The user a key sent as basic auth goes with; none for other keys. */
const userOf = (
  service: Service,
  user: string | undefined
): Effect.Effect<string | undefined, SignInFailed> => {
  if (service.auth.type !== "api_key" || service.auth.in !== "basic") {
    return Effect.succeed(undefined);
  }
  if (user === undefined) {
    return Effect.fail(
      refused(
        `${service.name} takes the key with a user: say which, such as the account's email.`
      )
    );
  }
  return user.includes(":")
    ? Effect.fail(refused("A user cannot hold a colon."))
    : Effect.succeed(user);
};

/** Link the key the secret store holds under `secret` as an account of the service's suite. */
export const link = (input: typeof linkKey.input.Type) =>
  Effect.gen(function* linkKeyHandler() {
    const log = yield* EvlogLogger;
    const given = yield* findService(input.service);
    const suite = suiteOf(given);
    const name = suiteName(given);
    if (isOAuth(given)) {
      return yield* new SignInFailed({
        kind: "not_set_up",
        reason: `${given.name} is connected by signing in, not with a key. Use connect::accounts::sign-in.`,
      });
    }
    if (keyName(input.secret) === undefined) {
      return yield* refused(
        `${input.secret} is where connect keeps a sign-in, not a key.`
      );
    }
    const account = yield* accountFor(suite, input.account);
    log.set({ connect: { account, service: given.id } });
    const others = yield* accountsOf(suite);
    const existing = others.find((record) => record.account === account);
    // A key is one account's: linked again under another name or site, it could be sent where
    // its owner never meant it to go.
    const holder = (yield* accountsOf()).find(
      (record) =>
        record.secret === input.secret &&
        (record.service !== suite || record.account !== account)
    );
    if (holder !== undefined) {
      return yield* refused(
        `${input.secret} is already linked as ${holder.service} "${holder.account}". Remove that account first to use the key here.`
      );
    }
    const site = yield* siteOf(given, account, existing, input.site);
    const service = atSite(given, site);
    const user = yield* userOf(service, input.user ?? existing?.user);
    const at = yield* now;
    const trial: AccountRecord = {
      account,
      connected_at: existing?.connected_at ?? at,
      identity: existing?.identity ?? { id: input.secret, name: account },
      ...identityBinding(service),
      ...(existing?.labels === undefined ? {} : { labels: existing.labels }),
      on: {
        ...(existing === undefined ? {} : onOf(existing)),
        [service.id]: originOf(service.api.base_url),
      },
      scopes: [],
      secret: input.secret,
      service: suite,
      ...(site === undefined ? {} : { site }),
      status: "connected",
      ...(user === undefined ? {} : { user }),
    };
    const identity = yield* whoseKey(service, trial, input.secret);
    // The same rules as a sign-in: an account keeps its person, and a person has one account.
    const conflict = personConflict(others, account, identity.id, site);
    if (conflict?.kind === "wrong_person") {
      return yield* new SignInFailed({
        kind: "wrong_person",
        reason: `"${account}" is ${conflict.record.identity.name}, but this key is ${identity.name}'s.`,
      });
    }
    if (conflict?.kind === "already_connected") {
      return yield* new SignInFailed({
        kind: "already_connected",
        reason: `This key is already linked as "${conflict.record.account}".`,
      });
    }
    const record = { ...trial, checked_at: at, identity };
    yield* saveAccount(record);
    if (others.length === 0) {
      yield* setDefault(suite, account);
    }
    yield* announceConnected(name, record, at);
    return yield* publicAccount(record);
  });

export const linkKeyLive = implement(linkKey, link);
