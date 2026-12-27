// What an account's row says is wrong with it: whole sentences for a person. Connect names the trouble
// (`trouble`) and the page has a sentence for each; what the service answered stays in connect's log
// and in `last_error`, for agents. No sentence tells the person to do what their row doesn't offer, so
// whoever draws the row says what it does.
import type { listServices } from "../../src/contracts.ts";
import type { Account } from "./suites.ts";

type Entry = (typeof listServices.output.Type)["services"][number];

/** What of a service these words need. */
export type NamedService = Pick<Entry, "key_labels" | "suite_name" | "takes">;

/** What is there on the account's row for the person to press. */
export interface Offers {
  /** The form the client secret of the app the account signed in with is given in. */
  readonly appSetup: boolean;
  /** The name of the row that has that form, where it isn't the account's own. */
  readonly appSetupOn?: string | undefined;
  readonly checkNow: boolean;
  /** Signing in again, or for a key, pasting another. */
  readonly signInAgain: boolean;
}

/** What the person gave for the account, and how they give another. */
interface Given {
  /** What to give in place of one that lacks an access. */
  readonly allowed: string;
  readonly another: string;
  readonly what: string;
}

const SIGN_IN: Given = {
  allowed: "sign in again and allow that access",
  another: "sign in again",
  what: "sign-in",
};
const KEY: Given = {
  allowed: "paste a key that has that access",
  another: "paste a new key",
  what: "key",
};
const CLIENT: Given = {
  allowed: "give a client ID and secret that have that access",
  another: "give them again",
  what: "client ID and secret",
};

const givenOf = ({ key_labels: labels, takes }: NamedService): Given => {
  if (takes !== "key") {
    return SIGN_IN;
  }
  return labels === undefined ? KEY : CLIENT;
};

const asStart = (words: string): string =>
  `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

/** The sentences that hold, in one line. */
const line = (...sentences: readonly (string | false)[]): string =>
  sentences.filter((sentence) => sentence !== false).join(" ");

interface Told {
  readonly account: Account;
  readonly given: Given;
  readonly name: string;
  readonly offers: Offers;
}

/** What the person can do about a refusal connect makes no more checks of: each costs something. */
const lastWays = ({ name, offers }: Told, another: string): string | false => {
  const check = `check it here once that is sorted out at ${name}.`;
  if (offers.signInAgain) {
    return offers.checkNow
      ? `${asStart(another)}, or ${check}`
      : `${asStart(another)}.`;
  }
  return offers.checkNow && asStart(check);
};

/** A refusal, whether iii asks again, and what else the person can give. */
const refusal = (told: Told, refused: string, another: string): string => {
  const { account, offers } = told;
  // One that needs its person is checked no more until they give it.
  if (account.status === "needs_sign_in") {
    return line(refused, offers.signInAgain && `${asStart(another)}.`);
  }
  return account.check_ended === true
    ? line(refused, lastWays(told, another))
    : line(
        refused,
        "iii asks again by itself.",
        offers.signInAgain && `If it stays this way, ${another}.`
      );
};

const refusedWords = (told: Told): string =>
  refusal(
    told,
    `${told.name} refuses this ${told.given.what}.`,
    told.given.another
  );

const unpaidWords = ({ account, name, offers }: Told): string => {
  const unpaid = `${name} wants a payment before it answers. Sort that out at ${name}`;
  if (account.check_ended !== true) {
    return `${unpaid}. iii asks again by itself.`;
  }
  return offers.checkNow ? `${unpaid}, then check it here.` : `${unpaid}.`;
};

const TROUBLES: Record<
  NonNullable<Account["trouble"]>,
  (told: Told) => string
> = {
  access_missing: (told) =>
    refusal(
      told,
      `${told.name} doesn't allow what iii needs with this account.`,
      told.given.allowed
    ),
  app_secret_missing: ({ name, offers }) =>
    line(
      `iii no longer has the client secret of ${name}'s app.`,
      offers.appSetup && "Give it again.",
      offers.appSetupOn !== undefined &&
        `Give it again for ${offers.appSetupOn}, under OAuth apps.`
    ),
  awaits_launch: () =>
    "The key is saved. Whether it works shows the next time iii's browser starts with it.",
  key_refused: ({ given, name, offers }) =>
    line(
      `${name} doesn't accept this ${given.what}.`,
      offers.signInAgain && `${asStart(given.another)}.`
    ),
  key_replacing: ({ given, name }) =>
    `iii is replacing this ${given.what} at ${name} and doesn't know yet whether it worked. It checks by itself.`,
  launch_downloading: ({ name }) =>
    `${name} was still downloading the last time iii's browser started, so it didn't run. Once the download is done, it runs from the browser's next start.`,
  launch_failed: ({ name }) =>
    `${name} didn't start the last time iii's browser launched it. The browser tries again at its next start.`,
  renewal_refused: (told) => {
    if (told.given !== SIGN_IN) {
      return refusedWords(told);
    }
    const again = `${told.name} keeps refusing to renew this sign-in. iii asks again every hour`;
    return told.offers.signInAgain
      ? `${again}; signing in again fixes it at once.`
      : `${again}.`;
  },
  // The sign-in or key, or the client secret of its app: connect says the same of both.
  saved_unreadable: () =>
    "iii isn't allowed to read what's saved for this account, so it can't check it. Whoever runs this server needs to allow that.",
  sign_in_check_refused: ({ name, offers }) =>
    line(
      `${name} refused the check of this sign-in.`,
      offers.signInAgain && "Try signing in again later."
    ),
};

/**
 * Why an account needs the person, as connect says it. Its reasons say what to do, so where the row
 * doesn't offer that, only that it no longer works; but for a sign-in that waits to be confirmed,
 * and an address the server doesn't allow, which are about neither.
 */
const reasonWords = ({ account, given, offers }: Told): string | undefined => {
  const { not_confirmed: unconfirmed, reason, site_blocked: blocked } = account;
  return reason === undefined ||
    offers.signInAgain ||
    unconfirmed === true ||
    blocked === true
    ? reason
    : `This ${given.what} no longer works.`;
};

/** What is wrong with an account of a service, in one line under it; none while nothing is. */
export const accountWords = (
  service: NamedService,
  account: Account,
  offers: Offers
): string | undefined => {
  const told: Told = {
    account,
    given: givenOf(service),
    name: service.suite_name,
    offers,
  };
  // An address the server doesn't allow comes first: no other key or sign-in would help.
  if (account.trouble !== undefined && account.site_blocked !== true) {
    return TROUBLES[account.trouble](told);
  }
  if (account.status === "needs_sign_in") {
    return reasonWords(told);
  }
  if (account.proof === "refused") {
    return refusedWords(told);
  }
  if (account.proof === "unpaid") {
    return unpaidWords(told);
  }
  // A connect from before proofs says only here that a check failed.
  return account.proof === undefined && account.last_error !== undefined
    ? `${told.name} couldn't be checked just now.`
    : undefined;
};
