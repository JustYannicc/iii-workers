// A network that signs in in a browser (X): the bridge's cookies step becomes a hand-over at
// web-sessions. web-sessions opens the bridge's sign-in page in a private tab of iii's browser,
// which connect's page opens in iii's Browser panel. Once the tab reaches the network's signed-in
// page, it sends only the cookies the bridge named straight to the bridge's own submit for that
// step, with the bridge's shared secret as the bearer. Neither this worker nor connect ever holds
// a cookie or the secret: the worker passes the secret's reference, never its value. What the
// bridge went on to is read again from the bridge by the submitted step's transaction id
// (bridges.ts), since web-sessions hands back only the next step's type and ids.
import { Effect, Option, Schedule } from "effect";
import { call } from "iii-effect";
import {
  handOverCancel,
  handOverStart,
  handOverStatus,
} from "web-sessions/contracts";

import type { CookieField, Step } from "./bridges.ts";
import { stepPath } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import type { Network } from "./networks/network.ts";
import type { SignIn } from "./sign-in-show.ts";

/** How long letting go of a hand-over waits for cookies already on their way to the bridge. */
const LET_GO_SECONDS = 5;

type Start = typeof handOverStart.input.Type;
type Status = typeof handOverStatus.output.Type;
/** What the bridge went on to, as web-sessions hands it back: its type and ids alone. */
export type HandOverNext = NonNullable<Status["next"]>;
type Taken = Start["fields"][number];

/** The one source web-sessions reads from a tab today. */
const TAKEN = "cookie";

/** What the bridge's cookies step comes to: the hand-over to start, or why it cannot be one. */
export type Plan = { readonly start: Start } | { readonly end: string };

