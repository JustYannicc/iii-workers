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

const validateReview = (review: ProviderReview, host: string) => {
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

/** Confirm on Connections before opening a tab. Cancellation never requests a sign-in URL. */
export const openProvider = async (
  action: Action,
  browser: Opener,
  confirm: ConfirmProvider,
  ask: (
    input: typeof signInTab.input.Type
  ) => Promise<typeof signInTab.output.Type>
) => {
  const review = action.first ?? (await ask(action.input));
  if (
    !("confirm" in review) ||
    review.service !== action.input.service ||
    (action.input.account !== undefined &&
      action.input.account !== review.account)
  ) {
    throw new SaidHere({ message: GENERIC });
  }
  if (action.first === undefined) {
    validateReview(review, browser.host);
    const changes = review.moves.map(
      ({ name, from, to }) => `${name} moved from ${from} to ${to}.`
    );
    const accepted = await confirm({
      title: `Sign in at ${review.address}?`,
      description: [
        `Connect ${review.services.join(", ")} as ${review.account} using ${review.client}.`,
        ...changes,
      ].join(" "),
      confirmLabel: "Continue",
    });
    if (!accepted) {
      return;
    }
  }
  return await openSignIn(
    action,
    {
      signIn: async (input) => {
        validateReview(review, browser.host);
        const confirmed = { ...input, confirm: review.confirm };
        const started = await ask(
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
