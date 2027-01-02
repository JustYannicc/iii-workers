// One personal destination. A device notice has its own ID independent of its link.
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { OwnWriteFailure as MessagesFailure } from "messages/contracts";

import { deliveryFailure } from "./delivery-failure.ts";

/**
 * Nothing was sent: no chat named as the person's own holds only the person, messages is away, or
 * the engine did not say who called. The reason says which, and `passing` that the same notice may go again soon.
 */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {
    passing: Schema.optionalKey(Schema.Boolean),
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
  title: "Check notifications",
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

const links = Schema.Array(
  Schema.Struct({ label: Schema.String, link: Schema.String })
);
export const NotForCaller = deliveryFailure("NotForCaller");

/** The notices iii shows until they are over: whole, with what a device never gets. */
export const notices = defineFunction({
  title: "List recent notices",
  callerBound: true,
  id: "notify::notices",
  readOnly: true,
  description:
    "The notices of the last 14 days that nobody took back, newest first and at most 100, with what became of each on the device. For the inbox worker's page alone.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    left_out: Schema.Int.annotate({
      description: "How many older ones the list leaves out.",
    }),
    notices: Schema.Array(
      Schema.Struct({
        at: Schema.Int.annotate({ description: "Unix milliseconds." }),
        body: Schema.String,
        details: Schema.optionalKey(Schema.String),
        device: Schema.Literals([
          "sent",
          "waiting",
          "unsure",
          "failed",
        ]).annotate({
          description:
            "sent: the service took it. waiting: refused so far, tried again. unsure: it may have arrived. failed: a day of refusals, not tried again.",
        }),
        from: Schema.String.annotate({ description: "The worker that told." }),
        id: Schema.String,
        links,
        title: Schema.String,
      })
    ),
  }),
  error: Schema.Union([NotForCaller, OutboxUnavailable]),
});

/** What iii's harness calls as its `notices.phone_function`. The words and the link are notify's. */
export const chatNotice = defineFunction({
  title: "Tell the person about a chat",
  // The harness takes a failure for a notice that may have rung, and never sends it again.
  answersUnnamed: true,
  callerBound: true,
  id: "notify::chat-notice",
  onBehalf: "nobody_else",
  description:
    "Tell the person on their device that a chat needs them, is done, failed or reached its limit, or take that back. For iii's harness alone, as its phone function.",
  input: Schema.Struct({
    count: Schema.optionalKey(
      Schema.Int.annotate({ description: "How many chats a bundle is about." })
    ),
    id: Schema.String.check(Schema.isMaxLength(512)).annotate({
      description: "The notice. A higher revision under it replaces it.",
    }),
    items: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          kind: Schema.String,
          raised_at: Schema.Int,
        })
      ).annotate({
        description:
          "What waits behind needs-you, only to compare with what Inbox told: never shown or logged.",
      })
    ),
    kind: Schema.Literals(["needs-you", "done", "failed", "limit"]),
    op: Schema.Literals(["send", "take-back"]),
    revision: Schema.Int,
    session_id: Schema.String.check(Schema.isMaxLength(512)),
  }),
  output: Schema.Struct({
    result: Schema.Literals(["sent", "refused", "unknown"]).annotate({
      description:
        "sent: the device's service took it, or Inbox has told of it. refused: surely not sent, try again. unknown: it may have rung.",
    }),
  }),
  error: NotForCaller,
});

/** A way for iii's notifications worker to reach the person away from the console. */
export const tellWay = defineFunction({
  id: "notify::tell-way",
  description:
    "Send a title to the person's phone or take it back. Only the notifications worker may call this.",
  callerBound: true,
  answersUnnamed: true,
  internal: true,
  // Its words are fixed, since a locked screen shows them.
  notificationWay: { name: "Phone", titles: false },
  observable: false,
  onBehalf: "nobody_else",
  input: Schema.Struct({
    op: Schema.Literals(["send", "take-back"]),
    id: Schema.String.check(Schema.isMaxLength(512)),
    revision: Schema.Int,
    kind: Schema.String,
    title: Schema.optionalKey(Schema.String),
    urgent: Schema.Boolean,
  }),
  output: Schema.Struct({
    result: Schema.Literals(["sent", "refused", "unknown"]),
  }),
  error: NotForCaller,
});

/**
 * The destination belongs to the operator. Device callers reuse one ID per notice, even when
 * different notices open the same page.
 */
export const notify = defineFunction({
  title: "Send yourself a notification",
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
    body: said("What happened and what to do, in a sentence or two."),
    details: Schema.optionalKey(
      said(
        "More, such as which account it is about: for iii's own page and the personal chat, never for the device."
      )
    ),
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
  title: "Check whether a notice arrived",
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

/** A worker takes back its own notice once it is over. This never resolves what it was about. */
export const withdraw = defineFunction({
  title: "Take back a notice",
  callerBound: true,
  id: "notify::withdraw",
  onBehalf: "nobody_else",
  description:
    "Take back one of the calling worker's own notices once it is over: iii stops showing it and the device is asked to dismiss it. Acknowledgement does not prove that the device received the request.",
  input: Schema.Struct({ deliveryId: Schema.String }),
  output: Schema.Struct({
    status: Schema.Literals(["withdrawn", "unknown_id", "unconfirmed"]),
  }),
  error: OutboxUnavailable,
});
