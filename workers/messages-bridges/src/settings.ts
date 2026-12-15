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

export const settings = defineSettings({
  description:
    "What messages-bridges passes on, how long it waits for the networks' connections, and how large a file it hands over.",
  schema: Schema.Struct({
    events: Schema.Boolean.annotate({
      description: "Pass new messages on to Messages as they arrive.",
      title: "Pass on new messages",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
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
    retrySeconds: between(
      1,
      600,
      15,
      "Wait before retrying (seconds)",
      "How long the worker waits before looking again after a look that did not end cleanly, or while passing on is off."
    ),
    stepWaitSeconds: between(
      1,
      25,
      20,
      "Sign-in step wait (seconds)",
      "How long one sign-in step waits for the network (a QR code scanned, a new code) before showing what is current again."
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
