// Signing a network account in through its bridge, step by step, for connect alone
// (`connect/worker-steps`): the bridge's provisioning API runs the login and keeps its session in
// its own database; this worker turns each of the bridge's steps into one connect draws
// (sign-in-show.ts). A QR code by default; a pairing code when the person asks for one
// (`use: "code"`), which asks for their phone number first. A step that shows a code waits at the
// bridge in the background, so connect can ask again for what is shown now while the person scans
// it. A sign-in that ends without done (refused by the bridge, a step connect cannot draw, a field
// the network's module refuses) stops its login at the bridge first and is forgotten: a later step
// of it answers that it ended, and reaches the bridge no more. A live login is never replaced: a
// second account of a network, or a name whose login is live, is refused before any login starts.
//
// A network that signs in in a browser (X) has its cookies step handed over at web-sessions
// (sign-in-browser.ts): connect's page opens the tab in iii's Browser panel and asks again until
// the tab's cookies reached the bridge; the bridge's next step (X's PIN) is then asked as any other.
//
// A login a sign-in started and then abandoned (cancelled, a code asked for in place of the QR,
// nobody finishing it in time, a keep that fails or is refused) is ended by its id in the same
// flow that abandons it: the id the completed step or the background wait holds, in memory. A
// sign-in stays in memory, as ending, until that flow has settled. Every such logout attempt and
// every keep runs under its bridge's lock, and a logout goes ahead only while no other sign-in is
// at that bridge at all and no name keeps the login, read again at that moment. A logout the
// bridge does not answer is tried again a few times; a login not logged out is left and found
// (sweep.ts), never silently gone. Nothing of a sign-in is kept in iii's state, so
// a worker that stops mid-sign-in leaves its login found too. One messages-bridges runs per engine,
// since these sign-ins live in its memory. What a person types goes into one request
// to the bridge and nowhere else: never a log, a wide event or the state.
import { randomUUID } from "node:crypto";

import { fromConnect, StepUnavailable } from "connect/worker-steps";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schedule,
  Semaphore,
} from "effect";
import { implement } from "iii-effect";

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
import { reportHealth, shownConnected, shownNothing } from "./health.ts";
import { Machine, provisioning } from "./machine.ts";
import { networkOf, serviceIdOf } from "./networks/index.ts";
import { settings } from "./settings.ts";
import { note } from "./shared.ts";
import {
  endedAs,
  handOverNow,
  handOverOver,
  LET_GO_SECONDS,
  letGoOfHandOver,
  planFor,
  startHandOver,
} from "./sign-in-browser.ts";
import type { HandOverNext } from "./sign-in-browser.ts";
import { keptHandOvers, stepOf } from "./sign-in-hand-overs.ts";
import { answersFor, refused, shownFor } from "./sign-in-show.ts";
import type { Answer, Failed, SignIn } from "./sign-in-show.ts";
import {
  anotherAccountKept,
  forgetAccount,
  keepAccount,
  liveLoginOf,
  logOutUnkept,
  recordAtStart,
  stopProcess,
} from "./sign-in-state.ts";
import { ENDS, refusedWith } from "./sign-in-words.ts";
import { sweepOnce } from "./sweep.ts";
import type { InMemory } from "./sweep.ts";

/** How long a sign-in nobody finishes is kept: the bridge gives up on its login after 30 minutes. */
const KEPT_MS = 30 * 60 * 1000;
/** How long a background wait at the bridge may hold its request. */
const WAIT_SECONDS = 120;
/** How long submitting answers waits for the bridge's next step. */
const SUBMIT_SECONDS = 45;
/** How many more times a logout the bridge did not answer is tried within the flow. */
const LOGOUT_RETRIES = 2;
/** The wait before each of those tries. */
const LOGOUT_RETRY_WAIT = "500 millis";
const ENDED = ENDS.ended();
/** What the bridge answers a login that timed out or was stopped. */
const GONE = 410;
/** Why a sign-in does not start, or a finished one is not kept, in the network's name. */
const NOT_KEPT: Record<
  "another_account" | "changed" | "live",
  (label: string) => string
