// Signing a network account in through its bridge, step by step, for connect alone
// (`connect/worker-steps`): the bridge's provisioning API runs the login and keeps its session in
// its own database; this worker turns each of the bridge's steps into one connect draws
// (sign-in-show.ts). A QR code by default; a pairing code when the person asks for one
// (`use: "code"`), which asks for their phone number first. A step that shows a code waits at the
// bridge in the background, so connect can ask again for what is shown now while the person scans
// it. A sign-in that ends without done (refused by the bridge, a step connect cannot draw, a field
// the network's module refuses) stops its login at the bridge first and is forgotten: a later step
// of it answers that it ended, and reaches the bridge no more. A network keeps as many accounts as
// connect names, each its own login, except while some of its chats name no account: a second login
// is then refused, at the first step and again at done (receivers.ts). A live login is never
// replaced: a name whose login is live is refused before any login starts, and a login another
// name already keeps is refused at done and left as it is, never logged out, since it is the same
// login (whose session the bridge has by then replaced with the new sign-in's, which the refusal
// says).
//
// A network that signs in in a browser (X) has its cookies step handed over at web-sessions
// (sign-in-browser.ts): connect's page opens the tab in iii's Browser panel and asks again until
// the tab's cookies reached the bridge; the bridge's next step (X's PIN) is then asked as any other.
// Where a sign-in from the person's own browser waits in iii's secrets (sign-in-waiting.ts), it
// goes to the bridge instead, and no tab opens.
import { randomUUID } from "node:crypto";

import { fromConnect, StepUnavailable } from "connect/worker-steps";
import { Cause, Deferred, Effect, Exit, Fiber, Option, Result } from "effect";
import { asUnit, implement } from "iii-effect";

import {
  flowsOf,
  loginsOf,
  startLogin,
  stepAfter,
  submitStep,
} from "./bridges.ts";
import type { Step } from "./bridges.ts";
import { cancel, forget, step } from "./contracts.ts";
import type { Bridge } from "./environment.ts";
import { shownConnected, shownNothing } from "./health.ts";
import { Machine, provisioning } from "./machine.ts";
import { networkOf, serviceIdOf } from "./networks/index.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";
import {
  endedAs,
  handOverNow,
  handOverOver,
  planFor,
  startHandOver,
  inUse,
  notingReached,
} from "./sign-in-browser.ts";
import type { HandOverNext } from "./sign-in-browser.ts";
import {
  abandoning,
  answersFirst,
  keepFinished,
  letGo,
  lettingGoFirst,
  momentFor,
  prune,
  remember,
  settleOwn,
  signInFor,
  underLock,
} from "./sign-in-registry.ts";
import { answersFor, refused, shownFor } from "./sign-in-show.ts";
import type { Answer, Failed, SignIn } from "./sign-in-show.ts";
import {
  forgetAccount,
  keptLogins,
  keptSignInOf,
  recordAtStart,
  sharesRooms,
} from "./sign-in-state.ts";
import { noteUnconfirmed, unconfirmedAt } from "./sign-in-unconfirmed.ts";
import { answersFrom, dropUnasked, waitingFor } from "./sign-in-waiting.ts";
import type { Waiting } from "./sign-in-waiting.ts";
import {
  ENDS,
  ownRefusal,
  refusedWith,
  NOT_KEPT,
  notKept,
} from "./sign-in-words.ts";

/** How long a background wait at the bridge may hold its request. */
const WAIT_SECONDS = 120;
/** How long submitting answers waits for the bridge's next step. */
const SUBMIT_SECONDS = 45;
const ENDED = ENDS.ended();
/** What the bridge answers a login that timed out or was stopped. */
const GONE = 410;
/** What it answers for an account that is locked or has to be checked at the network first. */
const REFUSED = 403;
/**
 * Ends a sign-in without done: its login stops at the bridge first, then it is forgotten, so no
 * later step reaches the bridge again. A bridge that cannot be told is said, and the sign-in ends
 * anyway: the bridge gives up on a login nobody finishes.
 */
