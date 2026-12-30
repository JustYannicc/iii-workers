// connect::steps::step: connect's page drives a sign-in its worker runs, one step per call. Connect
// holds which page started the service's sign-in and the worker's id for it, calls the worker's own
// `<worker>::sign-in::step` (connect/worker-steps) and hands its answer to that page alone. What a
// step shows (a QR code, a code) and what a person types pass through this one call and are never
// kept, logged, raised or put in a failure: the wide event says only which service, which account
// and what kind of step, and a failure of the worker's is said in connect's words, never its own.
import { Clock, Effect, Option } from "effect";
import { call, callerName, EvlogLogger, implement } from "iii-effect";

import { browserSessions } from "./callees.ts";
import { stepsStep, UnknownService } from "./contracts.ts";
import type { StepShown } from "./contracts.ts";
import { stepEnds } from "./ends.ts";
import { say } from "./said.ts";
import { SharedAnswers } from "./shared-answers.ts";
import { bytesOf, MOST_QR_BYTES } from "./step-shapes.ts";
import { finished } from "./steps-done.ts";
import {
  accountKey,
  accountsOfStep,
  findStepService,
  freeLabel,
  saidOf,
  servingSteps,
  stepAccounts,
} from "./steps-records.ts";
import type { ServicePhrase, StepService } from "./steps-records.ts";
import { StepSignIns } from "./steps-sign-ins.ts";
import type { Held } from "./steps-sign-ins.ts";
import {
  fieldsShown,
  insteadShown,
  plain,
  refusalWords,
} from "./steps-words.ts";
import { workerSteps } from "./worker-steps.ts";
import type { StepAnswer } from "./worker-steps.ts";

/** A writable copy of a read-only shape, filled one field at a time. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** How long one step may take: a worker may wait at its network for what a shown code leads to. */
export const STEP_TIMEOUT = "60 seconds";

const why = (phrase: ServicePhrase, service: StepService) =>
  saidOf(phrase, service).text;

/**
 * Why a sign-in is not started while the network is connected already: as whom, when that can be
 * shown. Who it is connected as is the person's own, shown on the row already; it reaches only
 * this answer, never a Said, a log or a failure.
 */
const connectedAs = (service: StepService, name: string): string =>
  name === ""
    ? why(
        service.accounts === "one"
          ? "steps.one-account-there"
          : "steps.still-connected",
        service
      )
    : `${service.name} is already connected as ${name}. ${say("steps.use-another-account").text}`;

/** The page asking: the engine's name for its connection, and the id it made when it loaded. */
export const ownerOf = (page: string) =>
  Effect.gen(function* owner() {
    return `${(yield* callerName) ?? "unnamed"}|${page}`;
  });

/** Tells the worker a sign-in stopped; it forgets one nobody finishes anyway. */
const cancelId = (service: StepService, account: string, signInId: string) =>
  call(workerSteps(service.worker).cancel, {
    account,
    service: service.id,
    sign_in_id: signInId,
  }).pipe(
    Effect.tapError(() =>
      Effect.logWarning("a stopped sign-in was not cancelled at its worker")
    ),
    // Swallowed on purpose: the worker drops a sign-in nobody finishes when it runs out.
    Effect.ignore
  );

/** What a service's worker said of its row may have changed with a sign-in that ended: asked anew. */
const rowAsksAnew = ({ id, worker }: StepService) =>
  SharedAnswers.pipe(
    Effect.flatMap(({ forgetAvailable }) => forgetAvailable(worker, id))
  );

/**
 * Tells the worker a held sign-in stopped. One whose first step has not answered yet has no id to
 * name: the step that answers later finds it no longer held and stops what it started.
 */
export const cancelAtWorker = (service: StepService, held: Held) =>
  held.signInId === undefined || held.account === undefined
    ? Effect.void
    : Effect.andThen(
        cancelId(service, held.account, held.signInId),
        rowAsksAnew(service)
      );

/** Whether iii's browser has the tab a step names open now; none when the browser did not say. */
const tabIsOpen = (tab: string) =>
  call(browserSessions, {}).pipe(
    Effect.map(({ sessions }) =>
      Option.some(sessions.some((session) => session.session_id === tab))
    ),
    Effect.catch(() => Effect.succeed(Option.none<boolean>()))
  );

/** A QR code or a code as the page draws it: the account added, a code's link left out. */
const drawn = (
  service: StepService,
  account: string,
  answer: Extract<typeof StepAnswer.Type, { show: string }>
) => {
  if (answer.show === "qr") {
    const { instead, ...qr } = answer;
    return instead === undefined
      ? { ...qr, account }
      : { ...qr, account, instead: insteadShown(instead, service) };
  }
  // A code's link is never drawn: nothing a step shows travels in an address.
  const { instead, link: _link, ...code } = answer;
  return instead === undefined
    ? { ...code, account }
    : { ...code, account, instead: insteadShown(instead, service) };
};

