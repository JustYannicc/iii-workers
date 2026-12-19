// A sign-in a worker drove has finished, as someone: connect keeps it as an account only by its
// rule of one account per person in a suite (`personConflict`, accounts.ts). The same person
// already kept under another name of the service is refused as already connected; another person
// signed in again under an account's name is refused, and that account needs a sign-in again.
// Either way the worker now holds a session no account keeps, so connect asks it to sign that
// session out (`::sign-in::forget`): no session it keeps outlives its account.
import { Clock, Effect, Option } from "effect";
import { call } from "iii-effect";

import { sayingOf } from "./said.ts";
import {
  accountKey,
  accountsOfStep,
  announce,
  saidOf,
  stepAccounts,
} from "./steps-records.ts";
import type { StepAccount, StepService } from "./steps-records.ts";
import { workerSteps } from "./worker-steps.ts";

/** Who signed in, as the worker said. */
interface Identity {
  readonly id: string;
  readonly name: string;
}

/**
 * connect's rule of one account per person, as personConflict holds it for the accounts it signs
 * in: under this name another person (`wrong_person`), or this person under another name
 * (`already_connected`).
 */
export const stepConflict = (
  records: readonly StepAccount[],
  account: string,
  person: string
): "wrong_person" | "already_connected" | undefined => {
  const existing = records.find((record) => record.account === account);
  if (existing !== undefined && existing.identity.id !== person) {
    return "wrong_person";
  }
  return records.some(
    (record) => record.account !== account && record.identity.id === person
  )
    ? "already_connected"
    : undefined;
};

/** Asks the worker to sign out a session no account keeps; said in connect's words when it cannot. */
const signOutAtWorker = (service: StepService, account: string) =>
  call(workerSteps(service.worker).forget, {
    account,
    service: service.id,
  }).pipe(
    Effect.tapError(() =>
      Effect.logWarning(
        "a session no account keeps was not signed out at its worker"
      )
    ),
    // Swallowed on purpose: said above; the sign-in is refused all the same.
    Effect.ignore
  );

/** The page's answer to a finished sign-in: the account kept, or why not. */
export const finished = (
  service: StepService,
  account: string,
  identity: Identity
) =>
  Effect.gen(function* finishing() {
    const conflict = stepConflict(
      yield* accountsOfStep(service.id),
      account,
      identity.id
    );
    if (conflict === "already_connected") {
      yield* signOutAtWorker(service, account);
      return {
        refused: { why: saidOf("steps.already-connected", service).text },
      };
    }
    if (conflict === "wrong_person") {
      yield* signOutAtWorker(service, account);
      const reason = saidOf("steps.wrong-person", service);
      const changed = yield* stepAccounts.modify(
        accountKey(service.id, account),
        (record) =>
          Option.some({
            ...record,
            reason: sayingOf(reason),
            status: "needs_sign_in" as const,
          })
      );
      if (Option.isSome(changed)) {
        yield* announce(
          service,
          account,
          "needs_sign_in",
          "steps.needs-sign-in"
        );
      }
      return { refused: { why: reason.text } };
    }
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    yield* stepAccounts.set(accountKey(service.id, account), {
      account,
      connected_at: at,
      identity,
      service: service.id,
      status: "connected",
    });
    yield* announce(service, account, "connected", "steps.connected");
    return { account, done: { name: identity.name } };
  });
