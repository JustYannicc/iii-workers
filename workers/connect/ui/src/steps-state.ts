// The atoms of the rows whose own worker signs them in: the list, each row's sign-in in progress,
// and what the person does with it. A sign-in is this page's: connect gives what a step shows (a QR
// code, a code) only to the page that started it, which holds it in memory while it works and lets
// go of it the moment it stops, ran out or was replaced. What a person types goes in a holder the
// call empties, so no atom keeps it. While something is shown the row asks connect for the next
// step on its own, never faster than every two seconds; closing the page stops it.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import { consoleRuntime, events, requireConnected } from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  accountChanged,
  checksFinished,
  serviceRegistration,
  removeService,
  stepsCancel,
  stepsForget,
  stepsCheck,
  stepsConfirm,
  stepsRename,
  stepsStep,
  stepsWorkersChanged,
} from "../../src/contracts.ts";
import { asShown } from "./as-shown.ts";
import { untilEnded } from "./attempt-state.ts";
import { bothWays } from "./both-ways.ts";
import {
  attemptWords,
  inWords,
  leavesLast,
  NOT_CONNECTED,
} from "./failure-words.ts";
import { keepingOnly, stepsForNextVisit } from "./last-visit.ts";
import { stepsForPage, withStepNames } from "./page-lists.ts";
import { isPersonal } from "./personal.ts";
import { announcement } from "./state.ts";
import { IDLE, keepsAsking, phaseOf, signInOf } from "./steps.ts";
import type { Phase, StepRow } from "./steps.ts";

/** This page, for as long as it is open: made at random when it loads, kept only in memory. */
export const PAGE = crypto.randomUUID().replaceAll("-", "");

// A step may wait at the network for what a shown code leads to (connect allows a minute).
const STEP_TIMEOUT = "75 seconds";
const READ_TIMEOUT = "20 seconds";
/** The least time between two asks while something is shown. */
const LEAST_GAP_MS = 2000;

/** Each row's sign-in, by service: only this page's. */
export const phases = Atom.make<Readonly<Record<string, Phase>>>({}).pipe(
  Atom.keepAlive
);

/**
 * An account of a row changed (signed in elsewhere, removed, reported): a row that only said why
 * it stopped, or that another page had its sign-in, has nothing true left to say, and goes back
 * to what its accounts are. A sign-in of this page's own goes on.
 */
const settled = consoleRuntime.atom((get) =>
  events(accountChanged).pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => {
        const now = get.once(phases);
        const kind = now[event.service]?.kind;
        if (kind === "elsewhere" || kind === "stopped") {
          get.set(phases, { ...now, [event.service]: IDLE });
        }
      })
    )
  )
);

/** The services whose worker signs them in, read again whenever an account changes or was checked. */
export const stepRows = keepingOnly(
  stepsForNextVisit,
  (get) => {
    get.mount(settled);
    return inWords(
      call(stepsForPage, {}, { timeout: READ_TIMEOUT }).pipe(
        Effect.map(withStepNames)
      )
    );
  },
  [
    accountChanged,
    checksFinished,
    serviceRegistration,
    removeService,
    stepsRename,
    stepsWorkersChanged,
  ],
  {
    // What a sign-in or a removal changes is told to an open page only.
    outdatedBy: [stepsCheck, stepsConfirm, stepsForget, stepsStep],
    remember: "steps",
    unavailable: leavesLast,
  }
);

/**
 * What a row is now, as far as why it stopped can still be true: its accounts and its worker's reach.
 * When an account was last checked is no part of it: that alone changes nothing the row said.
 */
const rowState = (row: StepRow): string =>
  JSON.stringify([
    row.reach,
    row.accounts_kept,
    row.accounts.map(({ checked_at: _checked, ...account }) => account),
  ]);

/** Why removing an account did not go through, by `service/account`. */
export const forgetProblems = Atom.make<Readonly<Record<string, string>>>(
  {}
).pipe(Atom.keepAlive);

/** Why renaming an account did not go through, by `service/account`. */
export const renameProblems = Atom.make<Readonly<Record<string, string>>>(
  {}
).pipe(Atom.keepAlive);

/**
 * A row's state changed (its accounts, or whether its worker runs): a row that only said why it
 * stopped, or that another page had its sign-in, has nothing true left to say, and goes back to
 * what its accounts are, and why a removal of one of its accounts did not go through goes too.
 * Mounted by the rows; a reload starts with nothing said.
 */
