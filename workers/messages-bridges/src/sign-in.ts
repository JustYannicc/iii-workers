// Signing a network account in through its bridge, step by step, for connect alone
// (`connect/worker-steps`): the bridge's provisioning API runs the login and keeps its session in
// its own database; this worker turns each of the bridge's steps into one connect draws
// (sign-in-show.ts). A QR code by default; a pairing code when the person asks for one
// (`use: "code"`), which asks for their phone number first. A step that shows a code waits at the
// bridge in the background, so connect can ask again for what is shown now while the person scans
// it. A sign-in that ends without done (refused by the bridge, a step connect cannot draw, a field
// the network's module refuses) stops its login at the bridge first and is forgotten: a later step
// of it answers that it ended, and reaches the bridge no more. What a person types goes into one
// request to the bridge and nowhere else: never a log, a wide event or the state.
import { randomUUID } from "node:crypto";

import { fromConnect, StepUnavailable } from "connect/worker-steps";
import { Cause, Effect, Exit, Fiber, Option } from "effect";
import { implement } from "iii-effect";

import { flowsOf, loginsOf, startLogin, submitStep } from "./bridges.ts";
import type { Step } from "./bridges.ts";
import { cancel, forget, step } from "./contracts.ts";
import type { Bridge } from "./environment.ts";
import { Machine, provisioning } from "./machine.ts";
import { networkOf, serviceIdOf } from "./networks/index.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";
import { answersFor, MOST_WHY, refused, shownFor } from "./sign-in-show.ts";
import type { Answer, Failed, SignIn } from "./sign-in-show.ts";
import { forgetAccount, keepAccount, stopProcess } from "./sign-in-state.ts";

/** How long a sign-in nobody finishes is kept: the bridge gives up on its login after 30 minutes. */
const KEPT_MS = 30 * 60 * 1000;
/** How long a background wait at the bridge may hold its request. */
const WAIT_SECONDS = 120;
/** How long submitting answers waits for the bridge's next step. */
const SUBMIT_SECONDS = 45;
const ENDED = "this sign-in ended; start again";

const signIns = new Map<string, SignIn>();

const prune = (now: number) => {
  for (const [id, each] of signIns) {
    if (now - each.startedAt > KEPT_MS) {
      if (each.waiting !== undefined) {
        Effect.runFork(Fiber.interrupt(each.waiting));
      }
      signIns.delete(id);
    }
  }
};

/**
 * Ends a sign-in without done: its login stops at the bridge first, then it is forgotten, so no
 * later step reaches the bridge again. A bridge that cannot be told is said, and the sign-in ends
 * anyway: the bridge gives up on a login nobody finishes.
 */
const end = (id: string, sign: SignIn, why: string) =>
  Effect.gen(function* ending() {
    signIns.delete(id);
    if (sign.waiting !== undefined) {
      yield* Fiber.interrupt(sign.waiting);
      sign.waiting = undefined;
    }
    if (sign.bridge !== undefined && sign.step !== undefined) {
      yield* stopProcess(sign.bridge, sign.step.login_id).pipe(
        Effect.catchTag("StepUnavailable", () =>
          Effect.logWarning(
            "A sign-in ended and its login could not be stopped at the bridge"
          )
        )
      );
    }
    yield* note({ ended: true, network: sign.bridge?.network });
    return refused(why);
  });

/** The bridge's answer to a step: the next one drawn, done, or the end of the sign-in. */
const answerFor = (id: string, sign: SignIn, next: Step) =>
  Effect.gen(function* answering() {
    const { bridge } = sign;
    if (bridge === undefined) {
      return yield* end(id, sign, ENDED);
    }
    if (next.type !== "complete") {
      const shown = shownFor(id, sign, next, networkOf(bridge.network));
      return "answer" in shown ? shown.answer : yield* end(id, sign, shown.end);
    }
    signIns.delete(id);
    const login = next.complete?.user_login_id ?? "";
    const logins = yield* loginsOf(bridge).pipe(Effect.orElseSucceed(() => []));
    const name = logins.find((each) => each.id === login)?.name ?? "";
    yield* keepAccount(sign, { login, network: bridge.network });
    // The account is named by the identity the network gives the login, such as its number.
    return {
      done: { id: login.slice(0, 200), name: (name || login).slice(0, 200) },
    } satisfies Answer;
  });

/** What a failure at the bridge answers: unreachable is StepUnavailable, a refusal ends the sign-in. */
const answerToFailure =
  (id: string, sign: SignIn) => (failure: Failed | StepUnavailable) => {
    if (failure._tag === "BackendUnavailable") {
      return Effect.fail(
        new StepUnavailable({ reason: failure.reason.slice(0, MOST_WHY) })
      );
    }
    if (failure._tag === "Refused") {
      const { label } = networkOf(sign.bridge?.network ?? "");
      return end(
        id,
        sign,
        `${label} did not take the sign-in: ${failure.reason}`
      );
    }
    return Effect.fail(failure);
  };

/** A step with what a failure at the bridge answers in its place. */
const settled =
  (id: string, sign: SignIn) =>
  <A, R>(effect: Effect.Effect<A, Failed | StepUnavailable, R>) =>
    effect.pipe(Effect.catch(answerToFailure(id, sign)));

/** The bridge of connect's row, by the row's service id (`messages-bridges-<network>`), or none. */
export const bridgeForRow = (
  bridges: readonly Bridge[],
  service: string
): Bridge | undefined =>
  bridges.find((each) => serviceIdOf(each.network) === service);

