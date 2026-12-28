// A login a sign-in started and then abandoned (cancelled, a code asked for in place of the QR,
// nobody finishing it in time, a keep that fails or is refused) is ended by its id in the same
// flow that abandons it: the id the completed step or the background wait holds, in memory. A
// sign-in stays in memory, as ending, until that flow has settled. Every such logout attempt,
// every keep and every forget runs under its bridge's lock, and a logout goes ahead only while no other sign-in is
// at that bridge at all and no name keeps the login, read again at that moment. One held up by
// another sign-in is made up for when the last sign-in there is over. A logout the bridge does not
// answer is tried again a few times; a login not logged out is left and found (sweep.ts), never
// silently gone.
// One messages-bridges runs per engine. Only browser hand-over ids and their age survive a restart.
import type { StepUnavailable } from "connect/worker-steps";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Schedule,
  Semaphore,
} from "effect";
import { asUnit, saidOnce } from "iii-effect";

import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { networkOf, serviceIdOf } from "./networks/index.ts";
import { MOST_SWEEP_MINUTES, settings } from "./settings.ts";
import {
  hadSession,
  handOverNow,
  LET_GO_SECONDS,
  letGoOfHandOver,
  notingReached,
} from "./sign-in-browser.ts";
import {
  forgetHandOver,
  keepHandOver,
  keptHandOvers,
  stepOf,
} from "./sign-in-hand-overs.ts";
import { forgetOldLeft, sessionReached } from "./sign-in-left.ts";
import type { SignIn } from "./sign-in-show.ts";
import { keepAccount, logOutUnkept, stopProcess } from "./sign-in-state.ts";
import { dropStale, dropWaiting } from "./sign-in-waiting.ts";
import { sweepOnce } from "./sweep.ts";
import type { InMemory } from "./sweep.ts";

/** How long a sign-in nobody finishes is kept: the bridge gives up on its login after 30 minutes. */
const KEPT_MS = 30 * 60 * 1000;
/** How many more times a logout the bridge did not answer is tried within the flow, and how far apart. */
const LOGOUT_AGAIN = { schedule: Schedule.spaced("500 millis"), times: 2 };
/**
 * How long what is on its way is waited for while the person waits too. A shown code mostly has
 * nothing on its way, so the wait is short; one the phone confirmed can still take longer. An
 * answer the person typed always gets one from the bridge.
 */
const CODE_MOMENT_SECONDS = 2;
const TYPED_MOMENT_SECONDS = 8;
export const momentFor = ({ step }: SignIn) =>
  step?.type === "user_input" ? TYPED_MOMENT_SECONDS : CODE_MOMENT_SECONDS;
/** How long a new sign-in waits for one being let go of at its bridge, a moment and its logout. */
const FIRST_SECONDS = 15;

const LEFT_THERE =
  "A login a sign-in made was not logged out, since the bridge or iii's state did not answer; it is left there, listed as found";

/** Sign-ins in progress, by id. */
const signIns = new Map<string, SignIn>();
/** Sign-ins abandoned or finished whose flow is still ending their logins, by id. */
const ending = new Map<string, SignIn>();
/** Logins whose keep is in progress (`<network>/<login>`), with the sign-in keeping each. */
const keeping = new Map<string, SignIn>();
/** Logins not ended yet because another sign-in was at their bridge, for the last one there to end. */
const leftToEnd = new Map<string, { bridge: Bridge; login: string }>();
/** Sign-ins whose own flow is over, and which now end what is in `leftToEnd`. */
const over = new Set<SignIn>();

export const signInFor = (id: string) => signIns.get(id);

const inMemory = () => [...signIns.values(), ...ending.values()];

/** The sign-ins held in memory now, in progress or ending: for a test to read what each keeps. */
export const signInsHeld = (): readonly SignIn[] => inMemory();

const atBridge = (bridge: Bridge | undefined, other: Bridge) =>
  bridge?.network === other.network && bridge.url === other.url;

const bridgeLock = () => {
  const locks = new Map<string, Semaphore.Semaphore>();
  return <A, E, R>(bridge: Bridge, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const key = `${bridge.network} ${bridge.url}`;
      const lock = locks.get(key) ?? Semaphore.makeUnsafe(1);
      locks.set(key, lock);
      return lock.withPermits(1)(effect);
    });
};

/** Logout, keep, forget and dispatch exclude one another. A new scan can still
 * register during a slow logout, so the next logout attempt sees it. */
