// A network that signs in in a browser (X): the bridge's cookies step becomes a hand-over at
// web-sessions. web-sessions opens the bridge's sign-in page in a private tab of iii's browser,
// which connect's page opens in iii's Browser panel. Once the tab reaches the network's signed-in
// page, it sends only the cookies the bridge named straight to the bridge's own submit for that
// step, with the bridge's shared secret as the bearer. The hand-over takes a reference.
// (A sign-in the person already has elsewhere takes no tab: sign-in-waiting.ts.)
// This worker resolves the secret briefly for direct requests. The cookies stay out of both
// this worker and Connect.
// Only an unfinished step is read again by transaction id. A completed login's id comes
// directly from web-sessions. Each hand-over is kept in iii's state by its sign-in
// (sign-in-hand-overs.ts), so a worker that restarts lets go of the ones it left.
import { Effect, Option, Schedule } from "effect";
import { call } from "iii-effect";
import {
  handOverCancel,
  handOverStart,
  handOverStatus,
} from "web-sessions/contracts";

import type { CookieField, Step } from "./bridges.ts";
import { cookieOf, stepPath } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { networkOf } from "./networks/index.ts";
import type { Network } from "./networks/network.ts";
import { note } from "./shared.ts";
import { forgetHandOver, keepHandOver } from "./sign-in-hand-overs.ts";
import { sessionInUse, sessionReached } from "./sign-in-left.ts";
import type { SignIn } from "./sign-in-show.ts";
import { ENDS, refusedWith } from "./sign-in-words.ts";

/** How long letting go waits for what is already on its way: cookies to the bridge, a wait there. */
export const LET_GO_SECONDS = 5;

type Start = typeof handOverStart.input.Type;
type Status = typeof handOverStatus.output.Type;
/** What the bridge went on to, as web-sessions hands it back: its type and ids alone. */
export type HandOverNext = NonNullable<Status["next"]>;
type Taken = Start["fields"][number];

/** The one source web-sessions reads from a tab today. */
const TAKEN = "cookie";

/** What the bridge's cookies step comes to: the hand-over to start, or why it cannot be one. */
export type Plan =
  | { readonly start: Start }
  | { readonly end: string; readonly field?: string };

/** One field the bridge asks for, as web-sessions takes it from the tab; none when it cannot. */
const takenFrom = (field: typeof CookieField.Type): Taken | undefined => {
  const source = cookieOf(field);
  if (source === undefined) {
    return;
  }
  return source.cookie_domain === undefined || source.cookie_domain === ""
    ? { from: TAKEN, key: source.name, name: field.id }
    : {
        domain: source.cookie_domain,
        from: TAKEN,
        key: source.name,
        name: field.id,
      };
};

/**
 * Whether every field the step cannot do without is a cookie. The step's script then gives nothing
 * the bridge needs: mautrix-twitter v0.2612.0's sign-in page has one that only hides X's Google and
 * Apple buttons, and answers `{}` (pkg/connector/login.go L555-L585). It is never run.
 */
const cookiesSuffice = (fields: readonly (typeof CookieField.Type)[]) => {
  const needed = fields.filter((field) => field.required === true);
  return needed.length > 0 && needed.every((field) => takenFrom(field));
};

/** What of a cookies step a hand-over cannot do, as the words that end the sign-in; none when it can. */
const cannot = (step: Step): keyof typeof ENDS | undefined => {
  const asks = step.cookies;
  if (asks === undefined) {
    return "noPage";
  }
  const notCarried: readonly [boolean, keyof typeof ENDS][] = [
    [
      asks.js_required === true ||
        (asks.extract_js !== undefined && !cookiesSuffice(asks.fields ?? [])),
      "asksScript",
    ],
    [asks.hidden === true, "asksHidden"],
    [asks.wait_for_url_pattern !== undefined, "asksPattern"],
    [asks.user_agent !== undefined, "asksAgent"],
  ];
  return notCarried.find(([asked]) => asked)?.[1];
};

/**
 * The hand-over a cookies step comes to: X's sign-in page on its own site, the cookies the bridge
 * names (a field it needs that comes from somewhere other than a cookie ends the sign-in, its id
 * kept for the wide event; one it can do without is left out), and the bridge's own submit of that
 * step, with the query every submit of this worker's takes. Pure.
 */
