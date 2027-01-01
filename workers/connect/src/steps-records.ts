// What connect keeps of a sign-in its worker drives (`auth.type: "worker_steps"`), in iii's state:
// the service (its id, name and the worker that registered it) and each account's name, identity
// and state. Nothing else: the session stays where the worker keeps it, and nothing a step showed
// or a person typed is ever written here. A service's steps are always its worker's own, built
// from `worker` (`<worker>::sign-in::step`), never named by the description.
import { Clock, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";

import { Announce } from "./accounts.ts";
import { functionsList, workersList } from "./callees.ts";
import { AccountStatus } from "./contracts.ts";
import { displayName } from "./display-name.ts";
import { collection, presentIn } from "./records.ts";
import { SaidSpec } from "./said-spec.ts";
import { fromSaying, knowService } from "./said.ts";
import type { PhraseId, Said } from "./said.ts";
import { eventIdOf, withStatusId } from "./status-id.ts";
import { workerSteps } from "./worker-steps.ts";

const StepServiceRecord = Schema.Struct({
  /** How many accounts the network keeps; a record written before it reads as several. */
  accounts: Schema.optionalKey(Schema.Literals(["one", "several"])),
  id: Schema.String,
  kept: Schema.Literal("on_machine"),
  name: Schema.String,
  worker: Schema.String,
});
export type StepService = typeof StepServiceRecord.Type;

const StepAccountRecord = Schema.Struct({
  account: Schema.String,
  /** When its worker last said how it is; a record written before it says nothing. */
  checked_at: Schema.optionalKey(Schema.String),
  connected_at: Schema.String,
  /** When its worker says the service ends it unless the person opens the app on their phone. */
  ends_at: Schema.optionalKey(Schema.String),
  identity: Schema.Struct({ id: Schema.String, name: Schema.String }),
  /** The person chose `account` when the sign-in started; a record written before it reads as not. */
  named: Schema.optionalKey(Schema.Boolean),
  reason: Schema.optionalKey(SaidSpec),
  service: Schema.String,
  status: AccountStatus,
  /** The id of its status (status-id.ts); a record written before it has none until its next write. */
  status_id: Schema.optionalKey(Schema.String),
  /** What the person calls it on the page, given by Rename; `account` never changes with it. */
  title: Schema.optionalKey(Schema.String),
});
export type StepAccount = typeof StepAccountRecord.Type;

/** What an account's record keeps across a sign-in again: the name the person gave it. */
export const keptNames = (
  before: StepAccount | undefined,
  named: boolean
): Pick<StepAccount, "named" | "title"> => {
  const kept: { -readonly [K in "named" | "title"]?: StepAccount[K] } = {};
  if (before === undefined) {
    if (named) {
      kept.named = true;
    }
    return kept;
  }
  if (before.named !== undefined) {
    kept.named = before.named;
  }
  if (before.title !== undefined) {
    kept.title = before.title;
  }
  return kept;
};

/** The page and the worker's account report use the same names. */
export const stepDisplayName = (
  record: StepAccount,
  peers: readonly StepAccount[],
  service: StepService
) =>
  displayName(
    record,
    peers,
    service.name,
    (other) => other.identity.name === other.identity.id
  );

export const stepServices = collection(
  "connect.step-services",
  StepServiceRecord
);
export const stepAccounts = collection(
  "connect.step-accounts",
  StepAccountRecord
);

export const accountKey = (service: string, account: string) =>
  `${service}/${account}`;

/** Changes an account's record by compare-and-set, with the id of its status. */
export const changeStepAccount = (
  key: string,
  change: (stored: StepAccount) => Option.Option<StepAccount>
) =>
  stepAccounts.modify(key, (stored) =>
    Option.map(change(stored), (next) => withStatusId(next, stored))
  );

/**
 * Writes an account's record from what it held (nothing, when it is new), compare-and-set: a
 * rename that lands meanwhile is read again and kept, never written over.
 */
export const keepAccount = (
  key: string,
  make: (before: StepAccount | undefined) => StepAccount
) =>
  Effect.gen(function* keeping() {
    const changed = yield* changeStepAccount(key, (before) =>
      Option.some(make(before))
    );
    if (Option.isSome(changed)) {
      return;
    }
    if (yield* stepAccounts.create(key, withStatusId(make(undefined)))) {
      return;
    }
    // A value no record reads as, or writes that kept coming first: written from what is there now.
    const now = Option.getOrUndefined(yield* stepAccounts.get(key));
    yield* stepAccounts.set(key, withStatusId(make(now), now));
  });

/** A service signed in by its worker's steps, its name said by connect's phrases from now on. */
export const findStepService = (id: string) =>
  stepServices.get(id).pipe(
    Effect.tap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (service) =>
          Effect.sync(() => {
            knowService(service);
          }),
      })
    )
  );

