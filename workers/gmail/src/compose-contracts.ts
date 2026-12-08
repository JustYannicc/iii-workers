/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// Writing mail in Gmail's own way: a draft (a new message or a reply kept in its conversation,
// from a send-as address), sent or deleted later. Plain sending is the stock email worker's
// email::send; a draft sent at a time is what an automation does with gmail::drafts::send.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

const { account, Failure } = service;

/** The most a message travels to Gmail inside a JSON request, encoded; larger ones are uploaded. */
export const MOST_RAW_BYTES = 5 * 1024 * 1024;

/** The message could not be built from what was given: an address, a file, a From. */
export class InvalidMessage extends Schema.TaggedError<InvalidMessage>()(
  "InvalidMessage",
  {
    allowed: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "When from was refused: the addresses it may be.",
      })
    ),
    reason: Schema.String.annotate({
      description: "Which field, never what it holds.",
    }),
  }
) {
  override get message() {
    return `The message could not be written: ${this.reason}`;
  }
}

/** The message is larger than the maxMessageMegabytes setting lets through. */
export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  bytes: Schema.Int,
  most: Schema.Int,
}) {
  override get message() {
    return `The message is ${this.bytes} bytes, more than the ${this.most} the worker's maxMessageMegabytes setting lets through (Gmail takes up to 25 MB). Send a link to the file instead.`;
  }
}

/**
 * No such draft: it was sent or deleted, in Gmail or by another call. A caller that kept a draft
 * to send later reads this as "nothing left to do".
 */
export class DraftNotFound extends Schema.TaggedError<DraftNotFound>()(
  "DraftNotFound",
  { id: Schema.String }
) {
  override get message() {
    return `There is no draft ${this.id}: it was sent or deleted.`;
  }
}

const Addresses = (what: string) =>
  Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `${what}, each as ada@example.com or Ada Lovelace <ada@example.com>.`,
    })
  );

export const Compose = Schema.Struct({
  account,
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        data: Schema.String.annotate({
          description: "The file's bytes as base64 (standard or URL-safe).",
        }),
        filename: Schema.String,
        mime_type: Schema.String.annotate({
          description: "Such as application/pdf or image/png.",
        }),
      })
    ).annotate({
      description:
        "Files to attach. The whole message may be at most the worker's maxMessageMegabytes setting (10 unless changed; Gmail takes up to 25); one over 5 MiB travels by Gmail's upload endpoint.",
    })
  ),
  bcc: Addresses("Blind copies"),
  body: Schema.optionalKey(
    Schema.String.annotate({ description: "The text of the message." })
  ),
  cc: Addresses(
    "Copies; on a reply to all, given instead of the ones worked out"
  ),
  from: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Send as this address: one of the account's own or its verified send-as aliases in Gmail's settings. The account's default unless given.",
    })
  ),
  html: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The message as HTML, sent beside the text. Without body, the text is made from it.",
    })
  ),
  reply_all: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "With reply_to_message_id: reply to the sender and everyone else on the message, except the account's own addresses.",
    })
  ),
  forward_message_id: Schema.optionalKey(
    Id.annotate({
      description:
        "Forward this message: its headers and text go below body, its files are attached again (within the size limit), and its subject gets Fwd: unless subject is given. Not together with reply_to_message_id.",
    })
  ),
  reply_to_message_id: Schema.optionalKey(
    Id.annotate({
      description:
        "Reply to this message: the reply joins its conversation, goes to its sender (Reply-To when set) unless to is given, comes from the send-as alias the message was sent to unless from is given, and its subject is Re: the original's. A subject given instead starts a new conversation in Gmail.",
    })
  ),
  subject: Schema.optionalKey(Schema.String),
  to: Addresses("Recipients; on a reply, given instead of the ones worked out"),
});
export type Compose = typeof Compose.Type;

export const MessageSent = Schema.Struct({
  id: Schema.String,
  label_ids: Schema.Array(Schema.String),
  thread_id: Schema.String,
});

const ComposeFailure = Schema.Union([Failure, InvalidMessage, TooLarge]);

export const createDraft = defineFunction({
  ...writes,
  description:
    "Keeps an email as a draft in a Gmail account: a new message, or a reply that stays in its conversation (reply_all for everyone on it), with text or HTML, copies, blind copies, files and a send-as address. Send it with gmail::drafts::send, now or when the time comes.",
  error: ComposeFailure,
  id: "gmail::drafts::create",
  input: Compose,
  output: Schema.Struct({
    id: Schema.String.annotate({
      description: "The draft's id, for gmail::drafts::send and delete.",
    }),
    message_id: Schema.String,
    thread_id: Schema.String,
  }),
});

export const updateDraft = defineFunction({
  ...writes,
  description:
    "Replaces a draft of a Gmail account with a new message, composed as gmail::drafts::create composes it; the draft keeps its id. Fails with DraftNotFound when the draft is gone.",
  error: Schema.Union([ComposeFailure, DraftNotFound]),
  id: "gmail::drafts::update",
  input: Schema.Struct({ ...Compose.fields, id: Id }),
  output: Schema.Struct({
    id: Schema.String,
    message_id: Schema.String,
    thread_id: Schema.String,
  }),
});

const DraftFailure = Schema.Union([Failure, DraftNotFound]);

export const sendDraft = defineFunction({
  ...writes,
  description:
    "Sends a draft of a Gmail account as it is now, to the recipients it names. Fails with DraftNotFound when the draft is gone: someone sent or deleted it.",
  error: DraftFailure,
  id: "gmail::drafts::send",
  input: Schema.Struct({ account, id: Id }),
  output: MessageSent,
});

export const deleteDraft = defineFunction({
  ...writes,
  description:
    "Deletes a draft of a Gmail account for good; it does not go to the trash. Fails with DraftNotFound when it is already gone.",
  error: DraftFailure,
  id: "gmail::drafts::delete",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({ id: Schema.String }),
});
