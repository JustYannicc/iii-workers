// auth::get_token: the slot iii's own workers ask for a sign-in (email, the tailscale admin API, the
// model providers), which nothing serves on a stock engine. Connect answers it only for an account
// a person allowed that very worker on the Accounts page (a delivery, deliver.ts), by the engine's
// word on the caller (calling-worker.ts), exactly; everyone else, an agent's session included, gets null, as if no
// account were there. A service used only through a reviewed copy refuses every caller.
// The token goes in the answer and nowhere else: not on the wide event, not in
// a failure, and the engine keeps no payload of connect's (iii-effect/private).
//
// Where a stock worker takes its credential by reference in its settings (secret://NAME), the
// delivery itself is the route: connect keeps that secret current and the worker never asks.
import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { chosenDefault, services, storedAccount, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { CallingWorker } from "./calling-worker.ts";
import { authGetToken } from "./contracts.ts";
import type { IssuedCredential, Service } from "./contracts.ts";
import { copyOnlyRefusal, usedOnlyThroughCopy } from "./copy-only.ts";
import { deliveryStates, ownToken } from "./deliver.ts";
import { deliveries } from "./delivery-records.ts";
import type { AllowedDelivery } from "./delivery-records.ts";
import { unavailable } from "./failures.ts";
import { ownerAnswered, ownerRead } from "./owner-read.ts";
import { say } from "./said.ts";

type Issued = typeof IssuedCredential.Type;

/**
 * The delivery a provider names among those allowed to the caller: `<what for>::<account>` names
 * the account. The part before it may be the asking worker's own word (email), but one connect
 * knows as a suite or a service means that one alone, and it has to name one when two match;
 * otherwise the provider is a suite or service, and its default account when several are allowed.
 * None when it names nothing allowed, or when it could mean more than one: nothing is guessed.
 */
const chosen = Effect.fnUntraced(function* chosen(
  allowed: readonly AllowedDelivery[],
  provider: string,
  known: readonly Service[]
) {
  const split = provider.lastIndexOf("::");
  if (split !== -1) {
    const scope = provider.slice(0, split);
    const account = provider.slice(split + 2);
    const named = allowed.filter((each) => each.account === account);
    const scoped = named.filter(
      (each) => each.suite === scope || each.service === scope
    );
    const isKnown =
      scoped.length > 0 ||
      known.some((each) => each.id === scope || suiteOf(each) === scope);
    const [only, ...more] = isKnown ? scoped : named;
    return more.length === 0 && only !== undefined
      ? Option.some(only)
      : Option.none<AllowedDelivery>();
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
    const calling = yield* CallingWorker.use((worker) => worker.now);
    const caller = calling._tag === "worker" ? calling.name : undefined;
    log.set({ connect: { auth: { caller: caller ?? "unnamed", provider } } });
    const split = provider.lastIndexOf("::");
    const id = split === -1 ? provider : provider.slice(0, split);
    const known = yield* services.list;
    const named = known.find((each) => each.id === id || suiteOf(each) === id);
    if (named !== undefined && (yield* usedOnlyThroughCopy(named))) {
      return yield* copyOnlyRefusal(named);
    }
    // "Nothing is there" would be wrong of an account the caller may have: it asks again.
    // The part before the account may be any word (email::work), so it is no matter whether it
    // names a service.
    if (calling._tag === "unknown") {
      return yield* unavailable(
        named?.id ?? "connect",
        say("owner-only.caller-unknown")
      );
    }
    if (caller === undefined) {
      return null;
    }
    // A key or a client's token only its own worker reads, for that worker alone (owner-read.ts).
    const owned = yield* ownerRead(caller, provider, known);
    if (Option.isSome(owned)) {
      log.set({
        connect: { auth: { answered: ownerAnswered(owned.value) } },
      });
      return owned.value;
    }
    // Not behind what is being written (listDeliveries): a secret store that hangs would keep every
    // worker waiting. What is picked is looked at again below, and so is the account.
    const allowed = (yield* deliveries.list).filter(
      (each) => each.worker === caller
    );
    const pick = yield* chosen(allowed, provider, known);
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
    // Used only through the copy the person allows: handed out to no caller.
    if (yield* usedOnlyThroughCopy(service.value)) {
      return yield* copyOnlyRefusal(service.value);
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
    // The name and the end are the account's the token is of, as it stood when it was read.
    const own = yield* ownToken(service.value, record.value).pipe(
      Effect.catchTag("SignInRequired", () =>
        Effect.succeed(
          Option.none<{ record: AccountRecord; token: Redacted.Redacted }>()
        )
      )
    );
    if (Option.isNone(own)) {
      log.set({ connect: { auth: { account, answered: "needs a sign-in" } } });
      return null;
    }
    log.set({ connect: { auth: { account, answered: "token" } } });
    return issued(
      service.value,
      own.value.token,
      own.value.record.identity.name,
      own.value.record.expires_at
    );
  })
);