/** The reasons of a row kept because its worker did not answer a sign-out: it may still be on. */
const UNANSWERED: ReadonlySet<string> = new Set([
  "steps.sign-out-unanswered",
  "steps.wrong-person-unanswered",
]);

/**
 * Whether an account is kept only because its worker did not answer when asked to sign out a
 * refused sign-in. Its worker's word that the name works says nothing of who it is, so only
 * Remove, or a new sign-in connect accepts, changes it; and it is no account of the person's.
 */
export const heldUnanswered = (record: {
  readonly reason?: { readonly id: string } | undefined;
}): boolean => record.reason !== undefined && UNANSWERED.has(record.reason.id);

/** Every account of a step service. */
export const accountsOfStep = (service: string) =>
  stepAccounts.list.pipe(
    Effect.map((all) => all.filter((record) => record.service === service))
  );

/** A steps phrase whose one argument is the service, `{{service}}`. */
export type ServicePhrase = PhraseId & `steps.${string}`;

/**
 * One of connect's phrases about a step service, by its id: checked against connect's table when
 * it is made, so an id it does not hold, or one that takes other arguments, is said generically.
 */
export const saidOf = (id: ServicePhrase, service: StepService): Said => {
  knowService(service);
  return fromSaying({ args: { service: service.id }, id });
};

/** The account's name for a new sign-in of the service: main, then account-2, account-3, … */
export const freeLabel = (taken: ReadonlySet<string>): string => {
  if (!taken.has("main")) {
    return "main";
  }
  let at = 2;
  while (taken.has(`account-${at}`)) {
    at += 1;
  }
  return `account-${at}`;
};

/**
 * Which workers serve their own steps now: each whose `<worker>::sign-in::step` the engine lists
 * once, as that worker's, while a worker by that name is connected. Asked of the engine once.
 */
export const servingSteps = Effect.gen(function* servingSteps() {
  const [listed, running] = yield* Effect.all(
    [
      call(functionsList, { include_internal: true }).pipe(Effect.option),
      call(workersList, {}).pipe(Effect.option),
    ],
    { concurrency: "unbounded" }
  );
  const functions = Option.match(listed, {
    onNone: () => [],
    onSome: ({ functions: all }) => all,
  });
  const connected = new Set(
    Option.match(running, {
      onNone: () => [],
      onSome: ({ workers }) =>
        workers.flatMap((worker) =>
          worker.status === "connected" && worker.name !== null
            ? [worker.name]
            : []
        ),
    })
  );
  const known = Option.isSome(listed) && Option.isSome(running);
  // Undefined when the engine could not say: never read as "not running".
  return (worker: string): boolean | undefined => {
    if (!known) {
      return undefined;
    }
    const { id } = workerSteps(worker).step;
    const rows = functions.filter((each) => each.function_id === id);
    const [only] = rows;
    return (
      rows.length === 1 && only?.worker_name === worker && connected.has(worker)
    );
  };
});

/** Tells whoever observes connect's account events, in connect's words. */
export const announce = (
  service: StepService,
  account: string,
  status: "connected" | "needs_sign_in" | "removed",
  message: ServicePhrase,
  /** The record that was removed; any other is read as it is stored now. */
  removed?: StepAccount
) =>
  Effect.gen(function* announcing() {
    const record =
      removed ??
      presentIn(yield* stepAccounts.read(accountKey(service.id, account)));
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    yield* (yield* Announce).send({
      account,
      at,
      event_id: eventIdOf(record, status),
      message: saidOf(message, service).text,
      service: service.id,
      status,
    });
  });
