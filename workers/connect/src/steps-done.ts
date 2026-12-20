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
  heldUnanswered,
  keepAccount,
  keptNames,
  saidOf,
  stepAccounts,
} from "./steps-records.ts";
import type { StepAccount, StepService } from "./steps-records.ts";
import { plain } from "./steps-words.ts";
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
    (record) =>
      record.account !== account &&
      record.identity.id === person &&
      !heldUnanswered(record)
  )
    ? "already_connected"
    : undefined;
};

/**
 * Asks the worker to sign out a session no account keeps: whether it answered. A sign-out that got
 * no answer is not a sign-out, so the caller keeps a row that says so.
 */
const signOutAtWorker = (service: StepService, account: string) =>
  call(workerSteps(service.worker).forget, {
    account,
    service: service.id,
  }).pipe(
    Effect.as(true),
    Effect.tapError(() =>
      Effect.logWarning(
        "a session no account keeps was not signed out at its worker"
      )
    ),
    // Said above, and answered as false: the caller keeps a row the person can remove.
    Effect.orElseSucceed(() => false)
  );

/** Who signed in, kept with a name only when the person may read it as the worker gave it. */
const shownIdentity = (identity: Identity, service: StepService): Identity =>
  plain(identity.name, service) ? identity : { id: identity.id, name: "" };

/**
 * The same person again under a new name: refused. When the worker signed that session out,
 * nothing is kept; when it did not answer, the name stays as an account needing the person, saying
 * the sign-in may still be on, so the person can remove it.
 */
const alreadyConnected = (
  service: StepService,
  account: string,
  identity: Identity,
  named: boolean
) =>
  Effect.gen(function* refusing() {
    if (yield* signOutAtWorker(service, account)) {
      return {
        refused: { why: saidOf("steps.already-connected", service).text },
      };
    }
    const reason = saidOf("steps.sign-out-unanswered", service);
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    yield* keepAccount(accountKey(service.id, account), (before) => ({
      account,
      connected_at: at,
      identity: shownIdentity(identity, service),
      ...keptNames(before, named),
      reason: sayingOf(reason),
      service: service.id,
      status: "needs_sign_in",
    }));
    yield* announce(service, account, "needs_sign_in", "steps.needs-sign-in");
    return {
      refused: {
        why: saidOf("steps.already-connected-unanswered", service).text,
      },
    };
  });

/**
 * Another person under an account's name: refused, and the account needs the person again, still
 * as who connect kept it. Its reason says the new sign-in may still be on when the worker did not
 * answer the sign-out.
 */
const wrongPerson = (service: StepService, account: string) =>
  Effect.gen(function* refusing() {
    const answered = yield* signOutAtWorker(service, account);
    const reason = saidOf(
      answered ? "steps.wrong-person" : "steps.wrong-person-unanswered",
      service
    );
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
      yield* announce(service, account, "needs_sign_in", "steps.needs-sign-in");
    }
    return { refused: { why: reason.text } };
  });

/** The page's answer to a finished sign-in: the account kept, or why not. */
export const finished = (
  service: StepService,
  account: string,
  identity: Identity,
  /** The person named the account when they started the sign-in: kept only for a new one. */
  named: boolean
) =>
  Effect.gen(function* finishing() {
    const conflict = stepConflict(
      yield* accountsOfStep(service.id),
      account,
      identity.id
    );
    if (conflict === "already_connected") {
      return yield* alreadyConnected(service, account, identity, named);
    }
    if (conflict === "wrong_person") {
      return yield* wrongPerson(service, account);
    }
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    const kept = shownIdentity(identity, service);
    // A sign-in again keeps the name the person gave the account.
    yield* keepAccount(accountKey(service.id, account), (before) => ({
      account,
      connected_at: at,
      identity: kept,
      ...keptNames(before, named),
      service: service.id,
      status: "connected",
    }));
    yield* announce(service, account, "connected", "steps.connected");
    return kept.name === ""
      ? { account, done: {} }
      : { account, done: { name: kept.name } };
  });