const end = (id: string, sign: SignIn, why: string) =>
  Effect.gen(function* endingSignIn() {
    yield* abandoning(
      id,
      sign,
      letGo(sign).pipe(
        Effect.catchTag("StepUnavailable", () =>
          Effect.logWarning(
            "A sign-in ended and its login could not be stopped at the bridge"
          )
        )
      )
    );
    yield* note({ ended: true, network: sign.bridge?.network });
    return refused(why);
  });

/** Who a login is, as the network names it; its id while the bridge does not say. */
const nameAt = (bridge: Bridge, login: string) =>
  loginsOf(bridge).pipe(
    // Swallowed on purpose: the login is there all the same, known by its id.
    Effect.orElseSucceed(() => []),
    Effect.map((logins) => {
      const identity = logins.find((each) => each.id === login) ?? {
        id: login,
      };
      const name = networkOf(bridge.network).nameOf(identity);
      return name === undefined || name === "" ? login : name;
    })
  );

/**
 * What becomes of a login that a sign-in from the person's own browser made: another account under
 * a name that has one is refused; one no name here keeps waits for the person to say that it is
 * theirs (sign-in-unconfirmed.ts). None for one kept already, which goes on as any other.
 */
const ofOwnBrowser = (sign: SignIn, bridge: Bridge, login: string) =>
  Effect.gen(function* whose() {
    const { network } = bridge;
    const { account, service } = sign;
    if (Option.isSome(sign.atStart)) {
      if (sign.atStart.value.login === login) {
        return;
      }
      yield* note({ not_kept: "another_account" });
      sign.made.add(login);
      yield* settleOwn(sign, bridge);
      return refused(ENDS.history(networkOf(network).label));
    }
    if ((yield* keptLogins).has(`${network}/${login}`)) {
      return;
    }
    const name = yield* nameAt(bridge, login);
    yield* noteUnconfirmed({ account, login, name, network, service });
    yield* note({ unconfirmed: true });
    return { whose: { name: name.slice(0, 200) } } satisfies Answer;
  });

/** Keeps a finished login for its name, or ends it by its id when it is not kept. */
const finished = (id: string, sign: SignIn, bridge: Bridge, login: string) =>
  abandoning(
    id,
    sign,
    Effect.gen(function* keepingIt() {
      if (sign.own !== undefined) {
        const brought = yield* ofOwnBrowser(sign, bridge, login);
        if (brought !== undefined) {
          return brought;
        }
      }
      const kept = yield* keepFinished(sign, bridge, login);
      if (!kept.kept) {
        yield* note({ not_kept: kept.why });
        const network = networkOf(bridge.network);
        if (kept.why === "same_login") {
          // The other name's login goes on with this very session.
          yield* inUse(sign);
          return refused(notKept(network, kept));
        }
        // A login is finished only where the one kept may be signed in again: another came of it.
        return refused(notKept(network, kept));
      }
      yield* note({ replaced: kept.replaced });
      yield* inUse(sign);
      // Connect shows the account connected once it takes this done: a later death is told at once.
      yield* shownConnected(bridge, sign.service, sign.account);
      sign.made.delete(login);
      yield* settleOwn(sign, bridge);
      const shown = yield* nameAt(bridge, login);
      return {
        done: { id: login.slice(0, 200), name: shown.slice(0, 200) },
      } satisfies Answer;
    })
  );

/**
 * A cookies step of a network that signs in in a browser: the hand-over web-sessions opens, whose
 * tab connect's page shows; or the end of the sign-in, in plain words, when the step asks what a
 * hand-over cannot do or the tab does not open.
 */