/** Starts the bridge's login: QR unless a code is asked for, then the phone number. */
const begin = (id: string, sign: SignIn, bridge: Bridge, code: boolean) =>
  Effect.gen(function* beginning() {
    sign.bridge = bridge;
    sign.codes = 0;
    const network = networkOf(bridge.network);
    const flows = yield* flowsOf(bridge);
    const flow = network.flow(flows, { code });
    sign.offersCode =
      !code && network.flow(flows, { code: true }) !== undefined;
    if (flow === undefined) {
      return yield* end(
        id,
        sign,
        `${network.label} offers no ${code ? "code" : "way"} to sign in here`
      );
    }
    const first = yield* startLogin(bridge, flow);
    return yield* answerFor(id, sign, first);
  }).pipe(settled(id, sign));

/** Waits at the bridge, in the background, for what a shown code leads to; what is shown meanwhile. */
const waitFor = (id: string, sign: SignIn, bridge: Bridge, current: Step) =>
  Effect.gen(function* waiting() {
    const { stepWaitSeconds } = yield* settings.get;
    if (sign.waiting === undefined) {
      const { user } = yield* Machine;
      const where = yield* provisioning(bridge);
      sign.waiting = Effect.runFork(
        submitStep(bridge, { user, where }, current, {}, WAIT_SECONDS)
      );
    }
    const awaited = sign.waiting;
    const ended = yield* Fiber.await(awaited).pipe(
      Effect.timeoutOption(`${stepWaitSeconds} seconds`)
    );
    if (Option.isNone(ended)) {
      return sign.shown ?? (yield* end(id, sign, ENDED));
    }
    if (sign.waiting !== awaited) {
      // Another step of this sign-in stopped the wait to go on another way (a code in place of
      // the QR): the sign-in is that step's now, and this one answers what was shown.
      return sign.shown ?? refused(ENDED);
    }
    sign.waiting = undefined;
    if (Exit.isSuccess(ended.value)) {
      return yield* answerFor(id, sign, ended.value.value);
    }
    const failure = Cause.findErrorOption(ended.value.cause);
    return Option.isNone(failure)
      ? yield* end(id, sign, "the sign-in stopped at the bridge; start again")
      : yield* Effect.fail(failure.value);
  }).pipe(settled(id, sign));

/** Submits the answers to the fields asked; while one is missing or no choice, asks again. */
const submit = (
  id: string,
  sign: SignIn,
  bridge: Bridge,
  current: Step,
  given: Readonly<Record<string, string>>
) =>
  Effect.gen(function* submitting() {
    const answers = answersFor(sign, given);
    if (answers === undefined) {
      return yield* answerFor(id, sign, current);
    }
    const { user } = yield* Machine;
    const where = yield* provisioning(bridge);
    const next = yield* submitStep(
      bridge,
      { user, where },
      current,
      answers,
      SUBMIT_SECONDS
    );
    return yield* answerFor(id, sign, next);
  }).pipe(settled(id, sign));

/** A sign-in begun now, at the bridge of connect's row. */
const started = (
  id: string,
  row: { readonly account: string; readonly service: string },
  wantsCode: boolean
) =>
  Effect.gen(function* starting() {
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, row.service);
    if (bridge === undefined) {
      return refused("no bridge here signs this network in");
    }
    const sign: SignIn = {
      account: row.account,
      bridge: undefined,
      codes: 0,
      fields: new Map(),
      service: row.service,
      shown: undefined,
      startedAt: Date.now(),
      step: undefined,
      waiting: undefined,
    };
    signIns.set(id, sign);
    return yield* begin(id, sign, bridge, wantsCode);
  });

export const stepLive = implement(step, (input) =>
  Effect.gen(function* stepping() {
    yield* fromConnect;
    prune(Date.now());
    const given = input.input ?? {};
    const wantsCode = given.use === "code";
    if (input.sign_in_id === undefined) {
      yield* note({ asks_code: wantsCode, known: false });
      return yield* started(randomUUID().replaceAll("-", ""), input, wantsCode);
    }
    const id = input.sign_in_id;
    const sign = signIns.get(id);
    if (
      sign?.bridge === undefined ||
      sign.account !== input.account ||
      sign.service !== input.service
    ) {
      return refused(ENDED);
    }
    const { bridge } = sign;
    yield* note({ asks_code: wantsCode, known: true, network: bridge.network });
    const current = sign.step;
    if (wantsCode || current === undefined) {
      // A code in place of the QR: the QR's login stops, and one by phone number starts.
      // Let go of the wait before stopping it, so a step still waiting on it sees it was let go.
      const { waiting } = sign;
      sign.waiting = undefined;
      if (waiting !== undefined) {
        yield* Fiber.interrupt(waiting);
      }
      if (current !== undefined) {
        yield* stopProcess(bridge, current.login_id);
      }
      return yield* begin(id, sign, bridge, true);
    }
    return current.type === "user_input"
      ? yield* submit(id, sign, bridge, current, given)
      : yield* waitFor(id, sign, bridge, current);
  })
);

export const cancelLive = implement(cancel, (input) =>
  Effect.gen(function* cancelling() {
    yield* fromConnect;
    const sign = signIns.get(input.sign_in_id);
    if (
      sign === undefined ||
      sign.account !== input.account ||
      sign.service !== input.service
    ) {
      return { cancelled: false };
    }
    signIns.delete(input.sign_in_id);
    if (sign.waiting !== undefined) {
      yield* Fiber.interrupt(sign.waiting);
    }
    if (sign.bridge !== undefined && sign.step !== undefined) {
      yield* stopProcess(sign.bridge, sign.step.login_id);
    }
    yield* note({ network: sign.bridge?.network });
    return { cancelled: true };
  })
);

export const forgetLive = implement(forget, (input) =>
  Effect.gen(function* forgetting() {
    yield* fromConnect;
    const forgotten = yield* forgetAccount(input);
    yield* note({ forgotten });
    return { forgotten };
  })
);