> = {
  // Connect's sentence for a network that keeps one account, whose login needs a sign-in: who the
  // kept account is shows on its row, which this worker cannot say without asking the bridge.
  another_account: ENDS.anotherAccount,
  changed: ENDS.changed,
  live: ENDS.live,
};

/** Sign-ins in progress, by id. */
const signIns = new Map<string, SignIn>();
/** Sign-ins abandoned or finished whose flow is still ending their logins, by id. */
const ending = new Map<string, SignIn>();
/** Logins whose keep is in progress (`<network>/<login>`), with the sign-in keeping each. */
const keeping = new Map<string, SignIn>();

const inMemory = () => [...signIns.values(), ...ending.values()];

/** The sign-ins held in memory now, in progress or ending: for a test to read what each keeps. */
export const signInsHeld = (): readonly SignIn[] => inMemory();

const atBridge = (bridge: Bridge | undefined, other: Bridge) =>
  bridge?.network === other.network && bridge.url === other.url;

/** One lock per bridge: every in-flow logout attempt and every keep there runs under it. */
const locks = new Map<string, Semaphore.Semaphore>();
const underLock = <A, E, R>(bridge: Bridge, effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const key = `${bridge.network} ${bridge.url}`;
    const lock = locks.get(key) ?? Semaphore.makeUnsafe(1);
    locks.set(key, lock);
    return lock.withPermits(1)(effect);
  });

/**
 * Whether any sign-in other than `sign` is at the bridge: running, ending, keeping, or with a
 * wait or a submit outstanding, which all belong to a sign-in held in memory.
 */
const othersAt = (sign: SignIn, bridge: Bridge) =>
  inMemory().some((other) => other !== sign && atBridge(other.bridge, bridge));

/** What the sign-ins in memory hold, for what the sweep lists as found and the claims it lets go. */
export const heldInMemory: InMemory = {
  holds: (bridge, login) =>
    keeping.has(`${bridge.network}/${login}`) ||
    inMemory().some(
      (each) => atBridge(each.bridge, bridge) && each.made.has(login)
    ),
  keepingIn: (service) =>
    [...keeping.keys()].some(
      (each) => serviceIdOf(each.slice(0, each.indexOf("/"))) === service
    ),
};

/**
 * Ends a login this sign-in made, by its id. Each attempt runs under the bridge's lock, and logs
 * out only while no other sign-in is at the bridge at all and no name keeps the login, read again
 * at that moment: the same phone signing in again comes back under the same id, and a login left
 * is safer than one ended under another sign-in. A logout the bridge does not answer is tried
 * LOGOUT_RETRIES more times. A login not logged out is left at the bridge, found and listed, and
 * this says so. Either way the sign-in no longer holds it.
 */
const endOwn = (sign: SignIn, bridge: Bridge, login: string) =>
  Effect.gen(function* endingOwn() {
    const attempt = underLock(
      bridge,
      Effect.suspend(() =>
        othersAt(sign, bridge)
          ? Effect.succeed(false)
          : logOutUnkept(bridge, { login, network: bridge.network }, 0).pipe(
              Effect.as(true)
            )
      )
    );
    const ended = yield* attempt.pipe(
      Effect.retry({
        schedule: Schedule.spaced(LOGOUT_RETRY_WAIT),
        times: LOGOUT_RETRIES,
      }),
      // Swallowed on purpose: a login not logged out is said just below, and listed as found.
      Effect.catchTag("StepUnavailable", () => Effect.succeed(false))
    );
    if (!ended) {
      yield* Effect.logWarning(
        "A login a sign-in made was not logged out (another sign-in is at the bridge, or the bridge did not answer); it is left there, listed as found"
      );
    }
    sign.made.delete(login);
  });

