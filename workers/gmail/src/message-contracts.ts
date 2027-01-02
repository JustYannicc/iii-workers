/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Reading mail: messages, conversations, attachments, labels and drafts as a person reads them.
import { AccountLabel } from "connect/contracts";
import { Id } from "connect/service";
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { DraftNotFound } from "./compose-contracts.ts";
import { Deletable } from "./deletable.ts";
import { fileBytes, NotSendable, Sendable } from "./sendable.ts";
import { service } from "./service.ts";

/** What any Gmail function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;
const ReadFailure = Schema.Union([Failure, ...toolFailures]);

const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

const Limit = (most: number, usually: string) =>
  Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
    description: `Most to return, ${usually} unless given.`,
  });

export const MessageRef = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
});

/** One message as a person would scan it in a list: who, what, when, and a few words of it. */
export const Message = Schema.Struct({
  date: Schema.NullOr(Schema.String).annotate({
    description: "The Date header, or its time in UTC through Google's tools.",
  }),
  from: Schema.NullOr(Schema.String),
  id: Schema.String,
  label_ids: Schema.Array(Schema.String),
  received_at: Schema.String.annotate({
    description:
      "When Gmail received it, as an ISO time. Through Google's tools the message date stands in when Gmail does not give its own time.",
  }),
  snippet: Schema.String.annotate({
    description: "The start of the text, as Gmail shows it in a list.",
  }),
  subject: Schema.NullOr(Schema.String),
  thread_id: Schema.String,
  to: Schema.NullOr(Schema.String),
});
export type Message = typeof Message.Type;

export const Attachment = Schema.Struct({
  attachment_id: Schema.NullOr(Schema.String).annotate({
    description:
      "Pass to gmail::attachments::get with the message id. Gmail gives a new one each time a message is read; every one stays valid.",
  }),
  filename: Schema.String,
  mime_type: Schema.String,
  part_id: Schema.NullOr(Schema.String),
  size: Schema.Int.annotate({ description: "Bytes." }),
});

/** One message as a person reads it: the summary, its text and what is attached. */
export const ReadMessage = Schema.Struct({
  ...Message.fields,
  attachments: Schema.Array(Attachment),
  attachments_without_size: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        filename: Schema.NullOr(Schema.String),
        mime_type: Schema.NullOr(Schema.String),
        part_id: Schema.NullOr(Schema.String),
      })
    ).annotate({
      description:
        "Files reported by Google's tools without a byte count or an id known to work with gmail::attachments::get. These are in addition to attachments.",
    })
  ),
  cc: Schema.NullOr(Schema.String),
  reply_to: Schema.NullOr(Schema.String).annotate({
    description:
      "Where the sender wants answers, as the mail writes it, several with commas between them; null when it names nobody, or when reply_to_unknown is true.",
  }),
  reply_to_unknown: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Google's tools do not show where the sender wants answers, which may be another address than from. Have the person check it in Gmail before an answer goes out.",
    })
  ),
  text: Schema.String.annotate({
    description:
      "The message's text: its plain-text part, or its HTML turned into text when it has none.",
  }),
  truncated: Schema.Boolean.annotate({
    description:
      "The worker cut the text at maxBodyChars or earlier to fit a draft answer, or could not obtain all of it. When message.text repeats sendable.text, it shows at most 500 characters.",
  }),
});
export type ReadMessage = typeof ReadMessage.Type;

export const listMessages = defineFunction({
  title: "List messages",
  ...reads,
  description:
    "Lists messages of a Gmail account, newest first, optionally matching a Gmail search such as from:ada is:unread. Answers ids; read each with gmail::messages::get.",
  error: Failure,
  id: "gmail::messages::list",
  input: Schema.Struct({
    account,
    label_id: Schema.optionalKey(
      Id.annotate({
        description: "Only messages with this label, such as INBOX.",
      })
    ),
    limit: Schema.optionalKey(Limit(100, "20")),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description: "A Gmail search, written as in Gmail's search box.",
      })
    ),
  }),
  output: Schema.Struct({
    messages: Schema.Array(MessageRef),
    next_page_token: NextPage,
  }),
});

export const getMessage = defineFunction({
  title: "Show a message's details",
  ...reads,
  description:
    "Reads one message of a Gmail account: sender, recipients, subject, date, labels and its first words. For the whole text and the attachments, gmail::messages::read.",
  error: ReadFailure,
  id: "gmail::messages::get",
  input: Schema.Struct({ account, id: Id }),
  output: Message,
});

