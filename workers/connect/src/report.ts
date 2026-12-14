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

/** Words, numbers and plain punctuation, no slash, at sign or anything that reads as a domain. */
const PLAIN = /^[\p{L}\p{N} .,;:'()!?-]+$/u;
const DOMAIN_LIKE = /\.\p{L}{2,}/u;

const isPlainReason = (reason: string) =>
  PLAIN.test(reason) && !DOMAIN_LIKE.test(reason) && reason.trim() !== "";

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
    // Only a key its own worker checks, in a suite of its own: another worker's new id in an
    // existing suite would otherwise set the state of that suite's accounts.
    const suite = suiteOf(service);
    if (
      service.auth.type !== "api_key" ||
      service.auth.checked_by !== "worker" ||
      suite !== service.id
    ) {
      return yield* new NotOwner({ service: service.id });
    }
    // What the person reads, on the page and in the announcement: plain words, never an address.
    const reason =
      input.reason !== undefined && isPlainReason(input.reason)
        ? input.reason
        : `${service.name} says it does not work.`;
    const record = yield* findAccount(suite, input.account, service.id);
    if (!input.ok) {
      yield* needsSignIn(record, suiteName(service), reason);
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