export const underLock = bridgeLock();
const beforeScan = bridgeLock();
export const dispatch = <A, E, R>(
  bridge: Bridge,
  write: Effect.Effect<A, E, R>
) => underLock(bridge, beforeScan(bridge, write));

/**
 * Whether any sign-in other than `sign` is at the bridge: running, ending, keeping, or with a
 * wait or a submit outstanding, which all belong to a sign-in held in memory.
 */
const othersAt = (sign: SignIn, bridge: Bridge) =>
  inMemory().some((other) => other !== sign && atBridge(other.bridge, bridge));

/** A scan may change the login list before its keep reaches the lock. */
export const signingIn = (bridge: Bridge) =>
  inMemory().some((sign) => atBridge(sign.bridge, bridge));

export const remember = (id: string, sign: SignIn, bridge: Bridge) =>
  beforeScan(
    bridge,
    Effect.sync(() => {
      signIns.set(id, sign);
    })
  );

/** Whether a sign-in is held in memory here, going on or just ending. */
const isHeld = (id: string) => signIns.has(id) || ending.has(id);

/** Whether a sign-in may still be finished: one held longer than that only waits to be let go of. */
export const goesOn = (id: string) =>
  ending.has(id) || Date.now() - (signIns.get(id)?.startedAt ?? 0) <= KEPT_MS;

/** How often the tabs of sign-ins are looked at: web-sessions keeps one's end for 15 minutes. */
const TAB_LOOK = "5 minutes";

/**
 * Notes the sessions of tabs nobody asks after any more, such as when connect's page was closed and
 * the person finished in the tab: by the time the sweep lets go of such a sign-in, web-sessions has
 * forgotten how its tab ended. A tab still open is left alone.
 */
export const lookAtTabs = Effect.gen(function* looking() {
  for (const {
    hand_over: id,
    network,
    sign_in: signIn,
  } of yield* keptHandOvers) {
    const sign = signIns.get(signIn) ?? ending.get(signIn);
    const now = yield* handOverNow(id);
    if (!("status" in now)) {
      continue;
    }
    if (sign === undefined) {
      if (
        hadSession(now.status) &&
        networkOf(network).sessionLeft !== undefined
      ) {
        yield* sessionReached(id, signIn, network);
      }
    } else if (sign.handOver?.id === id) {
      yield* notingReached(sign, sign.handOver, now.status);
    }
  }
}).pipe(saidOnce("messages-bridges looking at sign-in tabs", { say: "kind" }));

/** Deletes the sign-ins from the person's own browser that nobody used. */
const dropUnused = Effect.gen(function* dropping() {
  const { bridges } = yield* Machine;
  yield* Effect.forEach(
    bridges.filter(
      ({ network }) => networkOf(network).browserSignIn !== undefined
    ),
    ({ network }) => dropStale(network, Date.now()),
    { discard: true }
  );
});

/** Looks at the tabs, and at what waits unused, when the worker starts and then every few minutes. */
export const watchingTabs = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.all([lookAtTabs, dropUnused, Effect.sleep(TAB_LOOK)], {
        discard: true,
      })
    )
  )
);

/** What the sign-ins in memory hold, for what the sweep lists as found. */
export const heldInMemory: InMemory = {
  holds: (bridge, login) =>
    keeping.has(`${bridge.network}/${login}`) ||
    inMemory().some(
      (each) => atBridge(each.bridge, bridge) && each.made.has(login)
    ),
};

/**
 * Ends a login this sign-in made, by its id. Each attempt runs under the bridge's lock, and logs
 * out only while no other sign-in is at the bridge at all and no name keeps the login, read again
 * at that moment: the same phone signing in again comes back under the same id, and a login left
 * is safer than one ended under another sign-in. One left for that reason is ended when the last
 * sign-in there is over (endLeft). A logout the bridge does not answer is tried again
 * (LOGOUT_AGAIN), then the login is left at the bridge, found and listed, and this says so. Either
 * way the sign-in no longer holds it.
 */
