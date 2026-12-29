// The state of an account connect keeps, and the one thing to press, from what connect says of it. The
// rules ask what the account and its service have, never which service it is.
import { whyAsked } from "../asked-words.ts";
import {
  canReconnect,
  cantCheck,
  declaredAccountLine,
  takesNoKey,
  waitsOnSignIn,
} from "../declared.ts";
import { appOf, canCheckNow, noteOf, unprovenLine, waits } from "../look.ts";
import { failsUntilFixed, proven, wantedNow } from "../suites.ts";
import type { AccountRow, Mutable, SuiteRow } from "../suites.ts";
import type { Fix, Status } from "./status.ts";

const SIGN_IN: Fix = { does: "sign-in" };
const CHECK: Fix = { does: "check" };
const CONFIRM: Fix = { does: "confirm" };
const GIVE_SECRET: Fix = { does: "app" };
const PART: Fix = { does: "part" };

const errorOf = (said: string, fix?: Fix): Status =>
  fix === undefined ? { said, state: "error" } : { fix, said, state: "error" };

/**
 * An error of an account that was taken all the same: a new key or sign-in changes nothing, unless
 * its service refuses it besides.
 */
const savedBut = (
  suite: SuiteRow,
  row: AccountRow,
  said: string,
  fix?: Fix
): Status => {
  if (!failsUntilFixed(row)) {
    return { ...errorOf(said, fix), saved: true };
  }
  const refused = noteOf(suite, row);
  return refused === undefined
    ? errorOf(said, fix)
    : { ...errorOf(said, fix), refused };
};

/**
 * Whether it can be signed in again; a site that is not ready now, or an app that is gone, says so
 * once that is asked for.
 */
const signsInAgain = (
  { cannotStart: _cannotStart, ...suite }: SuiteRow,
  row: AccountRow
): boolean =>
  canReconnect(suite, row) ||
  (suite.needsApp !== undefined && !takesNoKey(suite, row));

/** What keeps a working account of a declared service from being used, if anything does. */
const heldBack = (suite: SuiteRow, row: AccountRow): Status | undefined => {
  const said = declaredAccountLine(suite, row);
  if (said === undefined) {
    return;
  }
  if (row.review !== undefined) {
    const { url } = row.review;
    return savedBut(
      suite,
      row,
      said,
      url === undefined ? undefined : { does: "allow", url }
    );
  }
  if (waitsOnSignIn(row)) {
    return canReconnect(suite, row)
      ? { fix: SIGN_IN, state: "needs_sign_in" }
      : errorOf(said);
  }
  return savedBut(
    suite,
    row,
    said,
    row.deliveryPending === true || row.notUsedBy !== undefined
      ? CHECK
      : undefined
  );
};

const lastWorked = ({ seenAt }: AccountRow): Pick<Status, "workedAt"> =>
  seenAt === undefined ? {} : { workedAt: Date.parse(seenAt) };

/**
 * What there is to press while its app's secret is gone, which every sign-in through it needs: the
 * app's form, or nothing where another row has that app, which its line names. `other` where the
 * app is not known, or nothing is gone.
 */
const secretFix = (
  suite: SuiteRow,
  row: AccountRow,
  other: () => Fix | undefined
): Fix | undefined => {
  if (row.trouble !== "app_secret_missing") {
    return other();
  }
  if (appOf(suite, row) !== undefined) {
    return GIVE_SECRET;
  }
  return suite.appSetupOn === undefined ? other() : undefined;
};

/** What there is to press for what is wrong, where something other than a check helps. */
const fixOf = (suite: SuiteRow, row: AccountRow): Fix | undefined => {
  // Paid for at the service, what iii may not read is for whoever runs the server, and another key
  // does not start a program.
  if (
    row.proof === "unpaid" ||
    row.trouble === "saved_unreadable" ||
    row.trouble === "launch_downloading" ||
    row.trouble === "launch_failed"
  ) {
    return;
  }
  const helps = failsUntilFixed(row) || row.trouble === "app_secret_missing";
  return helps && signsInAgain(suite, row) ? SIGN_IN : undefined;
};

/** The most services named in the line; from one more on, it counts the rest. */
const NAMED = 3;

const listed = (names: readonly string[]): string => {
  const shown = names.length > NAMED ? names.slice(0, NAMED - 1) : names;
  const rest = names.length - shown.length;
  const parts = rest === 0 ? shown : [...shown, `${rest} more`];
  const last = parts.at(-1) ?? "";
  return parts.length < 2
    ? last
    : `${parts.slice(0, -1).join(", ")} and ${last}`;
};

