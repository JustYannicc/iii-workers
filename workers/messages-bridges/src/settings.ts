// What a person can change in iii while the worker runs, with `configuration::set`. Where the
// homeserver and the bridges are, and which secrets hold their tokens, belong to the machine: they
// come from the environment (environment.ts), never from here.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (
  least: number,
  most: number,
  usual: number,
  title: string,
  description: string
) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: least }))
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(usual)));

/**
 * The most minutes `reportMinutes` counts for, whatever is saved. Connect's page calls an account
 * unchecked three hours after it was last told of it, and it is told on a look at the connections:
 * this and the longest wait between looks together stay under that. A longer one saved is taken and
 * counts as this, since a setting refused would take every other saved setting with it.
 */
export const MOST_REPORT_MINUTES = 90;
const MOST_HEALTH_MINUTES = 60;

/**
 * The most minutes `sweepMinutes` counts for, the same way: only a sweep ends what a sign-in left
 * by a restart, and deletes a sign-in from the person's own browser that nobody used.
 */
export const MOST_SWEEP_MINUTES = 60;

export const settings = defineSettings({
  description:
    "What messages-bridges passes on, how long it waits for the networks' connections, and how large a file it hands over.",
  schema: Schema.Struct({
    events: Schema.Boolean.annotate({
      description: "Pass new messages on to Messages as they arrive.",
      title: "Pass on new messages",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    foundSeconds: between(
      1,
      20,
      5,
      "Wait for each bridge's logins (seconds)",
      "How long finding the logins no account keeps waits for each bridge's list; a bridge slower than that is named as not looked at, so the account check always answers."
    ),
    handOverHours: between(
      5,
      168,
      24,
      "Browser sign-in cleanup limit (hours)",
      "How long to retry cleanup after a restart. Older records are forgotten. Any login left at the bridge is listed as found."
    ),
    ownSignInHours: between(
      1,
      168,
      24,
      "Keep an unused sign-in from your browser (hours)",
      "How long a sign-in sent from your own browser waits for you to press Connect. After that it is deleted and has to be sent again."
    ),
    healthMinutes: between(
      1,
      MOST_HEALTH_MINUTES,
      5,
      "Look at the connections (minutes)",
      "How often the networks' connections on this machine are asked whether each account still works, so that connect's page soon says so when one doesn't. This asks nothing of the networks themselves. It also runs when the worker starts."
    ),
    logoutSeconds: between(
      1,
      45,
      10,
      "Wait for a logout (seconds)",
      "How long a logout at a bridge (removing an account, ending a login a sign-in left) waits for the bridge's answer. One that takes longer is not a sign-out: the account stays kept, and removing it can be tried again."
    ),
    lookGapSeconds: between(
      1,
      60,
      1,
      "Least time between looks (seconds)",
      "The least time from the start of one look for new messages to the start of the next, even when the homeserver answers at once."
    ),
    mostAttachmentMegabytes: between(
      1,
      25,
      10,
      "Largest attachment (MB)",
      "The largest attachment handed over, in megabytes; Messages' own limit applies too."
    ),
    mostWaiting: between(
      1,
      1000,
      100,
      "Most messages waiting",
      "How many new messages may wait to be passed on at once; past it, newer ones are fetched only once some went out."
    ),
    raiseAttempts: between(
      1,
      50,
      5,
      "Attempts per message",
      "How many times the same message may be passed on without knowing it arrived (a timeout, a lost answer) before it is given up and reported. A message that was refused outright is not counted."
    ),
    raisesPerLook: between(
      1,
      1000,
      25,
      "Messages passed on per look",
      "How many waiting messages one look passes on at most, oldest first; the rest wait for the next look."
    ),
    reportMinutes: between(
      5,
      1440,
      60,
      "Tell connect again (minutes)",
      `How often connect is told again how each kept account's login is, beside telling it at once when that changes. Nothing is told for a bridge that does not answer. More than ${MOST_REPORT_MINUTES} counts as ${MOST_REPORT_MINUTES}: after three hours without word, connect's page says that the account couldn't be checked.`
    ),
    retrySeconds: between(
      1,
      600,
      15,
      "Wait before retrying (seconds)",
      "How long to wait before retrying a held network, after a failed look, or while passing on is off."
    ),
    stepWaitSeconds: between(
      1,
      25,
      20,
      "Sign-in step wait (seconds)",
      "How long one sign-in step waits for the network (a QR code scanned, a new code) before showing what is current again."
    ),
    sweepMinutes: between(
      1,
      1440,
      30,
      "Sweep for found logins (minutes)",
      `How often sign-ins nobody finished in time are let go of, ending what each started by its id, and logins no account keeps are found, to be listed, never logged out. More than ${MOST_SWEEP_MINUTES} counts as ${MOST_SWEEP_MINUTES}. It also runs when the worker starts.`
    ),
    syncSeconds: between(
      1,
      60,
      25,
      "Wait for new messages (seconds)",
      "How long one look waits for something new before it answers empty and looks again."
    ),
  }),
});