/** Ends every login the sign-in made by its id (endOwn). */
const settleOwn = (sign: SignIn, bridge: Bridge) =>
  Effect.gen(function* settling() {
    for (const login of sign.made) {
      yield* endOwn(sign, bridge, login);
    }
  });

/**
 * Runs the flow that abandons or finishes a sign-in with the sign-in moved from in progress to
 * ending, so it stays visible in memory until the flow has settled.
 */
const abandoning = <A, E, R>(
  id: string,
  sign: SignIn,
  flow: Effect.Effect<A, E, R>
) =>
  Effect.suspend(() => {
    signIns.delete(id);
    ending.set(id, sign);
    return flow.pipe(Effect.ensuring(Effect.sync(() => ending.delete(id))));
  });

/**
 * Lets go of what a sign-in has going at the bridge: its browser sign-in at web-sessions, its login
 * process, then its background wait. The browser sign-in is cancelled first, which closes its tab,
 * or awaited when its cookies are already on their way (a login the bridge finished with them is
 * then held, and ended by its id below). The process is stopped next, which answers a wait the bridge still holds; the wait is then
 * awaited, not cut short, so a login the bridge finished just before (scanned as the person
 * switched to a code, cancelled, or closed the page) is seen with its id. A wait the bridge does
 * not answer within LET_GO_SECONDS is interrupted. Every login the sign-in made is then ended by
 * its id (endOwn). A login the bridge finished without this worker seeing its id is found.
 */
const letGo = (sign: SignIn) =>
  Effect.gen(function* lettingGo() {
    const { bridge, waiting } = sign;
    sign.waiting = undefined;
    yield* letGoOfHandOver(sign);
    const stopped = yield* Effect.result(
      bridge !== undefined && sign.step !== undefined
        ? stopProcess(bridge, sign.step.login_id)
        : Effect.succeed(true)
    );
    if (waiting !== undefined) {
      const answered = yield* Fiber.await(waiting).pipe(
        Effect.timeoutOption(`${LET_GO_SECONDS} seconds`)
      );
      if (Option.isNone(answered)) {
        yield* Fiber.interrupt(waiting);
      }
    }
    if (bridge !== undefined) {
      yield* settleOwn(sign, bridge);
    }
    if (stopped._tag === "Failure") {
      return yield* Effect.fail(stopped.failure);
    }
  });

/**
 * Lets go of the browser sign-ins a worker that stopped mid-sign-in left, each kept in iii's state
 * (sign-in-hand-overs.ts) whose sign-in is not in memory: as the sign-in itself would have been let
 * go of (letGo), so its hand-over is cancelled at web-sessions, closing its tab before it can send
 * cookies to a login nobody holds; the bridge's login process is stopped; and a login it finished
 * meanwhile is ended by its id under the same rules (endOwn), never one a name keeps. One
 * web-sessions did not answer for stays kept, and is let go of on the next sweep.
 */
export const letGoOfLeft = Effect.gen(function* lettingGoOfLeft() {
  const left = yield* keptHandOvers;
  const { bridges } = yield* Machine;
  for (const held of left) {
    if (signIns.has(held.sign_in) || ending.has(held.sign_in)) {
      continue;
    }
    const sign: SignIn = {
      account: "",
      atStart: Option.none(),
      bridge: bridges.find((each) => each.network === held.network),
      codes: 0,
      fields: new Map(),
      handOver: { id: held.hand_over, signIn: held.sign_in },
      made: new Set(),
      service: serviceIdOf(held.network),
      shown: undefined,
      startedAt: Date.now(),
      step: stepOf(held),
      waiting: undefined,
    };
    yield* abandoning(
      held.sign_in,
      sign,
      letGo(sign).pipe(
        Effect.catchTag("StepUnavailable", () =>
          Effect.logWarning(
            "A browser sign-in left by a restart could not be stopped at the bridge"
          )
        )
      )
    );
  }
});

