// The rest of a sign-in a worker drives, for connect's page: the services and their accounts as the
// person knows them, stopping a sign-in in progress, and removing an account once its worker has
// signed it out. Each is idempotent: stopping one that is gone, or removing one that is gone,
// answers so and changes nothing. An account stays while its worker cannot be told, so the page
// never shows one as gone that may still be signed in on the machine, unless the person says so.
import { Clock, Effect, Option, Struct } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  stepsCancel,
  stepsForget,
  stepsList,
  stepsCheck,
  stepsRename,
  stepsWorkersChanged,
  UnknownService,
} from "./contracts.ts";
import { titleOf } from "./display-name.ts";
import { stepEnds } from "./ends.ts";
import { LastAnswers } from "./last-answers.ts";
import { forgetTold } from "./notices.ts";
import { fromSaying, say } from "./said.ts";
import { SharedAnswers } from "./shared-answers.ts";
import {
  accountKey,
  announce,
  changeStepAccount,
  findStepService,
  heldUnanswered,
  saidOf,
  servingSteps,
  stepAccounts,
  stepDisplayName,
  stepServices,
} from "./steps-records.ts";
import type { StepAccount, StepService } from "./steps-records.ts";
import { keepStepAnswer } from "./steps-report.ts";
import { StepSignIns } from "./steps-sign-ins.ts";
import { plain } from "./steps-words.ts";
import { cancelAtWorker, ownerOf } from "./steps.ts";
import { workerSteps } from "./worker-steps.ts";

/** An account as the page lists it, its reason added when it has one. */
type Listed =
  (typeof stepsList.output.Type)["services"][number]["accounts"][number];
type ListedAccount = { -readonly [K in keyof Listed]: Listed[K] };

/** A service as the page lists it, its unavailable reason added when it has one. */
type ListedService = (typeof stepsList.output.Type)["services"][number];
type ListedRow = { -readonly [K in keyof ListedService]: ListedService[K] };

/** Whether a worker serves its steps, as the page is told: an engine that did not say is unknown. */
type Reach = "running" | "not_running" | "unknown";

/**
 * An account as connect keeps it, as the page lists it. One that needs the person while its worker
 * cannot be asked says when it can be signed in again, not a sign-in it cannot start now; one kept
 * because its sign-out went unanswered keeps saying so.
 */
const listedOf = (
  record: StepAccount,
  reach: Reach,
  service: StepService,
  peers: readonly StepAccount[],
  at: number
): ListedAccount => {
  const shown: ListedAccount = {
    account: record.account,
    display_name: stepDisplayName(record, peers, service),
    name: record.identity.name,
    status: record.status,
  };
  const title = titleOf(record);
  if (title !== undefined) {
    shown.title = title;
  }
  const ends = stepEnds(record, at);
  if (ends !== undefined) {
    shown.ends = ends;
  }
  if (record.checked_at !== undefined) {
    shown.checked_at = record.checked_at;
  }
  if (
    record.status === "needs_sign_in" &&
    reach !== "running" &&
    !heldUnanswered(record)
  ) {
    shown.reason = saidOf(
      reach === "not_running"
        ? "steps.sign-in-once-running"
        : "steps.sign-in-once-checked",
      service
    ).text;
    return shown;
  }
  if (record.reason !== undefined) {
    shown.reason = fromSaying(record.reason).text;
    shown.reason_key = record.reason.id;
  }
  return shown;
};

/** What a running worker says of its row: why no sign-in can start, what a removal also does, and more. */
type Said = Pick<
  ListedRow,
  "note" | "own_hosts" | "removing" | "unavailable" | "unconfirmed"
>;

/**
 * Why a sign-in of a running worker's service cannot start now, when its worker says so: its own
 * words when plain, else connect's. A worker that serves no answer, does not answer in time or
 * fails is taken as available: only its explicit no hides the row's start. What removing an
 * account does beyond this machine, and its note, are said only in plain words, else not at all. Every page that
 * asks at once shares the worker's answer (shared-answers.ts).
 */
