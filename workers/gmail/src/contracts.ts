/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Gmail function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

export const MessageRef = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
});

/** One message as a person would scan it in a list: who, what, when, and a few words of it. */
export const Message = Schema.Struct({
  date: Schema.NullOr(Schema.String).annotate({
    description: "The Date header as the sender wrote it.",
  }),
  from: Schema.NullOr(Schema.String),
  id: Schema.String,
  label_ids: Schema.Array(Schema.String),
  received_at: Schema.String.annotate({
    description: "When Gmail received it, as an ISO time.",
  }),
  snippet: Schema.String.annotate({
    description: "The start of the text, as Gmail shows it in a list.",
  }),
  subject: Schema.NullOr(Schema.String),
  thread_id: Schema.String,
  to: Schema.NullOr(Schema.String),
});
export type Message = typeof Message.Type;

export const Label = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.Literals(["system", "user"]),
});

export const listMessages = defineFunction({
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
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description: "Most messages to return, 20 unless given.",
        }
      )
    ),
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
  description:
    "Reads one message of a Gmail account: sender, recipients, subject, date, labels and its first words. Not the body or attachments.",
  error: Failure,
  id: "gmail::messages::get",
  input: Schema.Struct({ account, id: Id }),
  output: Message,
});

export const listLabels = defineFunction({
  description:
    "Lists the labels of a Gmail account, the system ones and the person's own.",
  error: Failure,
  id: "gmail::labels::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ labels: Schema.Array(Label) }),
});