export const rowsSettle = Atom.make((get) => {
  get.mount(stepAttempts);
  let seen: Readonly<Record<string, string>> = {};
  get.subscribe(
    stepRows,
    (result) => {
      const rows = Option.getOrUndefined(AsyncResult.value(result))?.services;
      if (rows === undefined) {
        return;
      }
      const now = get.once(phases);
      const states = Object.fromEntries(
        rows.map((row) => [row.id, rowState(row)])
      );
      const changed = new Set(
        rows
          .filter((row) => {
            const was = seen[row.id];
            return was !== undefined && was !== states[row.id];
          })
          .map((row) => row.id)
      );
      const moved = rows.filter((row) => {
        const kind = now[row.id]?.kind;
        return (
          changed.has(row.id) && (kind === "stopped" || kind === "elsewhere")
        );
      });
      seen = states;
      // Why a removal or a rename did not go through says nothing true once its row has changed.
      for (const said of [forgetProblems, renameProblems]) {
        const problems = get.once(said);
        const kept = Object.entries(problems).filter(
          ([key]) => !changed.has(key.slice(0, key.indexOf("/")))
        );
        if (kept.length !== Object.keys(problems).length) {
          get.set(said, Object.fromEntries(kept));
        }
      }
      if (moved.length > 0) {
        get.set(phases, {
          ...now,
          ...Object.fromEntries(moved.map((row) => [row.id, IDLE])),
        });
      }
    },
    { immediate: true }
  );
});

/** Answers to the fields a step asked, handed over once: taking them leaves nothing behind. */
export interface AnswersOnce {
  values: Readonly<Record<string, string>> | undefined;
}

export const answersOnce = (
  values: Readonly<Record<string, string>>
): AnswersOnce => ({ values });

/** What a click on a row asks for. */
export type Drive =
  /** A new sign-in, or `account` again; `replace` takes it over from another page. */
  | {
      readonly kind: "start";
      readonly account?: string;
      readonly replace?: boolean;
    }
  /** The fields asked, answered. */
  | { readonly kind: "answer"; readonly answers: AnswersOnce }
  /** Another way to sign in that the step offered. */
  | {
      readonly kind: "instead";
      readonly input: Readonly<Record<string, string>>;
    }
  /** Try again after connect could not reach the worker. */
  | { readonly kind: "retry" };

const setPhase = (service: string, phase: Phase) =>
  Effect.gen(function* settingPhase() {
    const registry = yield* AtomRegistry;
    registry.set(phases, { ...registry.get(phases), [service]: phase });
  });

const phaseNow = (service: string) =>
  Effect.gen(function* readingPhase() {
    const registry = yield* AtomRegistry;
    return registry.get(phases)[service] ?? IDLE;
  });

type StepInput = typeof stepsStep.input.Type;
/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A new sign-in, or an account's again, taken over from another page when asked. */
const startAsk = (
  service: string,
  drive: Extract<Drive, { kind: "start" }>
): StepInput => {
  const ask: Mutable<StepInput> = { page: PAGE, service };
  if (drive.account !== undefined) {
    ask.account = drive.account;
  }
  if (drive.replace === true) {
    ask.replace = true;
  }
  return ask;
};

/** Try again: the same sign-in when there is one, else a start for the same account. */
const retryAsk = (service: string, phase: Phase): StepInput => {
  const going = signInOf(phase);
  if (going !== undefined) {
    return { page: PAGE, service, sign_in_id: going.signInId };
  }
  return phase.kind === "away" && phase.account !== undefined
    ? { account: phase.account, page: PAGE, service }
    : { page: PAGE, service };
};

/** What one ask of connect's sends, from the click and where the row's sign-in is. */
const firstAsk = (
  service: string,
  drive: Drive,
  phase: Phase
): StepInput | undefined => {
  if (drive.kind === "start") {
    return startAsk(service, drive);
  }
  if (drive.kind === "retry") {
    return retryAsk(service, phase);
  }
  const going = signInOf(phase);
  if (going === undefined) {
    return undefined;
  }
  const base = { page: PAGE, service, sign_in_id: going.signInId };
  if (drive.kind === "instead") {
    return { ...base, input: drive.input };
  }
  const { values } = drive.answers;
  drive.answers.values = undefined;
  return values === undefined ? undefined : { ...base, input: values };
};

/** Where the console is not connected: answers are dropped, never sent late, and the row says so. */
const notConnected = (service: string, before: Phase) => {
  const going = signInOf(before);
  return setPhase(service, {
    account: going?.account,
    kind: "away",
    signInId: going?.signInId,
    why: `${NOT_CONNECTED} Type your answer again once it is back.`,
  });
};

/**
 * An answer that decided nothing keeps the sign-in it asked about, so Try again goes on with it;
 * another page's sign-in keeps the account this one asked for, so Start here instead asks again.
 */