const endOwn = (sign: SignIn, bridge: Bridge, login: string) =>
  Effect.gen(function* endingOwn() {
    const attempt = underLock(
      bridge,
      Effect.suspend(() =>
        othersAt(sign, bridge)
          ? Effect.sync(() => {
              leftToEnd.set(`${bridge.network} ${bridge.url} ${login}`, {
                bridge,
                login,
              });
              return "later" as const;
            })
          : logOutUnkept(bridge, { login, network: bridge.network }, 0).pipe(
              Effect.as("ended" as const)
            )
      )
    );
    const ended = yield* attempt.pipe(
      Effect.retry(LOGOUT_AGAIN),
      // Swallowed on purpose: a login not logged out is said just below, and listed as found.
      Effect.catchTag("StepUnavailable", () => Effect.succeed("left" as const))
    );
    if (ended === "later") {
      yield* Effect.logInfo(
        "A login a sign-in made is logged out once no other sign-in is at the bridge"
      );
    }
    if (ended === "left") {
      yield* Effect.logWarning(LEFT_THERE);
    }
    sign.made.delete(login);
  });

/** Ends every login the sign-in made by its id (endOwn). */
export const settleOwn = (sign: SignIn, bridge: Bridge) =>
  Effect.gen(function* settling() {
    for (const login of sign.made) {
      yield* endOwn(sign, bridge, login);
    }
  });

/**
 * Ends the logins earlier sign-ins had to leave at the bridge (`leftToEnd`), once every sign-in
 * there is over, unless a name keeps one by now. Two that are over at the same moment do not wait
 * for each other: whichever is second finds none going on. Tried as often as endOwn's.
 */
const endLeft = (bridge: Bridge) =>
  Effect.forEach(
    [...leftToEnd].filter(([, left]) => atBridge(left.bridge, bridge)),
    ([key, { login }]) =>
      underLock(
        bridge,
        Effect.suspend(() => {
          const goingOn = inMemory().some(
            (sign) => !over.has(sign) && atBridge(sign.bridge, bridge)
          );
          return goingOn || !leftToEnd.has(key)
            ? Effect.void
            : logOutUnkept(bridge, { login, network: bridge.network }, 0).pipe(
                Effect.tap(() => Effect.sync(() => leftToEnd.delete(key)))
              );
        })
      ).pipe(
        Effect.retry(LOGOUT_AGAIN),
        Effect.catchTag("StepUnavailable", () => {
          leftToEnd.delete(key);
          return Effect.logWarning(LEFT_THERE);
        })
      ),
    { discard: true }
  );

/**
 * Runs the flow that abandons or finishes a sign-in with the sign-in moved from in progress to
 * ending, so it stays visible in memory until the flow has settled. What earlier sign-ins left to
 * end is ended behind it: nobody waits for that but the next sign-in there.
 */
export const abandoning = <A, E, R>(
  id: string,
  sign: SignIn,
  flow: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* endingIt() {
    signIns.delete(id);
    ending.set(id, sign);
    const settled = yield* Deferred.make<undefined>();
    sign.settled = settled;
    return yield* flow.pipe(
      // However it ended, what it took over from the person's own browser is of no more use.
      Effect.ensuring(
        Effect.suspend(() =>
          sign.own === undefined || sign.bridge === undefined
            ? Effect.void
            : dropWaiting(sign.bridge.network, sign.own.mark)
        )
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          const { bridge } = sign;
          const settle = Effect.suspend(() => {
            over.delete(sign);
            ending.delete(id);
            return Effect.asVoid(Deferred.succeed(settled, undefined));
          });
          if (
            bridge === undefined ||
            ![...leftToEnd.values()].some((left) =>
              atBridge(left.bridge, bridge)
            )
          ) {
            return settle;
          }
          over.add(sign);
          return endLeft(bridge).pipe(
            Effect.ensuring(settle),
            asUnit("messages-bridges::sign-in::ending", {
              network: bridge.network,
            }),
            Effect.forkDetach({ startImmediately: true }),
            Effect.asVoid
          );
        })
      )
    );
  });

/** How long the sign-in's network has what is on its way answered before a stop, in seconds. */
export const answersFirst = ({ bridge }: SignIn) =>
  bridge === undefined ? 0 : networkOf(bridge.network).answersFirst;

/**
 * Lets go of what a sign-in has going at the bridge: its browser sign-in at web-sessions, its login
 * process, then its background wait. The browser sign-in is cancelled first, which closes its tab,
 * or awaited when its cookies are already on their way (a login the bridge finished with them is
 * then held, and ended by its id below). The process is stopped next, which answers a wait the bridge still holds; the wait is then
 * awaited, not cut short, so a login the bridge finished just before (scanned as the person
 * switched to a code, cancelled, or closed the page) is seen with its id. A wait the bridge does
 * not answer within LET_GO_SECONDS is interrupted. Every login the sign-in made is then ended by
 * its id (endOwn). A login the bridge finished without this worker seeing its id is found.
 * A network whose bridge would lose the session that way (`answersFirst`) has what is on its way
 * answered first, for up to `most` seconds, and its login stopped after.
 */