/** The worker refused: the sign-in is over, in its words where they are plain. */
const refusedBy = (service: StepService, held: Held, given: string) =>
  Effect.gen(function* refusing() {
    yield* (yield* StepSignIns).release(held);
    yield* held.progress.failed(saidOf("steps.refused", service));
    // Whether the worker's own words were shown or connect's put in their place (they named an
    // address, how it is built, or the worker): never the words themselves.
    const words = refusalWords(given, service);
    yield* rowAsksAnew(service);
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        step: "refused",
        step_words: words === given ? "worker" : "replaced",
      },
    });
    return { refused: { why: words } };
  });

/** The worker keeps the sign-in for the person's answer, which needs none held here. */
const asksWhose = (
  service: StepService,
  held: Held,
  account: string,
  name: string
) =>
  Effect.gen(function* asking() {
    yield* (yield* StepSignIns).release(held);
    yield* held.progress.failed(say("steps.ended"));
    yield* rowAsksAnew(service);
    const log = yield* EvlogLogger;
    log.set({ connect: { step: "whose" } });
    return { account, whose: { name: plain(name, service) ? name : "" } };
  });

/** What the worker's answer comes to on the page, holding on to the sign-in while it goes on. */
const shownFor = (
  service: StepService,
  held: Held,
  account: string,
  answer: typeof StepAnswer.Type,
  /** Which of the sign-in's steps this answers. */
  mine: number,
  /** Whether a QR code too large to draw may go on the other way the step offers. */
  mayFollow: boolean
) =>
  Effect.gen(function* shown() {
    const signIns = yield* StepSignIns;
    const log = yield* EvlogLogger;
    if (held.asked !== mine && !("done" in answer)) {
      // A later step was asked meanwhile (another way picked while this one waited): this answer
      // moves nothing, and the page that asked has moved on.
      log.set({ connect: { step: "overtaken" } });
      return { ended: { why: say("steps.ended").text } };
    }
    if ("done" in answer) {
      yield* signIns.release(held);
      log.set({ connect: { step: "done" } });
      const result = yield* finished(service, account, answer.done, held.named);
      if ("failure" in result) {
        yield* held.progress.failed(result.failure);
        return { refused: { why: result.failure.text } };
      }
      yield* held.progress.done(account);
      return result;
    }
    if ("refused" in answer) {
      return yield* refusedBy(service, held, answer.refused.why);
    }
    if ("whose" in answer) {
      return yield* asksWhose(service, held, account, answer.whose.name);
    }
    const still = yield* signIns.isHeld(held);
    if (
      !still ||
      (held.signInId !== undefined && held.signInId !== answer.sign_in_id)
    ) {
      // Stopped or taken over while the worker answered, or an answer for another sign-in than
      // the one held: what the worker has going stops, and this one is over.
      yield* signIns.release(held);
      yield* held.progress.failed(say("steps.ended"));
      yield* cancelAtWorker(service, held);
      if (answer.sign_in_id !== held.signInId) {
        yield* cancelId(service, account, answer.sign_in_id);
      }
      log.set({ connect: { step: still ? "mismatched" : "let-go" } });
      return { ended: { why: say("steps.ended").text } };
    }
    held.signInId = answer.sign_in_id;
    if ("browser" in answer) {
      log.set({ connect: { step: "browser" } });
      const open = yield* tabIsOpen(answer.browser.tab);
      if (Option.isNone(open)) {
        return { unavailable: { why: why("steps.not-answering", service) } };
      }
      if (!open.value) {
        yield* signIns.release(held);
        yield* held.progress.failed(say("steps.tab-gone"));
        yield* cancelAtWorker(service, held);
        return { ended: { why: say("steps.tab-gone").text } };
      }
      return { account, ...answer };
    }
    if ("ask" in answer) {
      log.set({ connect: { asked: answer.ask.length, step: "ask" } });
      return {
        account,
        ask: fieldsShown(answer.ask, service),
        sign_in_id: answer.sign_in_id,
      };
    }
    log.set({ connect: { step: answer.show } });
    if (answer.show === "qr" && bytesOf(answer.data) > MOST_QR_BYTES) {
      // Too large to scan in the page's box: never drawn. The other way the step offers goes on
      // at once, else the sign-in stops.
      log.set({ connect: { qr: "too_large" } });
      if (answer.instead !== undefined && mayFollow) {
        return { follow: answer.instead.input };
      }
      yield* signIns.release(held);
      yield* cancelAtWorker(service, held);
      yield* held.progress.failed(saidOf("steps.qr-too-large", service));
      return { refused: { why: why("steps.qr-too-large", service) } };
    }
    return drawn(service, account, answer);
  });

/**
 * Calls the worker's step for a held sign-in once and says what it answered, in connect's words
 * when it failed; or, for a QR code too large to draw, the other way's input to go on with.
 */
