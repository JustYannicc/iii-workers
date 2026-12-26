// A warning to the person's own device through the notify worker's queue, for a worker that looks
// again and again: nothing at all goes out unless the queue is there and hands on to a device, so an
// engine without one never turns warnings into chat messages. Its contracts are kept here, narrowed
// to what is read, since notify itself depends on connect, which warns through this.
import { Effect, Schema } from "effect";
import { call, CallFailed, defineFunction, sayOnChange } from "iii-effect";

export const queueStatus = defineFunction({
  description: "Whether notices go to the person's device.",
  id: "notify::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ device: Schema.optionalKey(Schema.Boolean) }),
  readOnly: true,
});

/** What the queue answers when it did not hand the notice on, or cannot say that it did. */
export const QUEUE_REFUSALS = [
  "DeliveryExpired",
  "DeliveryPending",
  "DeliveryUnknown",
  "NotificationIdRequired",
  "NotificationLinkRefused",
  "NowhereToTell",
  "OutboxUnavailable",
] as const;

export const queueNotice = defineFunction({
  description: "Queues one notice to the person's device.",
  error: Schema.Union([
    CallFailed,
    Schema.Struct({ _tag: Schema.Literals(QUEUE_REFUSALS) }),
  ]),
  id: "notify::send",
  input: Schema.Struct({
    body: Schema.String,
    deliveryId: Schema.String,
    /** Shown in iii, never on the device: which account it is about. */
    details: Schema.optionalKey(Schema.String),
    title: Schema.String,
    urgency: Schema.Literals(["low", "normal", "urgent"]),
  }),
  onBehalf: "sends_to_person",
  output: Schema.Unknown,
});

export const queueWithdraw = defineFunction({
  description: "Takes back a notice of the calling worker's once it is over.",
  error: Schema.Union([
    CallFailed,
    Schema.Struct({ _tag: Schema.Literal("OutboxUnavailable") }),
  ]),
  id: "notify::withdraw",
  input: Schema.Struct({ deliveryId: Schema.String }),
  onBehalf: "nobody_else",
  output: Schema.Unknown,
});

export type DeviceNotice = typeof queueNotice.input.Type;

/** The queue has the notice, may have delivered it, or gave it up: its ID is never sent again. */
const TAKEN: ReadonlySet<string> = new Set([
  "DeliveryExpired",
  "DeliveryPending",
  "DeliveryUnknown",
]);

const SENDING = "a notice to the person's device";
const TAKING_BACK = "taking back a notice to the person's device";

/**
 * Whether notices reach a device now. A queue that is not installed, does not answer or hands on to
 * a chat is none: whoever asks sends nothing, and looks again the next time.
 */
export const deviceTakesNotices = call(
  queueStatus,
  {},
  { timeout: "5 seconds" }
).pipe(
  Effect.map(({ device }) => device === true),
  // Swallowed on purpose: an engine without the queue is an ordinary one, and nothing is lost by it.
  Effect.orElseSucceed(() => false)
);

/**
 * Hands one notice to the queue: whether the queue has it from here on. When not, the same notice
 * may be handed over again under the same `deliveryId`, which the queue sends once at most. Ask
 * `deviceTakesNotices` first. Text only: no link, no address, a title of one line. Whose account it is
 * goes into `details`, since a locked screen shows the rest.
 */
export const noticeToDevice = (notice: DeviceNotice) =>
  call(queueNotice, notice, { timeout: "20 seconds" }).pipe(
    Effect.matchEffect({
      onFailure: (failure) =>
        TAKEN.has(failure._tag)
          ? Effect.succeed(true)
          : sayOnChange(
              SENDING,
              failure._tag === "CallFailed" ? failure.code : failure._tag
            ).pipe(Effect.as(false)),
      onSuccess: () => sayOnChange(SENDING, undefined).pipe(Effect.as(true)),
    })
  );

/**
 * Takes notices back once what they said is over, for one look at everything a worker warns of:
 * whether the queue has it from here on, which then stops showing the notice in iii and asks the
 * device to drop it. One it never had is settled too. After a take-back that failed the queue is left
 * alone until the next look, which asks again.
 */
export const takingBack = () => {
  let answers = true;
  return (deliveryId: string) =>
    Effect.suspend(() =>
      answers
        ? call(queueWithdraw, { deliveryId }, { timeout: "10 seconds" }).pipe(
            Effect.matchEffect({
              onFailure: (failure) => {
                answers = false;
                return sayOnChange(
                  TAKING_BACK,
                  failure._tag === "CallFailed" ? failure.code : failure._tag
                ).pipe(Effect.as(false));
              },
              onSuccess: () =>
                sayOnChange(TAKING_BACK, undefined).pipe(Effect.as(true)),
            })
          )
        : Effect.succeed(false)
    );
};