/** Lets go of the sign-ins nobody finished in time, ending what they made by its id. */
const prune = (now: number) =>
  Effect.gen(function* pruning() {
    for (const [id, each] of signIns) {
      if (now - each.startedAt > KEPT_MS) {
        yield* abandoning(
          id,
          each,
          letGo(each).pipe(
            Effect.catchTag("StepUnavailable", () =>
              Effect.logWarning(
                "A sign-in nobody finished could not be stopped at the bridge"
              )
            )
          )
        );
      }
    }
  });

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

/** Keeps a finished login for its name, or ends it by its id when it is not kept. */
const finished = (id: string, sign: SignIn, bridge: Bridge, login: string) =>
  abandoning(
    id,
    sign,
    Effect.gen(function* keepingIt() {
      sign.made.add(login);
      const held = `${bridge.network}/${login}`;
      keeping.set(held, sign);
      const kept = yield* underLock(
        bridge,
        keepAccount(
          bridge,
          sign,
          { login, network: bridge.network },
          sign.atStart,
          () => !othersAt(sign, bridge)
        )
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (keeping.get(held) === sign) {
              keeping.delete(held);
            }
          })
        ),
        Effect.tapError(() => settleOwn(sign, bridge))
      );
      if (!kept.kept) {
        yield* settleOwn(sign, bridge);
        yield* note({ not_kept: kept.why });
        return refused(NOT_KEPT[kept.why](networkOf(bridge.network).label));
      }
      yield* note({ replaced: kept.replaced });
      // Connect shows the account connected once it takes this done: a later death is told at once.
      yield* shownConnected(bridge, sign.service, sign.account);
      // Kept: that login is the name's now; any other this sign-in made is ended by its id.
      sign.made.delete(login);
      yield* settleOwn(sign, bridge);
      const logins = yield* loginsOf(bridge).pipe(
        Effect.orElseSucceed(() => [])
      );
      const name = logins.find((each) => each.id === login)?.name ?? "";
      // The account is named by the identity the network gives the login, such as its number.
      return {
        done: { id: login.slice(0, 200), name: (name || login).slice(0, 200) },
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

/** The bridge's answer to a step: the next one drawn, done, or the end of the sign-in. */
const answerFor = (id: string, sign: SignIn, next: Step) =>
  Effect.gen(function* answering() {
    const { bridge } = sign;
    if (bridge === undefined) {
      return yield* end(id, sign, ENDED);
    }
    if (
      next.type === "cookies" &&
      networkOf(bridge.network).browserSignIn !== undefined
    ) {
      return yield* inBrowser(id, sign, bridge, next);
    }
    if (next.type !== "complete") {
      const shown = shownFor(id, sign, next, networkOf(bridge.network));
      return "answer" in shown ? shown.answer : yield* end(id, sign, shown.end);
    }
    return yield* finished(
      id,
      sign,
      bridge,
      next.complete?.user_login_id ?? ""
    );
  });

/** What a failure at the bridge answers: unreachable is StepUnavailable, a refusal ends the sign-in. */
const answerToFailure =
  (id: string, sign: SignIn) => (failure: Failed | StepUnavailable) => {
    // The bridge's own words may name a login or a phone: only how it answered goes on.
    if (failure._tag === "BackendUnavailable") {
      return Effect.fail(
        new StepUnavailable({ reason: "the bridge did not answer; try again" })
      );
    }
    if (failure._tag === "Refused") {
      const { label } = networkOf(sign.bridge?.network ?? "");
      // How the network answered goes on the wide event; the person reads what it means.
      return note({ refused_status: failure.status ?? "none" }).pipe(
        Effect.andThen(
          end(
            id,
            sign,
            failure.status === GONE
              ? ENDS.goneBefore(label)
              : refusedWith(label, failure.status)
          )
        )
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
        code ? ENDS.noCode(network.label) : ENDS.noWay(network.label)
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
      // The wait notes a login the bridge finished itself, before anything reads its answer: the
      // request can be cut short, the noting cannot, so a sign-in let go of right after the bridge
      // answered still holds the login's id and ends it.
      sign.waiting = Effect.runFork(
        Effect.uninterruptibleMask((restore) =>
          restore(
            submitStep(bridge, { user, where }, current, {}, WAIT_SECONDS)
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
      ? yield* end(
          id,
          sign,
          ENDS.stoppedWaiting(networkOf(bridge.network).label)
        )
      : yield* Effect.fail(failure.value);
  }).pipe(settled(id, sign));

/**
 * What the bridge went on to once the hand-over sent it the cookies, read again from the bridge by
 * the cookies step's transaction id, since web-sessions hands back only the next step's type and
 * top-level ids: a complete step's login is nested (`complete.user_login_id`), so only the bridge
 * names it. Done with that login; the step after (X's PIN); or the end of the sign-in when the
 * bridge answers another step than web-sessions saw. The hand-over stays the sign-in's until that
 * step is read, so a bridge that did not answer is asked again next time.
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
    if (next === undefined || txn_id === undefined) {
      yield* handOverOver(sign);
      return next?.type === "complete" && next.user_login_id !== undefined
        ? yield* finished(id, sign, bridge, next.user_login_id)
        : yield* end(id, sign, ENDS.noNext(label));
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
    if (after.type === "complete") {
      const login = after.complete?.user_login_id ?? next.user_login_id;
      return login === undefined
        ? yield* end(id, sign, ENDS.whichAccount(label))
        : yield* finished(id, sign, bridge, login);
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
    if (status.state !== "submitted") {
      yield* handOverOver(sign);
      return yield* end(id, sign, endedAs(label, status));
    }
    return yield* wentOn(id, sign, bridge, current, status.next);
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
      return refused(ENDS.noNetwork());
    }
    // One account per network, and a live login is never replaced: refused before any login
    // starts at the bridge or anything is written.
    const { label } = networkOf(bridge.network);
    if (yield* anotherAccountKept(row)) {
      yield* note({ not_kept: "another_account" });
      return refused(NOT_KEPT.another_account(label));
    }
    const atStart = yield* recordAtStart(row);
    if (yield* liveLoginOf(bridge, row)) {
      yield* note({ not_kept: "live" });
      return refused(NOT_KEPT.live(label));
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
    signIns.set(id, sign);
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
      // A code in place of the QR: the QR's login stops (one scanned meanwhile is ended), and one
      // by phone number starts. The wait is let go of first, so a step still waiting on it sees so.
      yield* letGo(sign);
      return yield* begin(id, sign, bridge, true);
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
    const sign = signIns.get(input.sign_in_id);
    if (
      sign === undefined ||
      sign.account !== input.account ||
      sign.service !== input.service
    ) {
      return { cancelled: false };
    }
    yield* abandoning(input.sign_in_id, sign, letGo(sign));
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
    const forgotten = yield* forgetAccount(input).pipe(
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

/**
 * When the worker starts and every `sweepMinutes`: the sign-ins nobody finished in time are let go
 * of (ending what each made, by its id), and so are the browser sign-ins a restart left
 * (letGoOfLeft); then the sweep (sweep.ts) finds what no account keeps and
 * nothing in memory holds, and lets go of a network's claim whose name keeps no account; then
 * connect is told how each kept account's login is (health.ts). The sweep logs nothing out.
 */
export const sweeping = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* sweepingNow() {
        yield* prune(Date.now());
        yield* letGoOfLeft.pipe(
          Effect.catchCause(() =>
            Effect.logWarning(
              "The browser sign-ins a restart left could not be read; they are let go of on the next sweep"
            )
          )
        );
        yield* sweepOnce(heldInMemory).pipe(
          Effect.catchCause(() =>
            Effect.logWarning("The sweep stopped short; it runs again later")
          )
        );
        // Connect is told how each kept account's login is, where that changed or is due again.
        yield* reportHealth;
        const { sweepMinutes } = yield* settings.get;
        yield* Effect.sleep(Duration.minutes(sweepMinutes));
      })
    )
  )
);