const inBrowser = (id: string, sign: SignIn, bridge: Bridge, next: Step) =>
  Effect.gen(function* handingOver() {
    const network = networkOf(bridge.network);
    const { user } = yield* Machine;
    sign.step = next;
    sign.fields = new Map();
    const plan = planFor(next, network, bridge, user);
    if ("end" in plan) {
      // The field the network asked for that a tab cannot give, for whoever reads the wide event.
      yield* note({ missing_field: plan.field });
      return yield* end(id, sign, plan.end);
    }
    const opened = yield* startHandOver(id, sign, plan.start, network);
    if ("end" in opened) {
      return yield* end(id, sign, opened.end);
    }
    yield* note({ hand_over: "started" });
    sign.shown = { browser: { tab: opened.tab }, sign_in_id: id };
    return sign.shown;
  });

/**
 * The cookies of a sign-in the person already has, submitted to the bridge in place of a tab: what
 * the bridge went on to, or the end of the sign-in. Nothing here says what they are.
 */
const withOwn = (
  id: string,
  sign: SignIn,
  bridge: Bridge,
  asked: Step,
  { mark, value }: Extract<Waiting, { kind: "held" }>
) =>
  Effect.gen(function* takingOver() {
    const { label } = networkOf(bridge.network);
    // From here on it goes with the sign-in, however that ends (abandoning).
    sign.own = { mark };
    const answers = answersFrom(asked, value);
    if (answers === undefined) {
      yield* note({ waiting_sign_in: "incomplete" });
      return { ended: yield* end(id, sign, ENDS.ownIncomplete(label)) };
    }
    const { user } = yield* Machine;
    const where = yield* provisioning(bridge);
    const sent = yield* submitStep(
      bridge,
      { user, where },
      asked,
      answers,
      SUBMIT_SECONDS
    ).pipe(Effect.result);
    if (Result.isFailure(sent)) {
      const { failure } = sent;
      const status = "status" in failure ? failure.status : undefined;
      const { why } = ownRefusal(
        label,
        status,
        "errcode" in failure ? failure.errcode : undefined
      );
      yield* note({
        refused_status: status ?? "none",
        waiting_sign_in: "refused",
      });
      return { ended: yield* end(id, sign, why) };
    }
    if (sent.success.type === "cookies") {
      // The network's sign-in page again: it did not go on with these cookies. Another page is a
      // check X wants the person to do there first (v0.2612.0's account_access, login.go L786).
      const again = sent.success.step_id === asked.step_id;
      yield* note({ waiting_sign_in: again ? "asked_again" : "check_first" });
      const why = again ? ENDS.ownRefused(label) : refusedWith(label, REFUSED);
      return { ended: yield* end(id, sign, why) };
    }
    yield* note({ waiting_sign_in: "taken" });
    return { next: sent.success };
  });

/** The bridge's answer to a step: the next one drawn, done, or the end of the sign-in. */
const answerFor = (id: string, sign: SignIn, answered: Step) =>
  Effect.gen(function* answering() {
    const { bridge } = sign;
    if (bridge === undefined) {
      return yield* end(id, sign, ENDED);
    }
    let next = answered;
    if (
      next.type === "cookies" &&
      networkOf(bridge.network).browserSignIn !== undefined
    ) {
      // Only the login's first step. A later one is about the session a tab already gave the
      // bridge, or its sign-in page again after one; what waits is kept for the next sign-in.
      const waiting: Waiting =
        sign.step === undefined
          ? yield* waitingFor(bridge.network)
          : { kind: "none" };
      if (waiting.kind === "none") {
        return yield* inBrowser(id, sign, bridge, next);
      }
      sign.step = next;
      sign.fields = new Map();
      const { label } = networkOf(bridge.network);
      if (waiting.kind === "forbidden") {
        return yield* end(id, sign, ENDS.setup(label));
      }
      if (waiting.kind === "unread") {
        return yield* end(id, sign, ENDS.ownUnread(label));
      }
      const own = yield* withOwn(id, sign, bridge, next, waiting);
      if ("ended" in own) {
        return own.ended;
      }
      ({ next } = own);
    }
    if (next.type !== "complete") {
      const shown = shownFor(id, sign, next, networkOf(bridge.network));
      return "answer" in shown ? shown.answer : yield* end(id, sign, shown.end);
    }
    const login = next.complete?.user_login_id;
    return login === undefined
      ? yield* end(id, sign, ENDS.whichAccount(networkOf(bridge.network).label))
      : yield* finished(id, sign, bridge, login);
  });

