/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// Writing mail in Gmail's own way: a draft (a new message or a reply kept in its conversation,
// from a send-as address), sent or deleted later. Plain sending is the stock email worker's
// email::send; sending a draft is in draft-send-contracts.ts.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { AsksFirst, LOOK_FIRST, WriteFailure } from "./asks.ts";
import { service } from "./service.ts";

const { account } = service;

/** The most a message travels to Gmail inside a JSON request, encoded; larger ones are uploaded. */
export const MOST_RAW_BYTES = 5 * 1024 * 1024;

/** The message could not be built from what was given, or not from the mail it answers. */
export class InvalidMessage extends Schema.TaggedError<InvalidMessage>()(
  "InvalidMessage",
  {
    allowed: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "When from was refused: the addresses it may be.",
      })
    ),
    reason: Schema.String.annotate({
      description:
        "Which field, or which header of the mail answered, and what to give; never what it holds.",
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
    return `Nothing was changed: draft ${this.id} could not be read whole, or changed while it was read, so what goes could not be handed back or named. Read it again, change it in Gmail, or make a new one with gmail::drafts::create.`;
  }
}

/**
 * A change would lose something of the draft that the call does not name and that could not be taken
 * over as it is. Nothing was changed.
 */
export class NotKept extends Schema.TaggedError<NotKept>()("NotKept", {
  fields: Schema.Array(Schema.String).annotate({
    description:
      "What to give, such as attachments: all there should be, or an empty list for none.",
  }),
  id: Schema.String,
}) {
  override get message() {
    return `Nothing was changed: draft ${this.id} holds something the call does not name and that could not be kept as it is. Read the draft and give ${this.fields.join(" and ")} too, or change it in Gmail.`;
  }
}

/**
 * A new text would take a signature, a quoted mail, links or the like out of the draft, or, given
 * alone, formatting it cannot make again, and with it the files the call takes out as well. Nothing
 * was changed.
 */
export class FormattingGoes extends Schema.TaggedError<FormattingGoes>()(
  "FormattingGoes",
  {
    files: Schema.Array(Schema.Int).annotate({
      description:
        "The places, from 1, of the files and pictures the change would take out too, in files of gmail::drafts::get; empty for none.",
    }),
    goes: Schema.Array(Schema.String).annotate({
      description:
        "What the draft has and the new text does not, such as a signature or 2 links: formatting_gone of gmail::drafts::update-any.",
    }),
    id: Schema.String,
  }
) {
  override get message() {
    const files =
      this.files.length === 0
        ? ""
        : `, and of its files number ${this.files.join(", ")}`;
    return `Nothing was changed: the new text would take this out of draft ${this.id}: ${this.goes.join(", ")}${files}. Give what should stay in it too, in html where gmail::drafts::get gives the draft's html, or gmail::drafts::update-any takes it out, once the person approved exactly that call.`;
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
      description: `${what}, one entry for each person, as ada@example.com or Ada Lovelace <ada@example.com>.`,
    })
  );

const Inline = Schema.Struct({
  data: Schema.String.annotate({
    description: "The file's bytes as base64 (standard or URL-safe).",
  }),
  filename: Schema.String,
  mime_type: Schema.String.annotate({
    description: "Such as application/pdf or image/png.",
  }),
});
const ChatFile = Schema.Struct({
  attachment_id: Schema.NonEmptyString.annotate({
    description: "The id of a file attached to this chat.",
  }),
  sha256: Schema.String.annotate({
    description: "The SHA-256 of that file's bytes in lowercase hexadecimal.",
  }),
});
const LIMIT =
  "The whole message must fit maxMessageMegabytes (10 by default, up to 25). A message over 5 MiB travels by Gmail's upload endpoint.";
const SOURCES =
  "For each attachment give filename, mime_type and base64 data, or in this chat give only attachment_id and sha256 to use the stored file, name and type.";

