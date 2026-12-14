// connect::accounts::report: a service's own worker says whether one of its accounts works, for a
// key no HTTP request of connect's can test (a 1Password service account's, which only its SDK
// signs in with). Only the worker that registered the service may report; what it says is the
// account's state on the Accounts page.
import { Effect, Option, Struct } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  announceConnected,
  findAccount,
  findService,
  needsSignIn,
  now,
  publicAccount,
  saveAccount,
  storedAccount,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import { NotOwner, reportAccount } from "./contracts.ts";
import { ownerOf } from "./service-owners.ts";

export const reportAccountLive = implement(reportAccount, (input) =>
  Effect.gen(function* report() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    log.set({
      connect: {
        account: input.account,
        caller: caller ?? "unnamed",
        ok: input.ok,
        service: service.id,
      },
    });
    if (
      caller === undefined ||
      !Option.contains(yield* ownerOf(service.id), caller)
    ) {
      return yield* new NotOwner({ service: service.id });
    }
    const suite = suiteOf(service);
    const record = yield* findAccount(suite, input.account, service.id);
    if (!input.ok) {
      yield* needsSignIn(
        record,
        suiteName(service),
        input.reason ?? `${service.name} says it does not work.`
      );
    } else if (
      record.status === "needs_sign_in" ||
      record.reason !== undefined
    ) {
      const at = yield* now;
      const working = {
        ...Struct.omit(record, ["reason", "last_error"]),
        checked_at: at,
        status: "connected" as const,
      };
      yield* saveAccount(working);
      yield* announceConnected(suiteName(service), working, at);
    } else {
      yield* saveAccount({ ...record, checked_at: yield* now });
    }
    const after = yield* storedAccount(record);
    return yield* publicAccount(Option.getOrElse(after, () => record));
  })
);