const saidByWorker = Effect.fnUntraced(function* saidByWorker(
  service: StepService
) {
  const answers = yield* SharedAnswers;
  const answer = yield* answers.available(service.worker, service.id);
  const said: Said = {};
  if (Option.isNone(answer)) {
    return said;
  }
  const { brings, note, removing, unconfirmed } = answer.value;
  if (brings !== undefined) {
    said.own_hosts = brings;
  }
  if (unconfirmed !== undefined) {
    said.unconfirmed = unconfirmed.map(
      ({ account, name, sign_in: signIn }) => ({
        account,
        name: plain(name, service) ? name : "",
        sign_in: signIn,
      })
    );
  }
  if (!answer.value.available) {
    const { why } = answer.value;
    said.unavailable = plain(why, service)
      ? why
      : saidOf("steps.unavailable", service).text;
  }
  if (removing !== undefined && plain(removing, service)) {
    said.removing = removing;
  }
  if (note !== undefined && plain(note, service)) {
    said.note = note;
  }
  return said;
});

/** The reach of a worker that serves (true), does not (false), or the engine did not say. */
const reachOf = (serves: boolean | undefined): Reach => {
  if (serves === undefined) {
    return "unknown" as const;
  }
  return serves ? ("running" as const) : ("not_running" as const);
};

export const stepsListLive = implement(stepsList, () =>
  Effect.gen(function* listing() {
    const at = yield* Clock.currentTimeMillis;
    const [known, accounts, serving] = yield* Effect.all(
      [stepServices.list, stepAccounts.list, servingSteps],
      { concurrency: "unbounded" }
    );
    const signIns = yield* StepSignIns;
    const rows = yield* Effect.all(
      known.map((service) =>
        Effect.all(
          [
            signIns.get(service.id),
            serving(service.worker) === true
              ? saidByWorker(service)
              : Effect.succeed<Said>({}),
          ],
          { concurrency: 2 }
        ).pipe(
          Effect.map(([held, said]) => {
            const own = accounts.filter(
              (record) => record.service === service.id
            );
            const serves = serving(service.worker);
            // Left out only when the engine says its worker does not run and nothing shows it: a
            // read the engine could not answer, or a sign-in still held, never drops a row.
            if (serves === false && own.length === 0 && held === undefined) {
              return [];
            }
            // Its name and its accounts' reasons are said by its registered name.
            saidOf("steps.connected", service);
            const reach = reachOf(serves);
            const row: ListedRow = {
              accounts: own.map((record) =>
                listedOf(record, reach, service, own, at)
              ),
              accounts_kept: service.accounts ?? "several",
              id: service.id,
              name: service.name,
              reach,
              worker: service.worker,
              ...said,
            };
            return [row];
          })
        )
      ),
      // Each running worker is asked at once, so the list waits at most one timeout.
      { concurrency: "unbounded" }
    );
    return { services: rows.flat() };
  })
);

export const stepsWorkersChangedLive = implement(stepsWorkersChanged, () =>
  // What stopped a sign-in may be what just connected: a no is asked again.
  Effect.gen(function* workersChanged() {
    yield* (yield* SharedAnswers).forgetRefusals;
    yield* (yield* LastAnswers).stir;
    return {};
  })
);

export const stepsCancelLive = implement(stepsCancel, (input) =>
  Effect.gen(function* cancelling() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service: input.service } });
    const signIns = yield* StepSignIns;
    const held = yield* signIns.get(input.service);
    const owner = yield* ownerOf(input.page);
    // Without an id: this page's sign-in whose first step has not answered yet.
    const named =
      input.sign_in_id === undefined || held?.signInId === input.sign_in_id;
    if (held === undefined || !named || held.owner !== owner) {
      return { cancelled: false };
    }
    yield* signIns.release(held);
    yield* held.progress.failed(say("steps.ended"));
    const service = yield* findStepService(input.service);
    if (Option.isSome(service)) {
      yield* cancelAtWorker(service.value, held);
    }
    return { cancelled: true };
  })
);

/**
 * Rename: the name the page shows for an account, compare-and-set on its record. `account`, which
 * its worker keys its login by, stays as it is, and the worker is not asked.
 */