// mautrix-whatsapp v0.2611.0 pkg/connector/login.go:72-86,223-233 and errors.go:140-155.
const pairingErrors = new Map([
  ["M_LIMIT_EXCEEDED", ENDS.pairingLimited],
  ["FI.MAU.WHATSAPP.RATE_LIMITED", ENDS.pairingLimited],
  ["FI.MAU.WHATSAPP.PHONE_NUMBER_TOO_SHORT", ENDS.shortNumber],
  ["FI.MAU.WHATSAPP.PHONE_NUMBER_NOT_INTERNATIONAL", ENDS.internationalNumber],
]);

const pairingRefusal = (
  status: number | undefined,
  code: string | undefined,
  submitted: Step | undefined
) => {
  if (
    status === 403 &&
    code === "M_FORBIDDEN" &&
    submitted?.step_id === "fi.mau.whatsapp.login.phone"
  ) {
    return ENDS.pairingDenied();
  }
  return status === 400 && code !== undefined
    ? pairingErrors.get(code)?.()
    : undefined;
};

/** Direct requests can fail before the network even sees the sign-in. */
const directRefusal = (
  network: string,
  failure: Extract<Failed, { _tag: "Refused" }>,
  submitted: Step | undefined
) => {
  const { label, refusals } = networkOf(network);
  const { errcode: code } = failure;
  const adviceForCode = code === undefined ? undefined : refusals?.get(code);
  if (adviceForCode !== undefined) {
    return adviceForCode(label);
  }
  if (network === "whatsapp") {
    const advice = pairingRefusal(failure.status, code, submitted);
    if (advice !== undefined) {
      return advice;
    }
  }
  if (failure.status === 403 && code === "FI.MAU.BRIDGE.TOO_MANY_LOGINS") {
    return ENDS.loginLimit(label);
  }
  if (
    failure.status === 401 ||
    (failure.status === 403 && code === "M_FORBIDDEN")
  ) {
    return ENDS.setup(label);
  }
  if (network === "twitter" && code !== undefined) {
    switch (code) {
      case "FI.MAU.TWITTER.JUICEBOX_LOCKED": {
        return ENDS.chatLocked();
      }
      case "FI.MAU.TWITTER.JUICEBOX_NOT_REGISTERED": {
        return ENDS.setPin();
      }
      case "FI.MAU.TWITTER.JUICEBOX_INVALID_AUTH": {
        return ENDS.checkPin();
      }
      case "FI.MAU.TWITTER.JUICEBOX_UPGRADE_REQUIRED": {
        return ENDS.upgrade();
      }
      default: {
        break;
      }
    }
  }
  return failure.status === GONE
    ? ENDS.goneBefore(label)
    : ENDS.declined(label);
};

/** What a failure at the bridge answers: unreachable is StepUnavailable, a refusal ends the sign-in. */
const answerToFailure =
  (id: string, sign: SignIn, submitted?: Step) =>
  (failure: Failed | StepUnavailable) => {
    // The bridge's own words may name a login or a phone: only how it answered goes on.
    if (failure._tag === "BackendUnavailable") {
      return Effect.fail(
        new StepUnavailable({ reason: "the bridge did not answer; try again" })
      );
    }
    if (failure._tag === "Refused") {
      const network = sign.bridge?.network ?? "";
      // How the network answered goes on the wide event; the person reads what it means.
      return note({ refused_status: failure.status ?? "none" }).pipe(
        Effect.andThen(
          end(id, sign, directRefusal(network, failure, submitted))
        )
      );
    }
    return Effect.fail(failure);
  };