export const planFor = (
  step: Step,
  network: Network,
  bridge: Bridge,
  user: string
): Plan => {
  const site = network.browserSignIn;
  const { label } = network;
  const why = cannot(step);
  if (why !== undefined) {
    return { end: ENDS[why](label) };
  }
  if (site === undefined || step.cookies === undefined) {
    return { end: ENDS.browserNotCarried(label) };
  }
  const fields: Taken[] = [];
  for (const field of step.cookies.fields ?? []) {
    const taken = takenFrom(field);
    if (taken !== undefined) {
      fields.push(taken);
    } else if (field.required === true) {
      return { end: ENDS.needsMore(label), field: field.id };
    }
  }
  const page = URL.canParse(step.cookies.url)
    ? new URL(step.cookies.url)
    : undefined;
  if (page === undefined || !site.origins.includes(page.origin)) {
    return { end: ENDS.offSite(label) };
  }
  if (fields.length === 0) {
    return { end: ENDS.nothingToTake(label) };
  }
  const at = new URL(bridge.url);
  const under = at.pathname.replace(/\/+$/u, "");
  return {
    start: {
      auth: bridge.secret,
      fields,
      sign_in: { done: site.done, url: step.cookies.url },
      site: site.site,
      to: {
        origin: at.origin,
        path: `${under}${stepPath(step)}`,
        query:
          step.txn_id === undefined
            ? { user_id: user }
            : { txn_id: step.txn_id, user_id: user },
      },
    },
  };
};

/** The words a tab that did not open ends the sign-in with, its failure's kind on the wide event. */
const notOpened = (network: Network, failure: string, soon: boolean) =>
  note({
    hand_over: "not_opened",
    hand_over_failure: failure,
    hand_over_passing: soon,
  }).pipe(
    Effect.as({
      end: soon ? ENDS.tabNotNow(network.label) : ENDS.notSetUp(network.label),
    } as const)
  );

/**
 * Starts the hand-over and keeps it by its sign-in; its tab, or why it did not open: "just now; try
 * again" for what may pass, "not set up on this machine yet" for what waits for whoever runs it
 * (a site web-sessions does not know or refuses this worker, a bridge it may not send to, a missing or empty secret). The failure's kind goes on the wide event.
 */
export const startHandOver = (
  signIn: string,
  sign: SignIn,
  start: Start,
  network: Network
) =>
  call(handOverStart, start).pipe(
    Effect.tap(({ id }) =>
      Effect.gen(function* keeping() {
        sign.handOver = { id, signIn };
        if (sign.step !== undefined) {
          yield* keepHandOver(signIn, network.network, id, sign.step);
        }
      })
    ),
    Effect.map(({ tab }) => ({ tab }) as const),
    Effect.catchTags({
      // web-sessions not answering, or the person's route down for now: may pass on its own.
      CallFailed: () => notOpened(network, "CallFailed", true),
      RouteUnavailable: () => notOpened(network, "RouteUnavailable", true),
      SiteUnavailable: ({ kind }) =>
        notOpened(network, "SiteUnavailable", kind !== "setup"),
    }),
    // Anything else waits for whoever runs this machine: an unknown site, one refused this worker.
    Effect.catch(({ _tag }) => notOpened(network, _tag, false))
  );

/** Lets go of the sign-in's hand-over in memory and in iii's state, once it is over. */
export const handOverOver = (sign: SignIn) =>
  Effect.suspend(() => {
    const held = sign.handOver;
    sign.handOver = undefined;
    return held === undefined ? Effect.void : forgetHandOver(held.signIn);
  });

/**
 * How the hand-over is, as web-sessions keeps it: its status; gone, when web-sessions no longer
 * holds it (it restarted, or let it go), which it answers as NotAllowed since only a hand-over's
 * starter may read it; or unanswered, when web-sessions did not answer.
 */
export const handOverNow = (id: string) =>
  call(handOverStatus, { id }).pipe(
    Effect.map((status) => ({ status }) as const),
    // Swallowed on purpose: gone is an answer, and its sign-in ends saying so.
    Effect.catchTag("NotAllowed", () =>
      Effect.succeed({ gone: true } as const)
    ),
    // Swallowed on purpose: unanswered is an answer, which its caller says (StepUnavailable, a warning).
    Effect.catch(() => Effect.succeed({ unanswered: true } as const))
  );

/**
 * What web-sessions says when its tab could not be read any more, which is how a tab the person
 * closed, or a browser that stopped, ends (workers/web-sessions/src/hand-over.ts, `runHandOver`).
 */