/** One field the bridge asks for, as web-sessions takes it from the tab; none when it cannot. */
const takenFrom = (field: typeof CookieField.Type): Taken | undefined => {
  const source = field.sources?.find((each) => each.type === TAKEN);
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

/** What of a cookies step a hand-over cannot do, in the network's name; none when it can. */
const cannot = (step: Step, network: Network): string | undefined => {
  const { label } = network;
  const asks = step.cookies;
  if (asks === undefined) {
    return `${label} named no page to sign in on; start again.`;
  }
  const notCarried: readonly [boolean, string][] = [
    [asks.extract_js !== undefined, "a script run on its sign-in page"],
    [asks.hidden === true, "a sign-in page nobody sees"],
    [
      asks.wait_for_url_pattern !== undefined,
      "the browser to wait for an address of its own pattern",
    ],
    [asks.user_agent !== undefined, "a browser that names itself its own way"],
  ];
  const found = notCarried.find(([asked]) => asked);
  return found === undefined
    ? undefined
    : `${label} asks for ${found[1]}, which this sign-in cannot do yet.`;
};

/**
 * The hand-over a cookies step comes to: X's sign-in page on its own site, the cookies the bridge
 * names (a field it needs that comes from somewhere other than a cookie ends the sign-in, naming
 * which; one it can do without is left out), and the bridge's own submit of that step, with the
 * query every submit of this worker's takes. Pure.
 */
export const planFor = (
  step: Step,
  network: Network,
  bridge: Bridge,
  user: string
): Plan => {
  const site = network.browserSignIn;
  const why = cannot(step, network);
  if (site === undefined || why !== undefined || step.cookies === undefined) {
    return {
      end:
        why ??
        `${network.label} signs in with a browser here, which this page does not carry.`,
    };
  }
  const { label } = network;
  const fields: Taken[] = [];
  for (const field of step.cookies.fields ?? []) {
    const taken = takenFrom(field);
    if (taken !== undefined) {
      fields.push(taken);
    } else if (field.required === true) {
      return {
        end: `${label} needs something from the browser this sign-in cannot take yet (${field.id}); start again later.`,
      };
    }
  }
  const page = URL.canParse(step.cookies.url)
    ? new URL(step.cookies.url)
    : undefined;
  if (page === undefined || !site.origins.includes(page.origin)) {
    return {
      end: `${label} asks to sign in on a page off its own site, which this sign-in does not open.`,
    };
  }
  if (fields.length === 0) {
    return {
      end: `${label} named nothing to take from the browser; start again.`,
    };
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

/** Why web-sessions did not open the tab, in the network's name. */
const notOpened =
  (label: string) =>
  ({ _tag }: { readonly _tag: string }) =>
    // The person reads plain words; the failure's kind goes to the wide event for whoever looks.
    Effect.logWarning(`the browser sign-in did not open: ${_tag}`).pipe(
      Effect.as({
        end:
          _tag === "SiteUnavailable" || _tag === "CallFailed"
            ? `${label}'s sign-in page could not be opened in iii's browser just now; try again.`
            : `${label}'s browser sign-in is not set up on this machine yet.`,
      } as const)
    );

/** Starts the hand-over; its tab, or why it did not open. Its id is kept with the sign-in. */
export const startHandOver = (sign: SignIn, start: Start, label: string) =>
  call(handOverStart, start).pipe(
    Effect.map(({ id, tab }) => {
      sign.handOver = { id };
      return { tab } as const;
    }),
    Effect.catch(notOpened(label))
  );

/** How the hand-over is, as web-sessions keeps it; none when web-sessions did not answer. */
export const handOverNow = (id: string) =>
  call(handOverStatus, { id }).pipe(Effect.option);

/** Why a hand-over that did not reach the bridge ended the sign-in, in the network's name. */
export const endedAs = (label: string, status: Status) => {
  if (status.state === "expired") {
    // The tab never reached the network's signed-in page in time: what it showed last is not known.
    return `The ${label} sign-in in the browser wasn't seen to finish; start again.`;
  }
  if (status.state === "cancelled") {
    return `The ${label} sign-in in the browser was stopped; start again.`;
  }
  return `${label} did not take the sign-in from the browser${status.errcode === undefined ? "" : ` (${status.errcode})`}; start again.`;
};

/** The login a submitted hand-over finished at the bridge, when web-sessions names one. */
const finishedLogin = (status: Status) =>
  status.state === "submitted" &&
  status.next?.type === "complete" &&
  status.next.user_login_id !== undefined
    ? status.next.user_login_id
    : undefined;

/**
 * Lets go of the sign-in's hand-over, if it has one: cancelled, which closes its tab, unless its
 * cookies are already on their way, which is waited for up to LET_GO_SECONDS. A login the bridge
 * finished with them is then held by the sign-in, so letting go ends it by its id. web-sessions not
 * answering is said; a login it finished meanwhile is found by the sweep.
 */
export const letGoOfHandOver = (sign: SignIn) =>
  Effect.gen(function* lettingGo() {
    const { handOver } = sign;
    if (handOver === undefined) {
      return;
    }
    sign.handOver = undefined;
    const cancelled = yield* call(handOverCancel, { id: handOver.id }).pipe(
      Effect.map((answer) => answer.cancelled),
      // Swallowed on purpose: a cancel web-sessions did not take is read again just below.
      Effect.orElseSucceed(() => false)
    );
    if (cancelled) {
      return;
    }
    const settled = yield* call(handOverStatus, { id: handOver.id }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("250 millis"),
        until: (status) => status.state !== "waiting",
      }),
      Effect.timeoutOption(`${LET_GO_SECONDS} seconds`),
      // Swallowed on purpose: said just below, and a login it finished is found by the sweep.
      Effect.orElseSucceed(() => Option.none<Status>())
    );
    if (Option.isNone(settled)) {
      yield* Effect.logWarning(
        "A browser sign-in let go of could not be read at web-sessions; a login it finished is found by the sweep"
      );
      return;
    }
    const login = finishedLogin(settled.value);
    if (login !== undefined) {
      sign.made.add(login);
    }
  });
