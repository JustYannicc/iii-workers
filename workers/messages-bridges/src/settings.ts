// What a person can change in iii while the worker runs, with `configuration::set`. Where the
// homeserver and the bridges are, and which secrets hold their tokens, belong to the machine: they
// come from the environment (environment.ts), never from here.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (least: number, most: number, usual: number, what: string) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: least }))
    .annotate({ description: what })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(usual)));

export const settings = defineSettings({
  description:
    "What messages-bridges passes on, how long it waits for the homeserver and the bridges, and how large a file it hands over.",
  schema: Schema.Struct({
    events: Schema.Boolean.annotate({
      description: "Pass new messages on to messages::on-message.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    mostAttachmentMegabytes: between(
      1,
      25,
      10,
      "The largest attachment messages::attachments::get hands over; the hub's own limit applies too."
    ),
    mostWaiting: between(
      1,
      1000,
      100,
      "How many new messages may wait to be passed on at once; past it the sync token stays where it is until some went out."
    ),
    raiseAttempts: between(
      1,
      50,
      5,
      "How many times the same message may be passed on without knowing it arrived (a timeout, a lost answer) before it is given up and reported as gave_up. A message the engine refused is not counted."
    ),
    raisesPerLook: between(
      1,
      1000,
      25,
      "How many waiting messages one look passes on at most, oldest first; the rest wait, unclaimed, for the next look."
    ),
    retrySeconds: between(
      1,
      600,
      15,
      "How long the worker waits before looking again after a look that did not end cleanly, or while events are off."
    ),
    stepWaitSeconds: between(
      1,
      25,
      20,
      "How long one sign-in step waits for the bridge (a QR code scanned, a new code) before answering what is shown now again."
    ),
    syncSeconds: between(
      1,
      60,
      25,
      "How long one look's /sync waits at the homeserver for something new before it answers empty."
    ),
  }),
});
