// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts), typed failures included,
// and waits up to two minutes: the first listing reads every account's roles, and a check makes
// several requests to AWS's MCP server.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { consoleRuntime, failureOf, noAnswer, query } from "iii-effect-ui";
import { call } from "iii-effect/client";
import type { FunctionSpec } from "iii-effect/contract";

import {
  AccountNotFound,
  ServiceUnavailable,
  SignInRequired,
  checkAccess,
  listAccounts,
  onAccountsChanged,
  refreshAccounts,
  setDefault,
  setProduction,
  signInState,
  startSignIn,
} from "../../src/contracts.ts";

const TIMEOUT = "2 minutes";

// After adding another sign-in, read and act on that one even if the default is still the first.
const selected = Atom.make<{ readonly account?: string }>({});

// A cached listing can still be readable when a request discovers an expired sign-in.
export const signInNeeded = Atom.make<
  AccountNotFound | SignInRequired | undefined
>(undefined);

export const requiresPerson = (
  failure: Error | undefined
): failure is AccountNotFound | SignInRequired =>
  failure instanceof AccountNotFound || failure instanceof SignInRequired;

/** Calling a function as an atom, as iii-effect-ui's `action`, with the page's wait. */
const timedAction = <I, O, E extends Error>(contract: FunctionSpec<I, O, E>) =>
  consoleRuntime.fn<I>()((input, get) =>
    call(
      contract,
      { ...get.registry.get(selected), ...input },
      { timeout: TIMEOUT }
    ).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if (requiresPerson(failure)) {
            get.set(signInNeeded, failure);
          }
        })
      )
    )
  );

/**
 * The sign-in's accounts, roles, marks and default. Read again whenever they may have changed,
 * wherever that ran: a refresh, the scheduled check, a role a call found changed, a change of the
 * default or a mark.
 */
const listing = query(
  listAccounts,
  (get) => get(selected),
  [
    refreshAccounts,
    setDefault,
    setProduction,
    onAccountsChanged,
    "aws::accounts::check",
  ],
  {
    // The input is which sign-in is chosen, by its name.
    remember: true,
    timeout: TIMEOUT,
    unavailable: (failure) =>
      noAnswer(failure) || failure instanceof ServiceUnavailable,
  }
);

/** The listing. A fresh one also settles what a request found out about the sign-in. */
export const accounts = Atom.transform(listing, (get, read) => {
  get.subscribe(read, (result) => {
    if (AsyncResult.isSuccess(result) && !result.waiting) {
      get.set(signInNeeded, undefined);
    }
  });
  return get(read);
});

/** Never the previous sign-in's accounts during a switch. After a read that got no answer they stay. */
export const shownAccounts = Atom.make((get) => {
  const last = Option.getOrUndefined(AsyncResult.value(get(accounts)));
  const { account } = get(selected);
  return account !== undefined && last?.sign_in !== account ? undefined : last;
});

// Account checks can return another sign-in. Keep the submitted form through
// verification and any failure until the person dismisses it or connects.
type Form =
  | { readonly kind: "new" }
  | { readonly kind: "renew"; readonly account: string };
const activeForm = Atom.make<Form | undefined>(undefined);

export const signInPrompt = Atom.make((get) => {
  const active = get(activeForm);
  if (active !== undefined) {
    return active;
  }
  const issue = failureOf(get(accounts)) ?? get(signInNeeded);
  if (issue instanceof SignInRequired) {
    return { kind: "renew", account: issue.account } as const;
  }
  if (!(issue instanceof AccountNotFound)) {
    return;
  }
  return issue.available.length > 0
    ? ({ kind: "choose", names: issue.available } as const)
    : ({ kind: "new" } as const);
});

export const chooseSignIn = Atom.fnSync<string>()((account, get) => {
  get.set(signInNeeded, undefined);
  get.set(selected, { account });
});

/** Read the accounts and roles again from AWS. */
export const refreshNow = timedAction(refreshAccounts);

/** Save or clear the default account and role. */
export const saveDefault = timedAction(setDefault);

/** Mark an account as production or not. */
export const markProduction = timedAction(setProduction);

/** One read as exactly an account and role, one per account, so each row keeps its own answer. */
export const checkRole = Atom.family((_accountId: string) =>
  timedAction(checkAccess)
);

// A renewal and a new sign-in never share typed values.
const formKey = Atom.make((get) => {
  const prompt = get(signInPrompt);
  return prompt?.kind === "renew" ? `renew:${prompt.account}` : prompt?.kind;
});

const formField = () =>
  Atom.writable<string, string>(
    (get) => {
      get(formKey);
      return "";
    },
    (ctx, value) => {
      ctx.setSelf(value);
    }
  );

export const startUrl = formField();
export const region = formField();

/**
 * What the form sends: the account it renews, or none for a new sign-in, which gets the next free
 * name from connect.
 */
export const asTyped = (
  portal: string,
  where: string,
  renew: string | undefined
): typeof startSignIn.input.Type => {
  const input =
    where.trim() === ""
      ? { start_url: portal }
      : { region: where, start_url: portal };
  return renew === undefined
    ? input
    : { ...input, account: renew, again: true };
};
export const challenge = Atom.make<typeof startSignIn.output.Type | undefined>(
  undefined
);

// Connect owns expiry. Limit how long a page can poll an unresponsive or stuck service
// without comparing the browser's clock with the server's.
const follow = (attempt: string) =>
  Effect.gen(function* polling() {
    for (;;) {
      const result = yield* call(signInState, { attempt });
      if (result.state !== "waiting") {
        return result;
      }
      yield* Effect.sleep("3 seconds");
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "30 minutes",
      orElse: () =>
        Effect.fail(
          new ServiceUnavailable({
            service: "aws",
            reason:
              "The page stopped checking after 30 minutes. Check the sign-in again.",
          })
        ),
    })
  );

/** A click starts once. Only the state read repeats, for as long as the page shows the code. */
const connecting = consoleRuntime.fn<typeof startSignIn.input.Type>()(
  (input, get) =>
    Effect.gen(function* signingIn() {
      get.set(
        activeForm,
        input.again === true && input.account !== undefined
          ? { kind: "renew", account: input.account }
          : { kind: "new" }
      );
      const started = yield* call(startSignIn, input, { timeout: TIMEOUT });
      get.set(challenge, started);
      const result = yield* follow(started.attempt);
      if (result.state === "connected") {
        get.set(selected, { account: result.account ?? started.account });
        get.set(signInNeeded, undefined);
        get.set(activeForm, undefined);
      }
      return result;
    }).pipe(
      // A failed read ends the attempt too, so its code never stays on the page.
      Effect.ensuring(
        Effect.sync(() => {
          get.set(challenge, undefined);
        })
      )
    )
);

// An interrupted run's atom context is gone before its finalizers run, so a new submit or a reset
// drops the shown code here, before the run it replaces is stopped.
export const connectAws = Atom.writable(
  (get) => get(connecting),
  (
    ctx,
    value:
      | typeof startSignIn.input.Type
      | typeof Atom.Reset
      | typeof Atom.Interrupt
  ) => {
    Atom.batch(() => {
      ctx.set(challenge, undefined);
      ctx.set(connecting, value);
    });
  }
);

export const dismissSignIn = Atom.fnSync<undefined>()((_input, get) => {
  get.set(connectAws, Atom.Reset);
  get.set(activeForm, undefined);
});
