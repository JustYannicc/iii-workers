// Handing over a sign-in from the person's own browser, as this page's calls. What was pasted goes
// to connect once and stays nowhere here; what connect answers is said in this page's words.
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import { consoleRuntime, requireConnected } from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  ownSignInFn,
  ownSignInNoFn,
  ownSignInYesFn,
  stepsBring,
  stepsConfirm,
  stepsDropBrought,
} from "../../src/contracts.ts";
import type { OwnSignInWhy } from "../../src/contracts.ts";
import { NOT_CONNECTED } from "./failure-words.ts";
import type { Whose } from "./one-flow/flow.ts";
import { readOwnSignIn } from "./own-sign-in-text.ts";
import type { OwnSignIn } from "./own-sign-in-text.ts";
import { snapshot } from "./state.ts";
import { stepRows } from "./steps-state.ts";
import type { Mutable } from "./suites.ts";

/** The site is asked in a tab nobody sees, and its other pages after it said yes. */
const TRY_TIMEOUT = "150 seconds";
const YES_TIMEOUT = "1 minute";

/** Where a sign-in is handed over to. */
export interface OwnAt {
  /** One that is there, or a new one's name; none for a service's first account alone. */
  readonly account?: string;
  /** The app account a new website account goes with. */
  readonly appAccount?: string;
  readonly hosts: readonly string[];
  /** The service's name, for what is said. */
  readonly name: string;
  readonly origin?: string;
  readonly service: string;
}

/** What was pasted or chosen. The call empties it: the page keeps the last argument of a call. */
export interface HandedOver extends OwnAt {
  readonly text: { value: string | undefined };
}

export type OwnAnswer = { readonly whose: Whose } | { readonly said: string };

const NOT_ANSWERED = "iii didn't answer. Nothing was connected; try again.";

/** Why nothing in the text can be sent, or nothing when it can. */
export const whyNotRead = (
  read: OwnSignIn,
  { hosts, name }: Pick<OwnAt, "hosts" | "name">
): string | undefined => {
  if (read.kind === "elsewhere") {
    return `That's from another site. Take it from ${hosts[0] ?? name}.`;
  }
  return read.kind === "nothing" || read.cookies.length === 0
    ? `There's no sign-in of ${name} in that.`
    : undefined;
};

const refusedWords = (
  why: typeof OwnSignInWhy.Type,
  { name }: OwnAt
): string => {
  switch (why) {
    case "asks_more": {
      return `${name} wants to check that it's you first, which nobody can answer from here. Nothing was connected.`;
    }
    case "no_cookies": {
      return `There's no sign-in of ${name} in that.`;
    }
    case "signed_out": {
      return `${name} doesn't take this sign-in here. It may be over, or tied to your browser. Reload the page there, check that you're signed in, and hand it over again.`;
    }
    case "not_checked": {
      return `iii couldn't find out whether ${name} takes it. Nothing was connected; try again later.`;
    }
    default: {
      return why satisfies never;
    }
  }
};

/** Has connect try a sign-in. It never fails: why nothing came of it is an answer too. */
export const handOver = consoleRuntime.fn<HandedOver>()(
  ({ text, ...at }) =>
    Effect.gen(function* handingOver() {
      const { value = "" } = text;
      text.value = undefined;
      const read = readOwnSignIn(value, at.hosts);
      const unread = whyNotRead(read, at);
      if (unread !== undefined || read.kind !== "read") {
        return { said: unread ?? NOT_ANSWERED } satisfies OwnAnswer;
      }
      const input: Mutable<typeof ownSignInFn.input.Type> = {
        secret_cookies: read.cookies,
        service: at.service,
      };
      if (at.account !== undefined) {
        input.account = at.account;
      }
      if (at.appAccount !== undefined) {
        input.app_account = at.appAccount;
      }
      if (at.origin !== undefined) {
        input.origin = at.origin;
      }
      yield* requireConnected;
      const answer = yield* call(ownSignInFn, input, { timeout: TRY_TIMEOUT });
      if (answer.outcome === "refused") {
        return { said: refusedWords(answer.why, at) } satisfies OwnAnswer;
      }
      const { account, before, name, sign_in: signIn } = answer;
      const whose = { account, before, signIn };
      return {
        whose: name === undefined ? whose : { ...whose, name },
      } satisfies OwnAnswer;
    }).pipe(
      Effect.map((answer): OwnAnswer => answer),
      Effect.catchTag("SignInFailed", ({ message }) =>
        Effect.succeed<OwnAnswer>({ said: message })
      ),
      Effect.catchTag("ConsoleNotConnected", () =>
        Effect.succeed<OwnAnswer>({ said: NOT_CONNECTED })
      ),
      Effect.orElseSucceed((): OwnAnswer => ({ said: NOT_ANSWERED }))
    ),
  { concurrent: true }
);

