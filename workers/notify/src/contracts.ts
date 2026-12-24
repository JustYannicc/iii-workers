// One personal destination. A device notice has its own ID independent of its link.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { Failure as MessagesFailure } from "messages/contracts";

import { deliveryFailure } from "./delivery-failure.ts";

/** No chat named as the person's own holds only the person when it is sent. */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {
    reason: Schema.String,
  }
) {
  override get message() {
    return `nothing was delivered: ${this.reason}`;
  }
}

export const NotificationIdRequired = deliveryFailure("NotificationIdRequired");
export const NotificationLinkRefused = deliveryFailure(
  "NotificationLinkRefused"
);
export const DeliveryExpired = deliveryFailure("DeliveryExpired");
export const DeliveryPending = deliveryFailure("DeliveryPending");
export const DeliveryUnknown = deliveryFailure("DeliveryUnknown");
export const OutboxUnavailable = deliveryFailure("OutboxUnavailable");
const counts = Schema.Struct({
  pending: Schema.Int,
  retrying: Schema.Int,
  unknown: Schema.Int,
  expired: Schema.Int,
  storageFailure: Schema.Boolean,
});
export const statusChanged = defineFunction({
  id: "notify::on-status-change",
  description:
    "Private device delivery counts. Observe for changes and read notify::status on opening or reconnecting.",
  private: true,
  input: counts,
  output: counts,
});
export const deliveryStatus = defineFunction({
  id: "notify::status",
  readOnly: true,
  description:
    "Counts only. Service acceptance cannot confirm display on a device.",
  input: Schema.Struct({}),
  error: OutboxUnavailable,
  output: Schema.Struct({
    ...counts.fields,
    device: Schema.Boolean.annotate({
      description: "Whether notices go to the device. False: personal chat.",
    }),
    oldest: Schema.NullOr(Schema.Int),
    retry: Schema.NullOr(Schema.Int),
  }),
});

export const Failure = Schema.Union([
  NowhereToTell,
  NotificationIdRequired,
  NotificationLinkRefused,
  DeliveryExpired,
  DeliveryPending,
  DeliveryUnknown,
  OutboxUnavailable,
  MessagesFailure,
  CallFailed,
]);

const said = (description: string) => Schema.String.annotate({ description });

/**
 * The destination belongs to the operator. Device callers reuse one ID per notice, even when
 * different notices open the same page.
 */
export const notify = defineFunction({
  description:
    "Send one notice to the configured personal destination. The device route requires an approved producer and a stable deliveryId. Success confirms service acceptance only.",
  error: Failure,
  callerBound: true,
  id: "notify::send",
  input: Schema.Struct({
    deliveryId: Schema.optionalKey(
      said("Stable ID of one notice, reused across retries.")
    ),
    actions: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          label: said("Such as Approve."),
          link: said("What choosing it opens."),
        })
      ).annotate({
        description: "Choices, each a label and the link that does it.",
      })
    ),
    body: said("What happened, in a sentence or two."),
    link: Schema.optionalKey(said("Where the person sees or does the thing.")),
    title: said("A few words."),
    urgency: Schema.optionalKey(
      Schema.Literals(["low", "normal", "urgent"]).annotate({
        description: "normal unless given; urgent is marked so it stands out.",
      })
    ),
  }),
  output: Schema.Struct({
    chat: said("The chat it was delivered to."),
    message: said("Its id there."),
  }),
  onBehalf: "sends_to_person",
});

/** A relay restart can lose the cache. Only the producer knows if the item still waits. */
export const delivery = defineFunction({
  callerBound: true,
  id: "notify::delivery",
  readOnly: true,
  description:
    "Check a receipt for the calling worker. A relay restart does not prove a notice was missed.",
  input: Schema.Struct({ deliveryId: Schema.String }),
  output: Schema.Struct({
    status: Schema.Literals(["accepted", "possibly_lost", "unknown_id"]),
  }),
  error: OutboxUnavailable,
});

/** Only Inbox can retract a notice it previously sent. This never resolves the item. */
export const withdraw = defineFunction({
  callerBound: true,
  id: "notify::withdraw",
  onBehalf: "nobody_else",
  description:
    "Ask the personal device to dismiss one settled Inbox notice. Acknowledgement does not prove that the device received the request.",
  input: Schema.Struct({ deliveryId: Schema.String }),
  output: Schema.Struct({
    status: Schema.Literals(["withdrawn", "unknown_id", "unconfirmed"]),
  }),
  error: OutboxUnavailable,
});