const keptAcross = (
  answer: Phase,
  before: ReturnType<typeof signInOf>,
  ask: StepInput
): Phase => {
  if (answer.kind === "away") {
    return {
      ...answer,
      account: before?.account ?? ask.account,
      signInId: before?.signInId ?? ask.sign_in_id,
    };
  }
  return answer.kind === "elsewhere" && ask.account !== undefined
    ? { ...answer, account: ask.account }
    : answer;
};

/** Asks connect once and draws its answer: whether to ask again, and for which sign-in. */
const askOnce = (service: string, ask: StepInput) =>
  Effect.gen(function* askingOnce() {
    const registry = yield* AtomRegistry;
    const answered = yield* inWords(
      call(stepsStep, ask, { timeout: STEP_TIMEOUT })
    ).pipe(Effect.result);
    if (answered._tag === "Failure") {
      const now = signInOf(yield* phaseNow(service));
      yield* setPhase(service, {
        account: now?.account ?? ask.account,
        kind: "away",
        signInId: now?.signInId ?? ask.sign_in_id,
        why: answered.failure.message,
      });
      return;
    }
    const { phase: answer, signedIn } = phaseOf(answered.success);
    // Nothing was decided: the sign-in it asked about goes on when asked again.
    const before = signInOf(yield* phaseNow(service));
    const phase = keptAcross(answer, before, ask);
    yield* setPhase(service, phase);
    // Nothing decided means connect could not reach the worker: read the rows again, so one
    // whose worker went stops offering what it cannot do. One that stopped may have left something its
    // worker says of the row, such as a session at the service.
    if (
      phase.kind === "away" ||
      phase.kind === "stopped" ||
      // The row asks whose account it is, from the list.
      phase.kind === "whose"
    ) {
      registry.refresh(stepRows);
    }
    if (signedIn !== undefined) {
      registry.set(announcement, {
        seq: (registry.get(announcement)?.seq ?? 0) + 1,
        text: bothWays((live) =>
          signedIn === "" || (live && isPersonal(signedIn))
            ? "Connected."
            : `Connected as ${signedIn}.`
        ),
        urgency: "polite",
      });
      registry.refresh(stepRows);
    }
    return keepsAsking(phase) ? signInOf(phase)?.signInId : undefined;
  });

/**
 * One row's sign-in, driven from a click until it needs the person again: each answer is drawn,
 * and while a QR code, a code or a tab is shown the row asks again by itself. A new click on the
 * same row interrupts the last one's asking.
 */
export const driveOf = Atom.family((service: string) =>
  consoleRuntime
    .fn<Drive>()((drive) =>
      Effect.gen(function* driving() {
        const before = yield* phaseNow(service);
        // Answers carry what a person typed: never sent late, once the console is back.
        if (drive.kind === "answer") {
          const up = yield* requireConnected.pipe(Effect.option);
          if (up._tag === "None") {
            drive.answers.values = undefined;
            return yield* notConnected(service, before);
          }
        }
        let ask = firstAsk(service, drive, before);
        if (ask === undefined) {
          return;
        }
        const going = signInOf(before);
        yield* setPhase(service, {
          account: going?.account ?? ask.account,
          kind: "asking",
          signInId: going?.signInId,
        });
        for (;;) {
          const started = Date.now();
          const again: string | undefined = yield* askOnce(service, ask);
          if (again === undefined) {
            return;
          }
          const waited = Date.now() - started;
          if (waited < LEAST_GAP_MS) {
            yield* Effect.sleep(Duration.millis(LEAST_GAP_MS - waited));
          }
          ask = { page: PAGE, service, sign_in_id: again };
        }
      })
    )
    .pipe(
      // A row hidden by another tab of the page keeps asking: its sign-in goes on until it ends.
      Atom.keepAlive
    )
);

/** Cancel on a row: the asking stops, connect and the worker forget the sign-in, the row is idle. */
export const cancelOf = Atom.family((service: string) =>
  consoleRuntime.fn<null>()(() =>
    Effect.gen(function* cancelling() {
      const registry = yield* AtomRegistry;
      registry.set(driveOf(service), Atom.Interrupt);
      const now = yield* phaseNow(service);
      const going = signInOf(now);
      yield* setPhase(service, IDLE);
      // Asking for the first step, there is no id yet: connect stops this page's sign-in itself.
      if (going !== undefined || now.kind === "asking") {
        // Gone already, or never reached: the row is idle either way, and says nothing more.
        yield* call(
          stepsCancel,
          going === undefined
            ? { page: PAGE, service }
            : { page: PAGE, service, sign_in_id: going.signInId }
        ).pipe(Effect.ignore);
      }
      // Its worker may say something of the row now, such as a session the sign-in left.
      registry.refresh(stepRows);
    })
  )
);

/** What Remove on an account asks: its worker signs it out first, and until then it stays. */
export interface ForgetAsked {
  readonly service: string;
  readonly account: string;
}

