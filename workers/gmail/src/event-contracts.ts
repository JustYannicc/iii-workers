/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a mailbox reports by itself: a message that arrived, and one relabelled or deleted for good.
// Ids and Gmail's own label ids only: no address, subject or text.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const fields = {
  account: Schema.String.annotate({
    description: "The connected Google account whose mailbox it is.",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the message and Gmail's id of the change, which only grows.",
  }),
  message_id: Schema.String.annotate({
    description:
      "The message; read it with gmail::messages::read, or its sender and subject alone with gmail::messages::get.",
  }),
  thread_id: Schema.String.annotate({
    description:
      "The conversation it is in; read it with gmail::threads::read.",
  }),
};
const LabelIds = Schema.Array(Schema.String);

/** `gmail::on-message-received`: one message that arrived. */
export const MessageReceived = Schema.Struct({
  ...fields,
  at: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "When Gmail took the message in (RFC 3339). For mail moved in from elsewhere it can be the message's own date. Left out when Gmail gave no time that can be read, and for the rest of a very large batch.",
    })
  ),
  label_ids: LabelIds.annotate({
    description:
      "Gmail's ids of its labels, those it arrived with where Gmail says them and otherwise those it has now, such as UNREAD, IMPORTANT, CATEGORY_PROMOTIONS or Label_12 (names: gmail::labels::list). Empty when Gmail did not say.",
  }),
  place: Schema.Literals(["inbox", "spam", "elsewhere"]).annotate({
    description:
      "Where Gmail put it: the inbox, spam, or elsewhere, as when a filter archived it. Filter on it.",
  }),
});
export type MessageReceived = typeof MessageReceived.Type;

/** `gmail::on-message-changed`: one message relabelled or deleted for good. */
export const MessageChanged = Schema.Struct({
  ...fields,
  kind: Schema.Literals(["relabelled", "deleted"]).annotate({
    description:
      "relabelled is anything Gmail keeps as a label: read or unread, archived, starred, moved to the trash or to spam, a label of the person's own. deleted is gone for good; Gmail does not always say that it was only a draft.",
  }),
  labels_added: LabelIds.annotate({
    description:
      "Gmail's ids of the labels put on: UNREAD for marked unread, INBOX for moved to the inbox, STARRED, TRASH.",
  }),
  labels_removed: LabelIds.annotate({
    description:
      "Gmail's ids of the labels taken off: UNREAD for read, INBOX for archived.",
  }),
});
export type MessageChanged = typeof MessageChanged.Type;

// Events of iii's kind: only this worker calls them, others observe them. Gmail pushes changes only
// to a Google Cloud Pub/Sub topic, so the worker asks for its history, while something observes.
export const messageReceived = defineFunction({
  description:
    "Called by gmail once per message that arrives in a connected mailbox. Observe it and filter on input.place and input.account. Only gmail calls it. Read it with `gmail::messages::read` { id: message_id, account }.",
  id: "gmail::on-message-received",
  input: MessageReceived,
  output: MessageReceived,
  private: true,
});

export const messageChanged = defineFunction({
  description:
    "Called by gmail once per message read, archived, starred, labelled, moved to the trash or deleted in a connected mailbox. Observe it and filter on input.kind and input.account. Only gmail calls it. Read it with `gmail::messages::read` { id: message_id, account }.",
  id: "gmail::on-message-changed",
  input: MessageChanged,
  output: MessageChanged,
  private: true,
});
