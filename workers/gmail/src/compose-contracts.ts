/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// Writing mail in Gmail's own way: a draft (a new message or a reply kept in its conversation,
// from a send-as address), sent or deleted later. Plain sending is the stock email worker's
// email::send; sending a draft is in draft-send-contracts.ts.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { LOOK_FIRST, WriteFailure } from "./asks.ts";
import { service } from "./service.ts";

const { account } = service;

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

/** The HTML has a place for what only some mail programs show. Nothing was changed. */
export class HasHiddenParts extends Schema.TaggedError<HasHiddenParts>()(
  "HasHiddenParts",
  {
    parts: Schema.Array(Schema.String).annotate({
      description: "The places found, such as <template> or srcdoc.",
    }),
  }
) {
  override get message() {
    return `Nothing was changed: this mail has parts only some mail programs show (${this.parts.join("; ")}). Send it in Gmail, or take them out.`;
  }
}

/** What changing a draft would replace could not be read whole, so it could not be handed back. */
export class NotHandedBack extends Schema.TaggedError<NotHandedBack>()(
  "NotHandedBack",
  { id: Schema.String }
) {
  override get message() {
    return `Nothing was changed: Gmail does not give all of draft ${this.id}'s text, so it could not be handed back. gmail::drafts::create makes a new one.`;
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
        "The message as HTML, sent beside the text. Without body, the text is made from it. HTML with a place for what only some mail programs show (a comment, a template, iframe, object, svg, a form's textarea or select, …) fails with HasHiddenParts.",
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

const ComposeFailure = Schema.Union([WriteFailure, InvalidMessage, TooLarge]);

export const createDraft = defineFunction({
  ...writes,
  description:
    "Keeps an email as a draft in a Gmail account: a new message, or a reply that stays in its conversation (reply_all for everyone on it), with text or HTML, copies, blind copies, files and a send-as address. Send it with gmail::drafts::send, now or when the time comes.",
  error: Schema.Union([ComposeFailure, HasHiddenParts]),
  id: "gmail::drafts::create",
  onBehalf: "nobody_else",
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
  description: `Replaces a draft of a Gmail account with a new message, composed as gmail::drafts::create composes it; the draft keeps its id. Gmail destroys the old message: its headers and text come back as before once Gmail confirms the change, its files only by name, so attach again the ones that should stay. ${LOOK_FIRST} A send already scheduled of it does not go out then. Fails with DraftNotFound when the draft is gone.`,
  error: Schema.Union([
    ComposeFailure,
    HasHiddenParts,
    DraftNotFound,
    NotHandedBack,
  ]),
  id: "gmail::drafts::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({ ...Compose.fields, id: Id }),
  output: Schema.Struct({
    before: Schema.Struct({
      bcc: Schema.NullOr(Schema.String),
      cc: Schema.NullOr(Schema.String),
      files: Schema.Array(Schema.String),
      from: Schema.NullOr(Schema.String),
      headers: Schema.Array(
        Schema.Struct({ name: Schema.String, value: Schema.String })
      ),
      html: Schema.NullOr(Schema.String),
      subject: Schema.NullOr(Schema.String),
      text: Schema.String,
      to: Schema.NullOr(Schema.String),
    }).annotate({
      description:
        "The message it replaced: every header as Gmail gives it, its text and HTML whole, and its files' names and sizes. This worker sets no Reply-To, and In-Reply-To and References only from reply_to_message_id.",
    }),
    id: Schema.String,
    message_id: Schema.String,
    thread_id: Schema.String,
  }),
});

const DraftFailure = Schema.Union([WriteFailure, DraftNotFound]);

export const deleteDraft = defineFunction({
  ...writes,
  description:
    "Deletes a draft of a Gmail account for good; it does not go to the trash. Fails with DraftNotFound when it is already gone.",
  error: DraftFailure,
  id: "gmail::drafts::delete",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({ id: Schema.String }),
});
