// What a suite's row says it needs next, in one sentence: a plain function of the row, so the
// page's words are tested without drawing it.
import { heldDeclared } from "./declared.ts";
import { done, uncheckedLine } from "./look.ts";
import { fieldName } from "./site.ts";
import { givenSite } from "./suites.ts";
import type { SuiteRow } from "./suites.ts";

/** What a suite says it needs next, in one sentence, or nothing while it works as it is. */
export const nextStep = (suite: SuiteRow): string | null => {
  // A held declared row, or one whose copy's name holds a key no paste replaces, has nothing for
  // the person to do: its own line says so.
  if (heldDeclared(suite) || suite.declared?.keptUnreadable === true) {
    return null;
  }
  if (suite.notYet !== undefined) {
    return suite.notYet;
  }
  if (suite.needsApp !== undefined) {
    return suite.accounts.length === 0
      ? `${suite.name} wants an app of yours first. Set it up once, then connect.`
      : `Set up the ${suite.name} app here to sign in again.`;
  }
  // A key given once has no account to link: its declared lines say where it stands.
  if (suite.accounts.length > 0 || suite.declared?.kind === "one_time") {
    return uncheckedLine(suite);
  }
  // A web account's sign-in that cannot start now: why, and no button that cannot work.
  if (suite.cannotStart !== undefined) {
    return `Cannot connect right now. ${suite.cannotStart.message}`;
  }
  if (suite.otherWays?.some(done) === true) {
    return null;
  }
  return firstStep(suite);
};

/** Where a first sign-in goes, as the row says it: the site, or the provider's host. */
const signInPlace = (suite: SuiteRow): string => {
  const app = suite.clients?.find((client) => client.isDefault);
  const address = app?.firstSignIns?.[0]?.address;
  const place =
    givenSite(suite) ??
    (address !== undefined && URL.canParse(address)
      ? new URL(address).host
      : undefined);
  return place === undefined ? "" : ` at ${place}`;
};

const firstStep = (suite: SuiteRow): string => {
  if (suite.keyHere?.saved === true) {
    return `You saved your ${suite.name} key here before. Connect it, or paste a new one.`;
  }
  if (suite.keyHere?.savedUnusable === true) {
    return `The ${suite.name} key you saved before can't be used here: a key goes only where it was given. Paste it again.`;
  }
  if (suite.keyHere !== undefined) {
    if (suite.keyHere.labels !== undefined) {
      const { user, key } = suite.keyHere.labels;
      return `Give the ${user} and ${key} to connect ${suite.name}.`;
    }
    if (suite.keyHere.site !== undefined) {
      return `No key linked yet. Give ${fieldName(suite.keyHere.site)} and the ${suite.name} key.`;
    }
    if (
      suite.alternative === true &&
      suite.keyHere.keyFrom?.how !== undefined
    ) {
      return suite.keyHere.keyFrom.how;
    }
    // A declared key is the one its declaration names, whatever kind of key it is.
    return suite.declared === undefined
      ? `No key linked yet. Give the ${suite.name} API key.`
      : `No key linked yet. Give the ${suite.name} key.`;
  }
  if (suite.clients?.some((client) => client.usable) === true) {
    return `The app is saved. Now sign in${signInPlace(suite)}.`;
  }
  return suite.takes === "key"
    ? "No key linked yet. Give the key to connect it."
    : "No account connected yet. Connect one so iii can use it.";
};

/**
 * Which buttons a row offers: none for a held declared row (no key to paste, nothing to connect)
 * or a row that cannot start; the first account's; another account's; or setting the app up.
 */
export const rowOffers = (
  suite: SuiteRow
): "none" | "first" | "another" | "set-up" => {
  // Held, or a key kept where the copy goes that no paste here replaces: nothing to offer.
  if (heldDeclared(suite) || suite.declared?.keptUnreadable === true) {
    return "none";
  }
  if (suite.notYet !== undefined || suite.cannotStart !== undefined) {
    return "none";
  }
  if (suite.accounts.length === 0) {
    return "first";
  }
  // Another account can sign in only once the app is set.
  return suite.needsApp === undefined ? "another" : "set-up";
};

/**
 * What a sign-in gives iii, said before the person approves it: on a row whose first account can be
 * connected, and wherever a code waits. Nothing for a sign-in that asks for less than everything.
 */
export const rightsWords = (
  suite: SuiteRow,
  waiting: boolean
): string | undefined => {
  if (
    suite.actsAsPerson === undefined ||
    !(waiting || rowOffers(suite) === "first")
  ) {
    return;
  }
  return suite.actsAsPerson.deletes_repositories
    ? `iii can then do everything you can on ${suite.name}, deleting repositories included.`
    : `iii can then act as you everywhere on ${suite.name}.`;
};