export const InlineCompose = Schema.Struct({
  account,
  attachments: Schema.optionalKey(
    Schema.Array(Inline).annotate({ description: LIMIT })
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
        "With reply_to_message_id: reply to the sender and everyone else on the message, except the account's own addresses. Fails with InvalidMessage where one of them cannot be read for sure; give to or cc then.",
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
export const Compose = Schema.Struct({
  ...InlineCompose.fields,
  attachments: Schema.optionalKey(
    Schema.Array(Schema.Union([Inline, ChatFile], { mode: "oneOf" })).annotate({
      description: `${SOURCES} ${LIMIT}`,
    })
  ),
});
export type Compose = typeof Compose.Type;

export const MessageSent = Schema.Struct({
  id: Schema.String,
  label_ids: Schema.Array(Schema.String),
  thread_id: Schema.String,
});

const ComposeFailure = Schema.Union([WriteFailure, InvalidMessage, TooLarge]);

export const createDraft = defineFunction({
  title: "Write a draft",
  ...writes,
  callerBound: true,
  description: `Keeps an email as a draft in a Gmail account: a new message, or a reply that stays in its conversation (reply_all for everyone on it), with text or HTML, copies, blind copies, files and a send-as address. Send it with gmail::drafts::send, now or when the time comes. ${SOURCES}`,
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

/** A change of a draft: what a message is composed of, all of it left as it is unless given. */
export const DraftChange = Schema.Struct({
  ...Compose.fields,
  id: Id,
});

/** What a change of a draft can fail with, before anybody is asked about it. */
export const ChangeFailure = Schema.Union([
  ComposeFailure,
  HasHiddenParts,
  DraftNotFound,
  NotHandedBack,
  NotKept,
]);

/** A draft after a change, and the message that was replaced. */
export const DraftChanged = Schema.Struct({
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
    thread_id: Schema.String,
    to: Schema.NullOr(Schema.String),
  }).annotate({
    description:
      "The message it replaced: every header as Gmail gives it, its text and HTML whole, its files' names and sizes, and its conversation.",
  }),
  id: Schema.String,
  message_id: Schema.String,
  thread_id: Schema.String,
});

export const updateDraft = defineFunction({
  title: "Change a draft",
  ...writes,
  callerBound: true,
  description: `Changes a draft of a Gmail account in place: only what is given changes, and its recipients, copies, blind copies, sender, subject, text, files and other headers stay as they are otherwise, and so does its conversation, though Gmail may move it to another when its subject changes: thread_id says where it is. A list given is all of that field: attachments, given, are all its files, and [] takes them away; a picture the HTML shows is part of the text. ${SOURCES} A change that would take a file or a picture out for good fails with AsksFirst, changing nothing: gmail::drafts::update-any does it; a file given again with the same type and bytes stays. body or html, given, is all of its text. Where the draft has a signature, a quoted or forwarded mail, links or pictures that the new text does not have, it fails with FormattingGoes, which names them and changes nothing: take over what should stay, written otherwise or not, from html of gmail::drafts::get, or from its text where it has no html, or have gmail::drafts::update-any take it out, which asks the person. In plain lines a signature is what follows a line of two hyphens, a quoted mail lines that begin with >, and a link an address. html says how the text looks; body alone takes the place of plain lines, and where the draft has more, such as bold words, a list or a table, it fails with FormattingGoes too. reply_to_message_id makes it a reply to that message, forward_message_id adds that message below the text given. The draft keeps its id. Something that could not be kept, such as a picture in the text the new HTML does not show, or a signed or encrypted mail, fails with NotKept, changing nothing. The old headers and text come back as before once Gmail confirms the change, its files only by name. ${LOOK_FIRST} A send already scheduled of it does not go out then. Fails with DraftNotFound when the draft is gone.`,
  error: Schema.Union([ChangeFailure, AsksFirst, FormattingGoes]),
  id: "gmail::drafts::update",
  onBehalf: "nobody_else",
  input: DraftChange,
  output: DraftChanged,
});