/** Why Google's own tools leave a mail out of what they answer, as Google names it. */
export const LeftOutReason = Schema.Literals([
  "CONFIDENTIAL",
  "DATA_PROTECTION_POLICY",
  "ENCRYPTED",
  "OMISSION_REASON_UNSPECIFIED",
  "PROMPT_INJECTION_SUSPECTED",
  "SPAM",
  "SUSPICIOUS_CONTENT",
  "SUSPICIOUS_SENDER",
]);
export type LeftOutReason = typeof LeftOutReason.Type;

export const LeftOut = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      count: Schema.NullOr(Schema.Int),
      reason: LeftOutReason,
    })
  ).annotate({
    description:
      "What Google left out of this page. Counts are lower bounds, or null if unknown.",
  })
);

export const searchMessages = defineFunction({
  title: "Search mail",
  ...reads,
  description:
    "Searches Gmail with Gmail's own search language, such as from:ada is:unread newer_than:7d, in every connected Google account unless one is named. Answers each message's account, sender, recipients, subject, date, labels and first words, newest first.",
  error: ReadFailure,
  id: "gmail::messages::search",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "Search only this connected Google account, such as work. Leave out to search all of them.",
      })
    ),
    limit: Schema.optionalKey(
      Limit(100, "the worker's searchLimit setting (20)").annotate({
        description:
          "Most messages from each account; the worker's searchLimit setting (20) unless given.",
      })
    ),
    query: Schema.String.annotate({
      description: "A Gmail search, written as in Gmail's search box.",
    }),
  }),
  output: Schema.Struct({
    incomplete: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          account: Schema.String,
          left_out: Schema.Array(
            Schema.Struct({ count: Schema.Int, reason: LeftOutReason })
          ).annotate({
            description:
              "What Google left out of its answer, by its reason and how many, added up over the pages read. It does not say which. The person finds them in Gmail.",
          }),
          more_pages: Schema.Boolean.annotate({
            description:
              "true when Google had more to look through than was read: more may match. Raise limit (100 at most), or search for something narrower.",
          }),
        })
      ).annotate({
        description:
          "Accounts whose messages here are not all that matched, and why. What Google left out only a search through its own tools can say.",
      })
    ),
    messages: Schema.Array(
      Schema.Struct({ account: Schema.String, ...Message.fields })
    ),
    missed: Schema.Array(Missed).annotate({
      description:
        "Accounts that could not be searched, and why; a sign_in_url when a person has to sign in again.",
    }),
  }),
});

export const readMessage = defineFunction({
  title: "Read a message",
  ...reads,
  description:
    "Reads one message of a Gmail account as text: headers, the body (HTML turned into text when there is no plain text) and the list of attachments.",
  error: ReadFailure,
  id: "gmail::messages::read",
  input: Schema.Struct({ account, id: Id }),
  output: ReadMessage,
});

export const readThread = defineFunction({
  title: "Read a conversation",
  ...reads,
  description:
    "Reads a whole Gmail conversation as text, oldest message first: each message's headers, body and attachments.",
  error: ReadFailure,
  id: "gmail::threads::read",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({
    id: Schema.String,
    messages: Schema.Array(ReadMessage),
    drafts_excluded: Schema.optionalKey(Schema.Literal(true)),
    messages_left_out: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "How many fewer messages Google showed than it counted in Gmail.",
      })
    ),
  }),
});

export const getAttachment = defineFunction({
  title: "Open an attachment",
  ...reads,
  description:
    "Reads a file attached to a message, as listed by gmail::messages::read or gmail::threads::read: its bytes as base64, up to the worker's maxAttachmentMegabytes setting, and a text file (text/*, JSON, CSV, XML) as text too.",
  error: Failure,
  id: "gmail::attachments::get",
  input: Schema.Struct({
    account,
    attachment_id: Id,
    message_id: Id,
    mime_type: Schema.String.annotate({
      description: "The attachment's mime_type, as the message listed it.",
    }),
  }),
  output: Schema.Struct({
    data: Schema.NullOr(Schema.String).annotate({
      description:
        "The file's bytes as base64; null when it is larger than the maxAttachmentMegabytes setting.",
    }),
    mime_type: Schema.String,
    note: Schema.NullOr(Schema.String).annotate({
      description: "Why there is no text or no data, when there is none.",
    }),
    size: Schema.Int.annotate({ description: "Bytes." }),
    text: Schema.NullOr(Schema.String).annotate({
      description: "A text file's text, cut at the maxBodyChars setting.",
    }),
    truncated: Schema.Boolean,
  }),
});

