// The sign-in for tools an account has, as connect::call-tool asks for it (tool-sign-in.ts): the one
// for agents that belongs to the account, found by the account's id and for what it was made for
// alone. A token leaves here only while all of that is still so after it was read, and nothing here
// ever changes the account's own sign-in.
import { Effect, Layer } from "effect";

import { membersOf, needsSignIn, publicUrl, signInUrl } from "./accounts.ts";
import type { AccountRecord, Announce } from "./accounts.ts";
import { agentsSignInOf } from "./agents-account.ts";
import type { DeviceGrants } from "./amazon-identity.ts";
import { OWN } from "./apart.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { signInRequired, unavailable } from "./failures.ts";
import { Operator } from "./operator.ts";
import { coveredServices } from "./own-services.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import type { settings } from "./settings.ts";
import type { TokenStore } from "./token-store.ts";
import { toolSignInRequired, ToolSignIns } from "./tool-sign-in.ts";
import type { ToolSignIn } from "./tool-sign-in.ts";
import { ToolWaiting } from "./tool-waiting.ts";

/** Which sign-in a record holds: another one of the same account began at another moment. */
const idOf = (agents: AccountRecord) =>
  `${agents.account_id ?? ""}:${agents.began_at ?? ""}`;

/** `SignInRequired` for the account a call was made as, with the link that makes this sign-in. */
const required = Effect.fnUntraced(function* required(
  record: AccountRecord,
  reason: Said
) {
  const own = OWN.find((each) => each.with === record.service)?.id;
  if (own === undefined) {
    return yield* toolSignInRequired(record, reason);
  }
  return signInRequired({
    account: record.account,
    reason,
    service: record.service,
    sign_in_url: signInUrl(yield* publicUrl, own, record.account),
  });
});

/** The sign-in an account has now for a service's tools where they are now, or why it has none. */
const foundFor = Effect.fnUntraced(function* foundFor(
  service: Service,
  record: AccountRecord
) {
  if (!(yield* Operator).agentSignIn) {
    return yield* yield* toolSignInRequired(record, say("tools.no-sign-in"));
  }
  const agents = yield* agentsSignInOf(record);
  const [own] = agents === undefined ? [] : yield* membersOf(agents.service);
  if (agents === undefined || own === undefined) {
    return yield* yield* required(record, say("tools.not-made"));
  }
  if (agents.status !== "connected") {
    return yield* yield* required(record, say("tools.ended"));
  }
  const url = agents.tools_for?.[service.id];
  const [covered] = yield* coveredServices([service], record.service);
  if (
    url === undefined ||
    covered === undefined ||
    url !== service.api.tools?.url
  ) {
    return yield* yield* required(
      record,
      say("tools.not-covered", { service: nameOf(service) })
    );
  }
  return { agents, own, url };
});

/** A token of it that was not refused yet, while it is still the sign-in it was before the read. */
const tokenOf = Effect.fnUntraced(function* tokenOf(
  service: Service,
  record: AccountRecord,
  rejected?: ToolSignIn
) {
  const { agents, own, url } = yield* foundFor(service, record);
  const token = yield* (
    (yield* Credentials)
      // Only a grant that says it is this record's, by its id.
      .token(own, agents, rejected?.token, true)
      .pipe(
        // Neither names the sign-in for agents: to a caller there is no such account.
        Effect.catchTags({
          // Said only of an ordinary sign-in, which this is not.
          RequestRefused: () =>
            Effect.fail(unavailable(service.id, say("tools.no-token"))),
          ServiceUnavailable: () =>
            Effect.fail(unavailable(service.id, say("tools.no-token"))),
          SignInRequired: () =>
            Effect.flatMap(required(record, say("tools.ended")), Effect.fail),
        })
      )
  );
  const after = yield* foundFor(service, record);
  if (idOf(after.agents) !== idOf(agents) || after.url !== url) {
    return yield* unavailable(service.id, say("tools.sign-in-replaced"));
  }
  return {
    id: idOf(agents),
    madeFor: { service: service.id, url },
    token,
  } satisfies ToolSignIn;
});

/** Google refused a token renewed just now: the person is asked, unless there is a newer one. */
const over = Effect.fnUntraced(function* over(
  service: Service,
  record: AccountRecord,
  refused: ToolSignIn
) {
  yield* (yield* ToolWaiting).forget(record.account_id);
  const agents = yield* agentsSignInOf(record);
  const [own] = agents === undefined ? [] : yield* membersOf(agents.service);
  if (
    agents !== undefined &&
    own !== undefined &&
    idOf(agents) === refused.id &&
    (yield* (yield* Credentials)
      .holds(own, agents, refused.token)
      .pipe(Effect.orElseSucceed(() => false)))
  ) {
    yield* needsSignIn(
      agents,
      own.name,
      say("tools.agents-ended", {
        suite: suiteNameOf({ id: record.service }),
      }),
      undefined,
      (current) => idOf(current) === refused.id
    );
  }
  return yield* required(
    record,
    say("tools.sign-in-ended", { service: nameOf(service) })
  );
});

/** The sign-ins for agents accounts have (agents-account.ts), none where they are switched off. */
export const agentToolSignIns = Layer.effect(
  ToolSignIns,
  Effect.gen(function* agentToolSignIns() {
    const here = yield* Effect.context<
      | Announce
      | Credentials
      | DeviceGrants
      | Operator
      | TokenStore
      | Effect.Services<typeof settings.get>
    >();
    return {
      current: (service, record) =>
        tokenOf(service, record).pipe(Effect.provideContext(here)),
      ended: (service, record, refused) =>
        over(service, record, refused).pipe(Effect.provideContext(here)),
      renewed: (service, record, rejected) =>
        tokenOf(service, record, rejected).pipe(Effect.provideContext(here)),
    };
  })
);