const askOnce = (
  service: StepService,
  held: Held,
  account: string,
  input: Readonly<Record<string, string>> | undefined,
  mayFollow: boolean
) =>
  Effect.gen(function* advancing() {
    const signIns = yield* StepSignIns;
    const serving = yield* servingSteps;
    const unavailable = (phrase: ServicePhrase) =>
      Effect.gen(function* notNow() {
        // A sign-in that never started has nothing to go back to.
        if (held.signInId === undefined) {
          yield* signIns.release(held);
          yield* held.progress.failed(saidOf(phrase, service));
        }
        return { unavailable: { why: why(phrase, service) } };
      });
    const ready = serving(service.worker);
    if (ready === undefined) {
      return yield* unavailable("steps.not-answering");
    }
    if (!ready) {
      return yield* unavailable("steps.not-running");
    }
    const { step } = workerSteps(service.worker);
    const payload: Mutable<typeof step.input.Type> = {
      account,
      service: service.id,
    };
    if (held.signInId !== undefined) {
      payload.sign_in_id = held.signInId;
    }
    if (input !== undefined) {
      payload.input = input;
    }
    held.asked += 1;
    const mine = held.asked;
    const asked = yield* call(step, payload, { timeout: STEP_TIMEOUT }).pipe(
      Effect.option
    );
    if (Option.isNone(asked)) {
      return yield* unavailable("steps.not-answering");
    }
    return yield* shownFor(
      service,
      held,
      account,
      asked.value,
      mine,
      mayFollow
    );
  });

/** The next step of a held sign-in, going on once the other way when a QR code is too large. */
const advance = (
  service: StepService,
  held: Held,
  account: string,
  input: Readonly<Record<string, string>> | undefined
) =>
  Effect.gen(function* advancing() {
    const tracked = (answer: StepShown) =>
      "sign_in_id" in answer
        ? { ...answer, attempt: held.progress.id }
        : answer;
    const first = yield* askOnce(service, held, account, input, true);
    if (!("follow" in first)) {
      return tracked(first);
    }
    const then = yield* askOnce(service, held, account, first.follow, false);
    // A second follow is never offered (mayFollow is false): the sign-in stopped there.
    return "follow" in then
      ? { refused: { why: why("steps.qr-too-large", service) } }
      : tracked(then);
  });

export const stepsStepLive = implement(stepsStep, (input) =>
  Effect.gen(function* stepping() {
    const log = yield* EvlogLogger;
    const found = yield* findStepService(input.service);
    if (Option.isNone(found)) {
      return yield* new UnknownService({ known: [], service: input.service });
    }
    const service = found.value;
    const signIns = yield* StepSignIns;
    const owner = yield* ownerOf(input.page);
    const held = yield* signIns.get(service.id);
    log.set({
      connect: {
        answers: Object.keys(input.input ?? {}).length,
        service: service.id,
        starts: input.sign_in_id === undefined,
      },
    });
    if (input.sign_in_id !== undefined) {
      if (held?.signInId !== input.sign_in_id || held.account === undefined) {
        return { ended: { why: say("steps.ended").text } };
      }
      if (held.owner !== owner) {
        return { ended: { why: say("steps.ended-elsewhere").text } };
      }
      return yield* advance(service, held, held.account, input.input);
    }
    if (input.account !== undefined) {
      // A live login is never replaced: changing who a connected account is means removing it,
      // then signing in. Refused before anything is held or the worker is asked. One its network said
      // it will end is signed in again as itself: its worker keeps nobody else under the name.
      const kept = yield* stepAccounts.get(
        accountKey(service.id, input.account)
      );
      if (
        Option.isSome(kept) &&
        kept.value.status === "connected" &&
        stepEnds(kept.value, yield* Clock.currentTimeMillis) === undefined
      ) {
        log.set({ connect: { refused: "still_connected" } });
        return {
          refused: { why: connectedAs(service, kept.value.identity.name) },
        };
      }
    }
    if (service.accounts === "one") {
      // A network that keeps one account on the machine: another, by any name, is not started
      // while one is there, whatever its state; changing who it is means removing it, then
      // signing in. The account itself is signed in again under its own name.
      const first = (yield* accountsOfStep(service.id)).find(
        (record) => record.account !== input.account
      );
      if (first !== undefined) {
        log.set({ connect: { refused: "one_account" } });
        return {
          refused: {
            why:
              first.status === "connected"
                ? connectedAs(service, first.identity.name)
                : why("steps.one-account-waiting", service),
          },
        };
      }
    }
    if (held !== undefined && held.owner !== owner && input.replace !== true) {
      return { elsewhere: { why: why("steps.elsewhere", service) } };
    }
    const fresh = yield* signIns.hold({
      named: input.account !== undefined,
      owner,
      service: service.id,
      worker: service.worker,
    });
    if (held !== undefined) {
      yield* held.progress.failed(say("steps.ended-elsewhere"));
      yield* cancelAtWorker(service, held);
    }
    const taken = new Set(
      (yield* accountsOfStep(service.id)).map((record) => record.account)
    );
    const account = input.account ?? freeLabel(taken);
    fresh.account = account;
    log.set({ connect: { account } });
    const shown: StepShown = yield* advance(
      service,
      fresh,
      account,
      input.input
    );
    return shown;
  })
);