export const Label = Schema.Struct({
  account: Schema.String,
  id: Schema.String,
  messages_total: Schema.optionalKey(Schema.Int),
  messages_unread: Schema.optionalKey(Schema.Int),
  name: Schema.String,
  type: Schema.Literals(["system", "user"]),
});

export const listLabels = defineFunction({
  title: "List labels",
  ...reads,
  description:
    "Lists the labels of every connected Google account, or of one: the system ones such as INBOX and the person's own, with how many messages each has and how many are unread when counts is true.",
  error: ReadFailure,
  id: "gmail::labels::list",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "Only this connected Google account, such as work. Leave out for all of them.",
      })
    ),
    counts: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also count each label's messages and unread messages: one more request per label through the API. Google's tools include counts where available.",
      })
    ),
  }),
  output: Schema.Struct({
    labels: Schema.Array(Label),
    missed: Schema.Array(Missed),
  }),
});

const deletable = Schema.NullOr(Deletable).annotate({
  description:
    "What gmail::drafts::delete takes beside the id; null when Gmail gives the draft without its headers, including through Google's tools.",
});

export const listDrafts = defineFunction({
  title: "List drafts",
  ...reads,
  description:
    "Lists the drafts of a Gmail account, newest first, with each one's recipients, subject and first words.",
  error: ReadFailure,
  id: "gmail::drafts::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Limit(50, "20")),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description: "A Gmail search, such as to:ada.",
      })
    ),
  }),
  output: Schema.Struct({
    left_out: LeftOut,
    drafts: Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({
          description: "The draft's id, for gmail::drafts::send and delete.",
        }),
        deletable,
        message: Message,
      })
    ),
    next_page_token: NextPage,
  }),
});

export const getDraft = defineFunction({
  title: "Read a draft",
  ...reads,
  description:
    "Reads a draft of a Gmail account: its message's headers, text and attachments, and its HTML when it fits. A sendable draft includes the whole text for approval even when message.text is cut. Fails with DraftNotFound when it is gone.",
  error: Schema.Union([ReadFailure, DraftNotFound]),
  id: "gmail::drafts::get",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({
    file_bytes: fileBytes,
    files: Schema.Array(
      Schema.Struct({
        in_text: Schema.Boolean.annotate({
          description: "Whether it is a picture that the draft's HTML shows.",
        }),
        name: Schema.String.annotate({
          description: "Its name, or its type when it has none, and its size.",
        }),
      })
    ).annotate({
      description:
        "Everything in the draft beside its text, in its order: what a change that takes some of it out names.",
    }),
    html: Schema.NullOr(Schema.String).annotate({
      description:
        "Its HTML whole, to be changed and given back to gmail::drafts::update; null when absent, incomplete, longer than maxBodyChars or too large for the answer.",
    }),
    html_left_out: Schema.Boolean.annotate({
      description:
        "Whether the draft has HTML that could not be returned whole.",
    }),
    id: Schema.String,
    deletable,
    message: ReadMessage,
    sendable: Schema.NullOr(Sendable).annotate({
      description:
        "Give all of this, including text, with the draft id to gmail::drafts::send or gmail::scheduled::create. When null, not_sendable says why.",
    }),
    not_sendable: NotSendable,
    hidden_parts: Schema.Array(Schema.String).annotate({
      description:
        "The places in the mail for what only some mail programs show, such as comments, templates or an AMP part; empty when it has none.",
    }),
  }),
});

export const getOriginal = defineFunction({
  title: "Show the original message",
  ...reads,
  description:
    "Reads a message as it arrived, as Gmail's Show original does: every header and MIME part as RFC 5322 text (read as UTF-8), cut at the worker's maxBodyChars setting.",
  error: Failure,
  id: "gmail::messages::original",
  input: Schema.Struct({ account, id: Id }),
  output: Schema.Struct({
    raw: Schema.String,
    size: Schema.Int.annotate({ description: "Bytes of the whole message." }),
    truncated: Schema.Boolean,
  }),
});
