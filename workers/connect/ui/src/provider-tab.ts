import type { useConfirm } from "@iii-dev/console-ui";

import type { signIn, signInTab } from "../../src/contracts.ts";
import { signInAddress } from "../../src/sign-in-address.ts";
import { GENERIC, SaidHere } from "./failure-words.ts";
import { openSignIn } from "./sign-in-tab.ts";
import type { Opener } from "./sign-in-tab.ts";
import type { Action, ProviderReview } from "./suites.ts";

export type ConfirmProvider = ReturnType<typeof useConfirm>["confirm"];

const providerAddress = (
  link: typeof signIn.output.Type,
  review: ProviderReview,
  service: string,
  host: string
) => {
  const target = signInAddress(link.url, host);
  if ("why" in target) {
    return target;
  }
  if (
    link.account !== review.account ||
    link.service !== service ||
    target.origin !== review.address ||
    target.username !== "" ||
    target.password !== "" ||
    target.hash !== "" ||
    target.pathname.endsWith("/connect/start") ||
    (review.registration !== null &&
      target.searchParams.get("client_id") !== review.registration.id) ||
    target.searchParams.get("redirect_uri") !== review.callback ||
    target.searchParams.get("response_type") !== "code" ||
    target.searchParams.get("code_challenge_method") !== "S256" ||
    (target.searchParams.get("state") ?? "") === "" ||
    (target.searchParams.get("code_challenge") ?? "") === ""
  ) {
    return { why: GENERIC };
  }
  return target;
};

const validateReview = (review: ProviderReview, host: string | undefined) => {
  const callback = signInAddress(review.callback, host);
  if ("why" in callback) {
    throw new SaidHere({ message: callback.why });
  }
  const destination = signInAddress(review.address, host);
  if (
    "why" in destination ||
    destination.origin !== review.address ||
    callback.username !== "" ||
    callback.password !== "" ||
    callback.search !== "" ||
    callback.hash !== "" ||
    !callback.pathname.endsWith("/connect/callback")
  ) {
    throw new SaidHere({ message: GENERIC });
  }
};

export interface ProviderCheck {
  pending?: { readonly client: string; readonly callback: string };
  readonly confirm: ConfirmProvider;
  readonly registered: Map<string, string>;
  readonly ask: (
    input: typeof signInTab.input.Type
  ) => Promise<typeof signInTab.output.Type>;
}

/** Only a client registered by hand needs confirmation. The server resolves defaults and bindings. */
export const reviewProvider = async (
  action: Action,
  provider: ProviderCheck,
  externalHost?: string
) => {
  const { confirm, registered, ask } = provider;
  const review = action.first ?? (await ask(action.input));
  if (
    !("confirm" in review) ||
    review.service !== action.input.service ||
    (action.input.account !== undefined &&
      action.input.account !== review.account)
  ) {
    throw new SaidHere({ message: GENERIC });
  }
  // The Browser panel returns to the engine's own machine. Only an external tab
  // needs to reach the callback from the console host.
  validateReview(review, externalHost);
  const app = review.registration;
  const key =
    app === null
      ? undefined
      : JSON.stringify([review.address, app.ref, app.id]);
  const check = key !== undefined && registered.get(key) !== review.callback;
  if (check || (externalHost !== undefined && action.first === undefined)) {
    const changes = review.moves.map(
      ({ name, from, to }) => `${name} moved from ${from} to ${to}.`
    );
    const accepted = await confirm({
      title: `Sign in at ${review.address}?`,
      description: [
        `Connect ${review.services.join(", ")} as ${review.account} using ${review.client}.`,
        ...changes,
        check
          ? `Confirm that client ${app?.id} allows this exact redirect URI for sign-in now: ${review.callback}`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      confirmLabel: check ? "This URI is allowed" : "Continue",
    });
    if (!accepted) {
      return;
    }
  }
  if (key !== undefined) {
    // A provider can reject the URI without ever calling back. Only a completed
    // attempt can restore this client's confirmation for another sign-in.
    registered.delete(key);
    provider.pending = { client: key, callback: review.callback };
  }
  return review;
};

/** Cancellation never requests a provider URL or opens a tab. */
export const openProvider = async (
  action: Action,
  browser: Opener,
  provider: ProviderCheck
) => {
  const review = await reviewProvider(action, provider, browser.host);
  if (review === undefined) {
    return;
  }
  return await openSignIn(
    action,
    {
      signIn: async (input) => {
        const confirmed = { ...input, confirm: review.confirm };
        const started = await provider.ask(
          action.replace === undefined
            ? confirmed
            : { ...confirmed, replace: action.replace }
        );
        if (!("url" in started)) {
          throw new SaidHere({ message: GENERIC });
        }
        return started;
      },
    },
    browser,
    (link) => providerAddress(link, review, action.input.service, browser.host)
  );
};