/** Which brought sign-in an answer is to. */
interface OwnOpen {
  readonly account: string;
  readonly service: string;
  readonly signIn: string;
}

/** What came of the yes: connected, no longer waited for, or nobody knows. */
export type OwnEnd = "connected" | "over" | "unknown";

/**
 * The person's yes. An answer that never came is no no: connect may have connected the account all
 * the same, so the lists are read again, which say it.
 */
export const sayYes = consoleRuntime.fn<OwnOpen & { readonly at: OwnAt }>()(
  ({ account, at, service, signIn }) =>
    Effect.gen(function* yes() {
      const input: Mutable<typeof ownSignInYesFn.input.Type> = {
        account,
        service,
        sign_in: signIn,
      };
      if (at.account !== undefined) {
        input.named = true;
      }
      if (at.appAccount !== undefined) {
        input.app_account = at.appAccount;
      }
      const end = yield* call(ownSignInYesFn, input, {
        timeout: YES_TIMEOUT,
      }).pipe(
        Effect.map(({ connected }): OwnEnd =>
          connected ? "connected" : "over"
        ),
        Effect.orElseSucceed((): OwnEnd => "unknown")
      );
      const registry = yield* AtomRegistry;
      registry.refresh(snapshot);
      return end;
    }),
  { concurrent: true }
);

/** A no, or nobody there any more: it is forgotten, and everything stays as it was. */
export const sayNo = consoleRuntime.fn<OwnOpen>()(
  ({ account, service, signIn }) =>
    call(
      ownSignInNoFn,
      { account, service, sign_in: signIn },
      { timeout: YES_TIMEOUT }
    ).pipe(
      // Swallowed on purpose: one that is not dropped here is forgotten by itself after ten minutes.
      Effect.ignore
    ),
  { concurrent: true }
);

/** What came of a call for a service whose own worker signs it in: said only where nothing did. */
export interface StepEnd {
  readonly said?: string;
}

/** What came of handing one over: which one its worker has now, to drop it where nobody waits. */
interface Handed extends StepEnd {
  readonly mark?: string;
}

/**
 * Hands the worker what was pasted or chosen. The sign-in started next uses it: nothing is signed
 * in by this alone. It never fails: why nothing was taken is an answer too.
 */
export const bringToSteps = consoleRuntime.fn<
  Pick<OwnAt, "hosts" | "name" | "service"> & Pick<HandedOver, "text">
>()(
  ({ text, ...at }) =>
    Effect.gen(function* bringing() {
      const { value = "" } = text;
      text.value = undefined;
      const read = readOwnSignIn(value, at.hosts);
      const unread = whyNotRead(read, at);
      if (unread !== undefined || read.kind !== "read") {
        return { said: unread ?? NOT_ANSWERED };
      }
      yield* requireConnected;
      const answer = yield* call(
        stepsBring,
        { secret_cookies: read.cookies, service: at.service },
        { timeout: YES_TIMEOUT }
      );
      if ("brought" in answer) {
        return answer.mark === undefined ? {} : { mark: answer.mark };
      }
      const { why } = "refused" in answer ? answer.refused : answer.unavailable;
      return { said: why };
    }).pipe(
      Effect.map((end): Handed => end),
      Effect.catchTag("ConsoleNotConnected", () =>
        Effect.succeed<Handed>({ said: NOT_CONNECTED })
      ),
      Effect.orElseSucceed((): Handed => ({ said: NOT_ANSWERED }))
    ),
  { concurrent: true }
);

/** One that was handed over and that nobody waits for: its worker forgets exactly that one. */
export const dropAtSteps = consoleRuntime.fn<{
  readonly mark: string;
  readonly service: string;
}>()(
  (input) =>
    // Swallowed on purpose: the worker drops it by itself within a quarter of an hour.
    call(stepsDropBrought, input).pipe(Effect.ignore),
  { concurrent: true }
);

/** The person's answer to whose account a service's own worker signed in; the list is read again. */
export const confirmAtSteps = consoleRuntime.fn<{
  readonly account: string;
  readonly service: string;
  /** Which one the person saw: their answer counts for no other. */
  readonly sign_in: string;
  readonly yes: boolean;
}>()(
  (input) =>
    Effect.gen(function* confirming() {
      const end = yield* call(stepsConfirm, input, {
        timeout: YES_TIMEOUT,
      }).pipe(
        Effect.map((answer): StepEnd => {
          if ("refused" in answer) {
            return { said: answer.refused.why };
          }
          return "unavailable" in answer
            ? { said: answer.unavailable.why }
            : {};
        }),
        Effect.orElseSucceed((): StepEnd => ({
          said: "iii didn't answer, so your answer may not have counted. Try again.",
        }))
      );
      const registry = yield* AtomRegistry;
      registry.refresh(stepRows);
      return end;
    }),
  { concurrent: true }
);