/** A step with what a failure at the bridge answers in its place. */
const settled =
  (id: string, sign: SignIn, submitted?: Step) =>
  <A, R>(effect: Effect.Effect<A, Failed | StepUnavailable, R>) =>
    effect.pipe(Effect.catch(answerToFailure(id, sign, submitted)));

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
        code ? ENDS.noCode(network.label) : ENDS.noWay(network.label)
      );
    }
    const first = yield* startLogin(bridge, flow);
    return yield* answerFor(id, sign, first);
  }).pipe(settled(id, sign));

/**
 * Submits a step in the background, as what the sign-in has on its way at the bridge. It notes a
 * login the bridge finished itself, before anything reads its answer: the request can be cut short,
 * the noting cannot, so a sign-in let go of right after the bridge answered still holds the login's
 * id and ends it.
 */
const onItsWay = (
  sign: SignIn,
  bridge: Bridge,
  current: Step,
  answers: Readonly<Record<string, string>>,
  seconds: number
) =>
  Effect.gen(function* submittingBehind() {
    const { user } = yield* Machine;
    const where = yield* provisioning(bridge);
    const sent = Effect.runFork(
      Effect.uninterruptibleMask((restore) =>
        restore(
          submitStep(bridge, { user, where }, current, answers, seconds)
        ).pipe(
          Effect.tap((answer) =>
            Effect.sync(() => {
              const login = answer.complete?.user_login_id;
              if (answer.type === "complete" && login !== undefined) {
                sign.made.add(login);
              }
            })
          )
        )
      )
    );
    sign.waiting = sent;
    return sent;
  });

/** Waits at the bridge, in the background, for what a shown code leads to; what is shown meanwhile. */
const waitFor = (id: string, sign: SignIn, bridge: Bridge, current: Step) =>
  Effect.gen(function* waiting() {
    const { stepWaitSeconds } = yield* settings.get;
    const awaited =
      sign.waiting ??
      (yield* onItsWay(sign, bridge, current, {}, WAIT_SECONDS));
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
      ? yield* end(
          id,
          sign,
          ENDS.stoppedWaiting(networkOf(bridge.network).label)
        )
      : yield* Effect.fail(failure.value);
  }).pipe(settled(id, sign));

/**
 * Completion deletes the process (mautrix-go v0.31.0 provisioninglogin.go:552-560).
 * Only a live step such as X's PIN can be read again by transaction id.
 */
const wentOn = (
  id: string,
  sign: SignIn,
  bridge: Bridge,
  submitted: Step,
  next: HandOverNext | undefined
) =>
  Effect.gen(function* goingOn() {
    const { label } = networkOf(bridge.network);
    const { txn_id } = submitted;
    if (next?.type === "complete") {
      yield* handOverOver(sign);
      return next.user_login_id === undefined
        ? yield* end(id, sign, ENDS.whichAccount(label))
        : yield* finished(id, sign, bridge, next.user_login_id);
    }
    if (next === undefined || txn_id === undefined) {
      yield* handOverOver(sign);
      return yield* end(id, sign, ENDS.noNext(label));
    }
    const { user } = yield* Machine;
    const where = yield* provisioning(bridge);
    const after = yield* stepAfter(
      bridge,
      { user, where },
      { ...submitted, txn_id }
    );
    yield* handOverOver(sign);
    if (
      after.type !== next.type ||
      (next.step_id !== undefined && after.step_id !== next.step_id)
    ) {
      yield* note({ went_on: "unexpected" });
      return yield* end(id, sign, ENDS.unexpected(label));
    }
    return yield* answerFor(id, sign, after);
  });

/**
 * A cookies step handed over to web-sessions, asked again: the same tab while the person signs in,
 * what the bridge went on to once the cookies reached it, or the end of the sign-in (the login
 * stopped at the bridge) when the tab was refused, stopped, closed or ran out of time, or when
 * web-sessions no longer holds the hand-over (it restarted). How it ended (the state, the status
 * and any error code) goes on the wide event; the person reads what it means.
 */