export const stepsRenameLive = implement(stepsRename, (input) =>
  Effect.gen(function* renaming() {
    const log = yield* EvlogLogger;
    log.set({ connect: { account: input.account, service: input.service } });
    // Without a title, the name they chose as they connected it is no choice either: calls keep it.
    const changed = yield* changeStepAccount(
      accountKey(input.service, input.account),
      (record) =>
        Option.some(
          input.title === undefined
            ? Struct.omit(record, ["named", "title"])
            : { ...record, title: input.title }
        )
    );
    log.set({ connect: { renamed: Option.isSome(changed) } });
    return { renamed: Option.isSome(changed) };
  })
);

/** How long a worker has to ask its network about one account. */
const CHECK_TIMEOUT = "30 seconds";

export const stepsCheckLive = implement(stepsCheck, ({ account, service }) =>
  Effect.gen(function* checking() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service } });
    const found = yield* findStepService(service);
    if (Option.isNone(found)) {
      return yield* new UnknownService({ known: [], service });
    }
    const steps = found.value;
    // As it is before the worker is asked: the answer is about this sign-in and no later one.
    const before = yield* stepAccounts.get(accountKey(steps.id, account));
    if (Option.isNone(before)) {
      return { checked: false };
    }
    const answer = yield* call(
      workerSteps(steps.worker).check,
      { account, service: steps.id },
      { timeout: CHECK_TIMEOUT }
    ).pipe(
      Effect.tapError(({ _tag }) =>
        Effect.logInfo("a worker did not say how an account is", {
          failure: _tag,
        })
      ),
      Effect.option
    );
    if (Option.isNone(answer)) {
      return { checked: false };
    }
    const { kept } = yield* keepStepAnswer(
      steps,
      account,
      { kind: "sign_in_again", ok: answer.value.works },
      before.value
    );
    return { checked: kept };
  })
);

/** Why the worker could not sign the account out now, if it could not. */
const whyNotSignedOut = (service: StepService, account: string) =>
  Effect.gen(function* signingOut() {
    const serving = yield* servingSteps;
    if (serving(service.worker) === false) {
      return Option.some(saidOf("steps.forget-not-running", service).text);
    }
    const told = yield* call(workerSteps(service.worker).forget, {
      account,
      service: service.id,
    }).pipe(Effect.option);
    return Option.isNone(told)
      ? Option.some(saidOf("steps.forget-not-answering", service).text)
      : Option.none<string>();
  });

export const stepsForgetLive = implement(stepsForget, (input) =>
  Effect.gen(function* forgetting() {
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        account: input.account,
        service: input.service,
      },
    });
    const found = yield* findStepService(input.service);
    if (Option.isNone(found)) {
      return yield* new UnknownService({ known: [], service: input.service });
    }
    const service = found.value;
    const key = accountKey(service.id, input.account);
    const signIns = yield* StepSignIns;
    const held = yield* signIns.get(service.id);
    const signingIn = held?.account === input.account;
    if (Option.isNone(yield* stepAccounts.get(key)) && !signingIn) {
      // Gone already: nothing to sign out, whoever answers.
      return { removed: true };
    }
    // Until its worker signs it out the account stays, since its login may still be on and nothing
    // else would show it; Remove asks again.
    const why = yield* whyNotSignedOut(service, input.account);
    if (Option.isSome(why)) {
      return { removed: false, why: why.value };
    }
    // A sign-in of that account in progress stops with it.
    if (held !== undefined && signingIn) {
      yield* signIns.release(held);
      yield* held.progress.failed(saidOf("steps.removed", service));
      yield* cancelAtWorker(service, held);
    }
    const removed = yield* stepAccounts.take(key);
    if (Option.isSome(removed)) {
      yield* announce(
        service,
        input.account,
        "removed",
        "steps.removed",
        removed.value
      );
    }
    yield* forgetTold(service.id, input.account);
    log.set({ connect: { was_kept: Option.isSome(removed) } });
    return { removed: true };
  })
);