/**
 * An account that is signed in, with services that cannot work: their APIs are switched off at the
 * provider, which only who owns the project of the app iii signs in with can change.
 */
const switchedOff = ({
  names,
  url,
}: NonNullable<AccountRow["apisOff"]>): Pick<Status, "fix" | "said"> => {
  const one = names.length === 1;
  const off = `${listed(names)} can't work yet: ${one ? "its API is" : "their APIs are"} switched off in the project of the app iii signs in with.`;
  const it = one ? "it" : "them";
  return url === undefined
    ? { said: `${off} Whoever owns that project can switch ${it} on there.` }
    : {
        fix: { does: "switch-on", url },
        said: `${off} Switch ${it} on with the account that owns that project. It can take a few minutes.`,
      };
};

/** What a real request to the service last showed. */
const provenStatus = (suite: SuiteRow, row: AccountRow): Status => {
  const said = noteOf(suite, row);
  const status: Mutable<Status> = lastWorked(row);
  const fix =
    secretFix(suite, row, () => fixOf(suite, row)) ??
    // A working account has its check beside the time of the last one.
    (!proven(row) && canCheckNow(suite, row) ? CHECK : undefined);
  if (fix !== undefined) {
    status.fix = fix;
  }
  if (said !== undefined) {
    status.said = said;
  }
  if (failsUntilFixed(row)) {
    return { ...status, state: "error" };
  }
  if (row.apisOff !== undefined) {
    // Without its app's secret the whole sign-in ends soon: that comes first.
    if (row.trouble === "app_secret_missing") {
      return { ...status, state: "error" };
    }
    return {
      ...switchedOff(row.apisOff),
      apis: true,
      saved: true,
      state: "error",
    };
  }
  if (proven(row)) {
    if (row.useChecking === true) {
      // When it was last checked is not said beside it. What is wrong besides is.
      const { workedAt: _workedAt, ...besides } = status;
      return { ...besides, state: "checking" };
    }
    status.state = "connected";
    // What stops its checks is said beside it.
    if (row.trouble === "saved_unreadable") {
      status.stopped = true;
    } else if (row.proof === "unreachable") {
      status.unanswered = true;
    }
    // The account works: only what belongs to it has ended, which its line says with its button.
    return row.partEnded === undefined || status.fix !== undefined
      ? status
      : { ...status, fix: PART, said: row.partEnded.said };
  }
  if (row.proof === "checking") {
    return { state: "checking" };
  }
  status.said ??= unprovenLine(suite, row);
  if (
    row.proof === "unreachable" &&
    row.checkEnded !== true &&
    row.trouble === undefined
  ) {
    // It is asked again by itself: nothing to press while that goes on.
    return { said: status.said, state: "checking" };
  }
  return status;
};

/**
 * An account's state. The order is the rule: what only the person can do comes first, then what
 * keeps the account from being used, then what a real request to the service last showed.
 */
export const statusFrom = (suite: SuiteRow, row: AccountRow): Status => {
  if (row.unsaid === true) {
    return {};
  }
  // An account that still works goes on saying so while it signs in again.
  if (row.openSignIn !== undefined && waits(row)) {
    return {
      state: row.openSignIn.checking === true ? "checking" : "needs_sign_in",
    };
  }
  // A service that takes no new sign-in says nothing of one that works.
  if (
    row.siteBlocked === true ||
    (suite.notYet !== undefined && !proven(row))
  ) {
    return errorOf(
      noteOf(suite, row) ??
        suite.notYet ??
        `${suite.name} refuses this account.`
    );
  }
  if (row.unconfirmed !== undefined) {
    if (row.kept?.checking === true) {
      return { state: "checking" };
    }
    return errorOf(`${suite.name} did not confirm the sign-in.`, CONFIRM);
  }
  if (row.needsPerson) {
    const fix = secretFix(suite, row, () =>
      signsInAgain(suite, row) ? SIGN_IN : undefined
    );
    return fix === undefined
      ? { state: "needs_sign_in" }
      : { fix, state: "needs_sign_in" };
  }
  const wanted = row.inputs.find(wantedNow);
  if (wanted !== undefined) {
    return savedBut(suite, row, whyAsked(wanted), { does: "give" });
  }
  // Its row says why nothing can be told of it, or its own line does.
  return (
    heldBack(suite, row) ??
    (cantCheck(suite, row) ? {} : provenStatus(suite, row))
  );
};