const fromBrowser = (id: string, sign: SignIn, bridge: Bridge, current: Step) =>
  Effect.gen(function* readingBrowser() {
    const { handOver } = sign;
    if (handOver === undefined) {
      return yield* end(id, sign, ENDED);
    }
    const { label } = networkOf(bridge.network);
    const now = yield* handOverNow(handOver.id);
    if ("unanswered" in now) {
      return yield* Effect.fail(
        new StepUnavailable({
          reason: "web-sessions did not answer; try again",
        })
      );
    }
    if ("gone" in now) {
      yield* note({ hand_over: "gone" });
      yield* handOverOver(sign);
      return yield* end(id, sign, ENDS.tabLost(label));
    }
    const { status } = now;
    yield* note({
      hand_over: status.state,
      hand_over_errcode: status.errcode,
      hand_over_status: status.status,
    });
    if (status.state === "waiting") {
      return sign.shown ?? (yield* end(id, sign, ENDED));
    }
    yield* notingReached(sign, handOver, status);
    if (status.state !== "submitted") {
      yield* handOverOver(sign);
      return yield* end(id, sign, endedAs(label, status));
    }
    return yield* wentOn(id, sign, bridge, current, status.next);
  }).pipe(settled(id, sign));

/** Submits the answers to the fields asked, and what came of it. */
const submitted = (
  id: string,
  sign: SignIn,
  bridge: Bridge,
  current: Step,
  answers: Readonly<Record<string, string>>
) =>
  Effect.gen(function* submitting() {
    const sent = yield* onItsWay(
      sign,
      bridge,
      current,
      answers,
      SUBMIT_SECONDS
    );
    const next = yield* Fiber.await(sent);
    if (sign.waiting !== sent) {
      // Stopped while the answer was on its way: whoever stopped it ends what came of it.
      return refused(ENDED);
    }
    sign.waiting = undefined;
    return yield* answerFor(id, sign, yield* next);
  }).pipe(settled(id, sign, current));

/**
 * Submits the answers to the fields asked; while one is missing or no choice, asks again. Sent
 * twice at once (the page tried again while the first was on its way), the bridge gets the first,
 * and both are answered with what came of it.
 */
const submit = (
  id: string,
  sign: SignIn,
  bridge: Bridge,
  current: Step,
  given: Readonly<Record<string, string>>
) =>
  Effect.gen(function* sending() {
    if (sign.answering !== undefined) {
      return yield* Deferred.await(sign.answering);
    }
    const answers = answersFor(sign, given);
    if (answers === undefined) {
      return (
        sign.shown ??
        (yield* answerFor(id, sign, current).pipe(settled(id, sign, current)))
      );
    }
    const answering = yield* Deferred.make<Answer, StepUnavailable>();
    sign.answering = answering;
    return yield* submitted(id, sign, bridge, current, answers).pipe(
      Effect.onExit((exit) => {
        delete sign.answering;
        return Deferred.done(answering, exit);
      })
    );
  });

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
      return refused(ENDS.noNetwork());
    }
    if (!(yield* lettingGoFirst(bridge))) {
      yield* note({ waits_for: "cancelled_sign_in" });
      return yield* new StepUnavailable({
        reason: "the sign-in before this one is still being stopped; try again",
      });
    }
    // One that waits for the person's yes is asked about again: no other starts beside it.
    const waits = yield* unconfirmedAt(row);
    if (waits !== undefined) {
      yield* note({ unconfirmed: true });
      // One brought meanwhile would otherwise be used, unasked, by whatever sign-in comes next.
      if (networkOf(bridge.network).browserSignIn !== undefined) {
        yield* dropUnasked(bridge.network);
      }
      return { whose: { name: waits.name.slice(0, 200) } };
    }
    // A live login is never replaced: refused before any login starts at the bridge or anything
    // is written.
    const network = networkOf(bridge.network);
    const atStart = yield* recordAtStart(row);
    const signIn = yield* keptSignInOf(bridge, row);
    if (signIn !== "needed") {
      const why = signIn === "held" ? "held" : "live";
      yield* note({ not_kept: why });
      return refused(NOT_KEPT[why](network));
    }
    // A second login while some chats name none: the bridge could send from it into them.
    const mine = Option.match(atStart, {
      onNone: () => [],
      onSome: (kept) => [kept.login],
    });
    if (yield* sharesRooms(bridge, mine)) {
      yield* note({ not_kept: "not_split" });
      return refused(NOT_KEPT.not_split(network));
    }
    const sign: SignIn = {
      account: row.account,
      atStart,
      bridge,
      codes: 0,
      fields: new Map(),
      made: new Set(),
      service: row.service,
      shown: undefined,
      startedAt: Date.now(),
      step: undefined,
      waiting: undefined,
    };
    yield* remember(id, sign, bridge);
    return yield* begin(id, sign, bridge, wantsCode);
  });