export const forgetStepAccount = consoleRuntime.fn<ForgetAsked>()(
  ({ account, service }) =>
    Effect.gen(function* forgetting() {
      const registry = yield* AtomRegistry;
      const key = `${service}/${account}`;
      // The person acted on the row: why an earlier sign-in stopped has nothing true left to say.
      const now = registry.get(phases);
      const kind = now[service]?.kind;
      if (kind === "stopped" || kind === "elsewhere") {
        registry.set(phases, { ...now, [service]: IDLE });
      }
      registry.set(
        forgetProblems,
        Object.fromEntries(
          Object.entries(registry.get(forgetProblems)).filter(
            ([each]) => each !== key
          )
        )
      );
      const out = yield* inWords(
        asShown(
          stepRows,
          ({ services }) => {
            const row = services
              .find(({ id }) => id === service)
              ?.accounts.find((each) => each.account === account);
            return row === undefined
              ? undefined
              : JSON.stringify([row.name, row.status, row.title]);
          },
          "nothing was removed"
        ).pipe(Effect.andThen(call(stepsForget, { account, service })))
      ).pipe(Effect.result);
      if (out._tag === "Failure" || !out.success.removed) {
        registry.set(forgetProblems, {
          ...registry.get(forgetProblems),
          [key]:
            out._tag === "Failure"
              ? out.failure.message
              : (out.success.why ?? "It was not removed."),
        });
        return;
      }
      registry.refresh(stepRows);
    }),
  { concurrent: true }
);

/** What Rename on an account asks: the name the page shows for it; the account stays as it is. */
export interface RenameAsked {
  readonly service: string;
  readonly account: string;
  /** Left out, it goes by its phone number or whatever else it has again. */
  readonly title?: string;
}

/** The problems kept by `service/account`, without `key`'s. */
const without = (problems: Readonly<Record<string, string>>, key: string) =>
  Object.fromEntries(Object.entries(problems).filter(([each]) => each !== key));

/**
 * Check now on an account its worker signed in: whether the worker answered; the row says the rest.
 * One for each account, so two checks at once each have their own answer.
 */
export const checkStepAccount = Atom.family(
  ({ account, service }: ForgetAsked) =>
    consoleRuntime.fn<null>()(() =>
      call(stepsCheck, { account, service }, { timeout: "45 seconds" }).pipe(
        Effect.map(({ checked }) => checked),
        Effect.orElseSucceed(() => false),
        Effect.tap(
          Effect.gen(function* read() {
            (yield* AtomRegistry).refresh(stepRows);
          })
        )
      )
    )
);

export const renameStepAccount = consoleRuntime.fn<RenameAsked>()(
  (asked) =>
    Effect.gen(function* renaming() {
      const { account, service } = asked;
      const registry = yield* AtomRegistry;
      const key = `${service}/${account}`;
      registry.set(renameProblems, without(registry.get(renameProblems), key));
      const out = yield* inWords(call(stepsRename, asked)).pipe(Effect.result);
      if (out._tag === "Failure" || !out.success.renamed) {
        registry.set(renameProblems, {
          ...registry.get(renameProblems),
          [key]:
            out._tag === "Failure"
              ? out.failure.message
              : "It was not renamed: it is no longer here.",
        });
      }
      registry.refresh(stepRows);
    }),
  { concurrent: true }
);

// A worker can stop an attempt while the page is waiting for a person. Only the
// step driver advances it with sign_in_id. The attempt read never submits a step.
const followStep = Atom.family(
  ({ service, attempt }: { service: string; attempt: string }) =>
    consoleRuntime
      .atom((get) =>
        Effect.gen(function* followingStep() {
          const answer = yield* untilEnded(attempt);
          const phase = get.once(phases)[service];
          if (
            phase === undefined ||
            !("attempt" in phase) ||
            phase.attempt !== attempt
          ) {
            return;
          }
          get.set(driveOf(service), Atom.Interrupt);
          if (answer.state === "failed") {
            const rows = Option.getOrUndefined(
              AsyncResult.value(get.once(stepRows))
            );
            const name =
              rows?.services.find((row) => row.id === service)?.name ??
              "This service";
            yield* setPhase(service, {
              kind: "stopped",
              why: attemptWords(answer.reason.key, name),
            });
            return;
          }
          yield* setPhase(service, IDLE);
          if (answer.state === "done") {
            get.refresh(stepRows);
          }
        })
      )
      .pipe(Atom.setIdleTTL(0))
);

const stepAttempts = Atom.make((get) => {
  for (const [service, phase] of Object.entries(get(phases))) {
    if ("attempt" in phase && phase.attempt !== undefined) {
      get.mount(followStep({ service, attempt: phase.attempt }));
    }
  }
});