const letGoNow = (sign: SignIn, most: number) =>
  Effect.gen(function* lettingGo() {
    const { bridge, waiting } = sign;
    sign.waiting = undefined;
    yield* letGoOfHandOver(sign);
    const first = Math.min(most, answersFirst(sign));
    if (waiting !== undefined && first > 0) {
      const hurry = yield* Deferred.make<undefined>();
      sign.hurry = hurry;
      const moment = Deferred.await(hurry).pipe(
        Effect.andThen(Effect.sleep(`${momentFor(sign)} seconds`))
      );
      yield* Fiber.await(waiting).pipe(
        Effect.raceFirst(moment),
        Effect.timeoutOption(`${first} seconds`)
      );
    }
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
 * Lets go of what a sign-in has going at the bridge (letGoNow), once: asked again meanwhile (Cancel
 * just after a code was asked for in place of the QR), it waits for the one already going on. A
 * second one would find no wait, stop the bridge at once and lose the login on its way.
 */
export const letGo = (sign: SignIn, most = Number.POSITIVE_INFINITY) =>
  Effect.suspend(() => {
    if (sign.lettingGo !== undefined) {
      return Deferred.await(sign.lettingGo);
    }
    const going = Deferred.makeUnsafe<undefined, StepUnavailable>();
    sign.lettingGo = going;
    return letGoNow(sign, most).pipe(
      Effect.as(undefined),
      Effect.onExit((exit) => {
        delete sign.lettingGo;
        return Deferred.done(going, exit);
      })
    );
  });

/**
 * Waits, before a new sign-in begins at the bridge, for those still being let go of there, and has
 * them hurry, for a network whose stops wait for what is on its way (`answersFirst`). The same
 * phone comes back under the same login id: a login the first one made has to be ended before the
 * second can make it again, or it would be left there (endOwn). False when one has not settled in
 * time: the new sign-in must not begin then.
 */
export const lettingGoFirst = (bridge: Bridge) =>
  Effect.gen(function* waitingForThem() {
    const theirs = [...ending.values()].filter(
      (sign) => atBridge(sign.bridge, bridge) && answersFirst(sign) > 0
    );
    for (const { hurry } of theirs) {
      if (hurry !== undefined) {
        yield* Deferred.succeed(hurry, undefined);
      }
    }
    const settledAll = yield* Effect.forEach(
      theirs.flatMap(({ settled }) => (settled === undefined ? [] : [settled])),
      (settled) => Deferred.await(settled),
      { concurrency: "unbounded", discard: true }
    ).pipe(Effect.timeoutOption(`${FIRST_SECONDS} seconds`));
    return Option.isSome(settledAll);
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
  const now = yield* Clock.currentTimeMillis;
  const { handOverHours } = yield* settings.get;
  const { bridges } = yield* Machine;
  for (const held of left) {
    if (isHeld(held.sign_in)) {
      continue;
    }
    if (held.kept_at === undefined) {
      // Date records written by older workers once, so they get the same retry window.
      yield* keepHandOver(
        held.sign_in,
        held.network,
        held.hand_over,
        stepOf(held)
      );
    } else if (
      now - held.kept_at >=
      Duration.toMillis(Duration.hours(handOverHours))
    ) {
      yield* forgetHandOver(held.sign_in);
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
export const prune = (now: number) =>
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

/** Serialize keeps and logouts. A successful keep is settled after Connect is marked connected. */
export const keepFinished = (sign: SignIn, bridge: Bridge, login: string) =>
  Effect.gen(function* keepingLogin() {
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
      if (kept.why === "same_login") {
        // Another name keeps this very login. Leave it connected.
        sign.made.delete(login);
      }
      yield* settleOwn(sign, bridge);
    }
    return kept;
  });

/**
 * When the worker starts and every `sweepMinutes`: the sign-ins nobody finished in time are let go
 * of (ending what each made, by its id), and so are the browser sign-ins a restart left
 * (letGoOfLeft); then the sweep (sweep.ts) finds what no account keeps and nothing in memory
 * holds. The sweep logs nothing out.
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
        yield* forgetOldLeft;
        const { sweepMinutes } = yield* settings.get;
        yield* Effect.sleep(
          Duration.minutes(Math.min(sweepMinutes, MOST_SWEEP_MINUTES))
        );
      })
    )
  )
);