export const stepLive = implement(step, (input) =>
  Effect.gen(function* stepping() {
    yield* fromConnect;
    yield* prune(Date.now());
    const given = input.input ?? {};
    const wantsCode = given.use === "code";
    if (input.sign_in_id === undefined) {
      yield* note({ asks_code: wantsCode, known: false });
      return yield* started(randomUUID().replaceAll("-", ""), input, wantsCode);
    }
    const id = input.sign_in_id;
    const sign = signInFor(id);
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
      // A code in place of the QR: the QR's login stops (one scanned meanwhile is ended), and one
      // by phone number starts. The wait is let go of first, so a step still waiting on it sees so.
      yield* letGo(sign, momentFor(sign));
      // Cancelled meanwhile: nothing begins for it.
      return signInFor(id) === sign
        ? yield* begin(id, sign, bridge, true)
        : refused(ENDED);
    }
    if (current.type === "user_input") {
      return yield* submit(id, sign, bridge, current, given);
    }
    return current.type === "cookies"
      ? yield* fromBrowser(id, sign, bridge, current)
      : yield* waitFor(id, sign, bridge, current);
  })
);

export const cancelLive = implement(cancel, (input) =>
  Effect.gen(function* cancelling() {
    yield* fromConnect;
    const sign = signInFor(input.sign_in_id);
    if (
      sign === undefined ||
      sign.account !== input.account ||
      sign.service !== input.service
    ) {
      return { cancelled: false };
    }
    const stopping = abandoning(input.sign_in_id, sign, letGo(sign));
    const onTheWay = sign.waiting !== undefined || sign.lettingGo !== undefined;
    // The person does not wait for what is on its way: it is answered for and ended behind this.
    // Started at once, so that no later step of the sign-in finds it still going on.
    yield* onTheWay && answersFirst(sign) > 0
      ? stopping.pipe(
          Effect.catchTag("StepUnavailable", () =>
            Effect.logWarning(
              "A cancelled sign-in could not be stopped at the bridge"
            )
          ),
          // This call's own wide event is out by the time it ends.
          asUnit("messages-bridges::sign-in::ending", {
            network: sign.bridge?.network,
          }),
          Effect.forkDetach({ startImmediately: true })
        )
      : stopping;
    yield* note({ network: sign.bridge?.network });
    return { cancelled: true };
  })
);

export const forgetLive = implement(forget, (input) =>
  Effect.gen(function* forgetting() {
    yield* fromConnect;
    // Whatever the logout answers, what connect was told of the account starts afresh.
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, input.service);
    // Under the bridge's lock, as every keep: two names forgotten at once each see the other's
    // record go, so the second to run ends a login the first left to it.
    const dropping = forgetAccount(input);
    const forgotten = yield* (
      bridge === undefined ? dropping : underLock(bridge, dropping)
    ).pipe(
      Effect.ensuring(
        bridge === undefined
          ? Effect.void
          : shownNothing(bridge, input.service, input.account)
      )
    );
    yield* note({ forgotten });
    return { forgotten };
  })
);
