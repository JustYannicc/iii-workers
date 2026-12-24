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
      "How long a search for logins that belong to no account waits for each bridge before leaving a slow one out."
    ),
    handOverHours: between(
      5,
      168,
      24,
      "Browser sign-in cleanup limit (hours)",
      "How long to keep trying to end a browser sign-in that a restart interrupted before giving up on it."
    ),
    ownSignInHours: between(
      1,
      168,
      24,
      "Keep an unused sign-in from your browser (hours)",
      "How long a sign-in sent from your own browser waits for you to press Connect before it is deleted."
    ),
    healthMinutes: between(
      1,
      MOST_HEALTH_MINUTES,
      5,
      "Account check interval (minutes)",
      "How often to check whether each account still works, so the Connections page soon shows one that does not."
    ),
    logoutSeconds: between(
      1,
      45,
      10,
      "Sign-out timeout (seconds)",
      "How long removing an account waits for its sign-out to be confirmed before the account is kept and you have to try again."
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
      "Largest attachment (MiB)",
      "Refuse received attachments larger than this, on top of the file limit set in Messages."
    ),
    mostWaiting: between(
      1,
      1000,
      100,
      "Most messages waiting",
      "How many new messages can wait to be passed on before newer ones are held back until some have gone out."
    ),
    raiseAttempts: between(
      1,
      50,
      5,
      "Delivery attempts",
      "Stop retrying a message after this many attempts with an uncertain result."
    ),
    raisesPerLook: between(
      1,
      1000,
      25,
      "Messages passed on per check",
      "How many waiting messages one check passes on, oldest first, leaving the rest for the next one."
    ),
    reportMinutes: between(
      5,
      1440,
      60,
      "Connections page update interval (minutes)",
      `How often to confirm each account's state to the Connections page when nothing changed, with anything over ${MOST_REPORT_MINUTES} counting as ${MOST_REPORT_MINUTES}.`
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
      "Sign-in cleanup interval (minutes)",
      `How often to end unfinished sign-ins and find logins that belong to no account, with anything over ${MOST_SWEEP_MINUTES} counting as ${MOST_SWEEP_MINUTES}.`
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