const TAB_GONE = "the hand-over could not be completed";
/** What it says when the tab was off the done page, or lacked a cookie, as the cookies were read. */
const TAB_LEFT =
  /^(?:the tab left the site's sign-in page|missing or ambiguous cookie fields)/u;
/** What it says when the bridge did not answer the cookies. */
const UNREACHED = "the bridge could not be reached";

/**
 * Whether the network had signed the tab in, so that it has a session for it: the cookies went to
 * the bridge, whatever came of that, or the tab had reached the network's own page after a sign-in.
 */
export const hadSession = ({ reason, state, status }: Status) =>
  state === "submitted" ||
  status !== undefined ||
  reason === UNREACHED ||
  (reason !== undefined && TAB_LEFT.test(reason));

/** Notes the session a hand-over's tab had, for a network that says where to end one. */
export const notingReached = (
  sign: SignIn,
  { id, signIn }: NonNullable<SignIn["handOver"]>,
  status: Status
) =>
  Effect.gen(function* noting() {
    const { bridge, reached = [] } = sign;
    if (
      bridge === undefined ||
      networkOf(bridge.network).sessionLeft === undefined ||
      !hadSession(status)
    ) {
      return;
    }
    // Before anything is written: a login kept meanwhile goes on with this very session.
    sign.lastTab = id;
    if (reached.includes(id)) {
      return;
    }
    if (yield* sessionReached(id, signIn, bridge.network)) {
      sign.reached = [...reached, id];
    }
  });

/** The login the sign-in's last tab became is kept, or in use under another name. */
export const inUse = ({ lastTab }: SignIn) =>
  lastTab === undefined ? Effect.void : sessionInUse(lastTab);

/**
 * Why a hand-over that did not go on ended the sign-in, in the network's name: ran out of time,
 * stopped, the tab closed or left before the network finished, the network not reached, or what
 * the network answered by its HTTP status (sign-in-words.ts). web-sessions passes on only an error
 * code without dots, so mautrix-twitter's own (FI.MAU.TWITTER.BAD_COOKIES) reach this worker as
 * their status alone; the status and any code go on the wide event, never in the words.
 */
export const endedAs = (label: string, status: Status) => {
  if (status.state === "expired") {
    return ENDS.tabUnseen(label);
  }
  if (status.state === "cancelled") {
    return ENDS.tabStopped(label);
  }
  if (
    status.errcode === "M_UNKNOWN_TOKEN" ||
    status.errcode === "M_MISSING_TOKEN" ||
    status.errcode === "M_FORBIDDEN"
  ) {
    return ENDS.setup(label);
  }
  if (status.status !== undefined) {
    return refusedWith(label, status.status);
  }
  if (status.reason === TAB_GONE) {
    return ENDS.tabClosed(label);
  }
  if (status.reason === UNREACHED) {
    return ENDS.unreachable(label);
  }
  return status.reason !== undefined && TAB_LEFT.test(status.reason)
    ? ENDS.tabLeft(label)
    : refusedWith(label, undefined);
};

/**
 * Lets go of the sign-in's hand-over, if it has one: cancelled, which closes its tab, unless its
 * cookies are already on their way, which is waited for up to LET_GO_SECONDS. A login the bridge
 * finished with them is then held by the sign-in, so letting go ends it by its id. A hand-over
 * web-sessions no longer holds is over. One web-sessions did not answer for stays kept in iii's
 * state, so the sweep lets go of it again; a login it finished meanwhile is found by the sweep.
 */
export const letGoOfHandOver = (sign: SignIn) =>
  Effect.gen(function* lettingGo() {
    const { bridge, handOver, step } = sign;
    if (handOver === undefined) {
      return;
    }
    sign.handOver = undefined;
    const cancelled = yield* call(handOverCancel, { id: handOver.id }).pipe(
      Effect.map((answer) => answer.cancelled),
      // Swallowed on purpose: a hand-over web-sessions no longer holds is over, as a cancelled one is.
      Effect.catchTag("NotAllowed", () => Effect.succeed(true)),
      // Swallowed on purpose: a cancel web-sessions did not take is read again just below.
      Effect.orElseSucceed(() => false)
    );
    if (cancelled) {
      yield* forgetHandOver(handOver.signIn);
      return;
    }
    const settled = yield* handOverNow(handOver.id).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (now) => !("status" in now) || now.status.state !== "waiting",
      }),
      Effect.timeoutOption(`${LET_GO_SECONDS} seconds`)
    );
    if (Option.isNone(settled) || "unanswered" in settled.value) {
      yield* Effect.logWarning(
        "A browser sign-in let go of could not be read at web-sessions; the sweep lets go of it again, and finds a login it finished"
      );
      return;
    }
    yield* forgetHandOver(handOver.signIn);
    if ("gone" in settled.value || bridge === undefined || step === undefined) {
      return;
    }
    yield* notingReached(sign, handOver, settled.value.status);
    const { state, next } = settled.value.status;
    if (
      state === "submitted" &&
      next?.type === "complete" &&
      next.user_login_id !== undefined
    ) {
      sign.made.add(next.user_login_id);
    }
  });
