// The mailbox as a whole: who it is and how big, what changed since a point, conversations by
// search, messages put in without sending them, and push notifications to a Pub/Sub topic.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import { service } from "./service.ts";

const { account, Failure } = service;
const opt = Schema.optionalKey;

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile#response-body
export const Profile = Schema.Struct({
  emailAddress: Schema.String,
  historyId: Schema.String,
  messagesTotal: Schema.Int,
  threadsTotal: Schema.Int,
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/watch#response-body
export const Watching = Schema.Struct({
  expiration: Schema.String.annotate({
    description: "Milliseconds since 1970, as text.",
  }),
  historyId: Schema.String,
});

export const getProfile = defineFunction({
  ...reads,
  description:
    "Reads a Gmail account's address, how many messages and conversations it holds, and its current history id (the point gmail::history::list starts from).",
  error: Failure,
  id: "gmail::profile::get",
  input: Schema.Struct({ account }),
  output: Profile,
});

const Ref = Schema.Struct({
  id: Schema.String,
  labelIds: opt(Schema.Array(Schema.String)),
  threadId: Schema.String,
});
const Touched = Schema.Struct({ message: Ref });
const Relabelled = Schema.Struct({
  labelIds: Schema.Array(Schema.String),
  message: Ref,
});

// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list#History
export const History = Schema.Struct({
  id: Schema.String,
  labelsAdded: opt(Schema.Array(Relabelled)),
  labelsRemoved: opt(Schema.Array(Relabelled)),
  messagesAdded: opt(Schema.Array(Touched)),
  messagesDeleted: opt(Schema.Array(Touched)),
});

export const listHistory = defineFunction({
  ...reads,
  description:
    "Lists what changed in a Gmail account since a history id, oldest first: messages added or deleted for good, labels added or removed. Keep the answer's historyId for the next call. A history id older than about a week answers 404: read the mailbox afresh.",
  error: Failure,
  id: "gmail::history::list",
  input: Schema.Struct({
    account,
    historyType: opt(
      Schema.Literals([
        "messageAdded",
        "messageDeleted",
        "labelAdded",
        "labelRemoved",
      ]).annotate({
        description:
          "Only this kind of change. One kind per call: Gmail takes several only as repeated query keys, which connect cannot send yet.",
      })
    ),
    labelId: opt(Id),
    maxResults: opt(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 }))
    ),
    pageToken: opt(Schema.String),
    startHistoryId: Schema.String.check(Schema.isPattern(/^\d+$/u)),
  }),
  output: Schema.Struct({
    history: Schema.Array(History),
    historyId: Schema.String,
    nextPageToken: opt(Schema.String),
  }),
});

export const listThreads = defineFunction({
  ...reads,
  description:
    "Lists conversations of a Gmail account, newest first, by Gmail search or label: each one's id and first words. Read one with gmail::threads::read.",
  error: Failure,
  id: "gmail::threads::list",
  input: Schema.Struct({
    account,
    include_spam_trash: opt(Schema.Boolean),
    label_id: opt(Id),
    limit: opt(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description: "Most to return, 20 unless given.",
        }
      )
    ),
    page_token: opt(Schema.String),
    query: opt(Schema.String),
  }),
  output: Schema.Struct({
    next_page_token: Schema.NullOr(Schema.String),
    threads: Schema.Array(
      Schema.Struct({
        history_id: Schema.NullOr(Schema.String),
        id: Schema.String,
        snippet: Schema.String,
      })
    ),
  }),
});

const Placed = {
  account,
  internal_date_source: opt(
    Schema.Literals(["receivedTime", "dateHeader"]).annotate({
      description:
        "Date the message by when Gmail took it (receivedTime, the default) or by its Date header.",
    })
  ),
  label_ids: opt(
    Schema.Array(Id).annotate({ description: "Such as INBOX and UNREAD." })
  ),
  raw: Schema.String.annotate({
    description:
      "The whole message as RFC 5322 text, base64 (standard or URL-safe). At most 25 MB; one over 5 MiB encoded travels by Gmail's upload endpoint.",
  }),
};
const Put = Schema.Struct({
  id: Schema.String,
  label_ids: Schema.Array(Schema.String),
  thread_id: Schema.String,
});
const PutFailure = Schema.Union([Failure, InvalidMessage, TooLarge]);

export const importMessage = defineFunction({
  ...writes,
  description:
    "Puts a message into a Gmail account as if it had arrived by mail, with spam and other checks, without sending it: for moving mail in from elsewhere.",
  error: PutFailure,
  id: "gmail::messages::import",
  input: Schema.Struct({
    ...Placed,
    never_mark_spam: opt(Schema.Boolean),
    process_for_calendar: opt(
      Schema.Boolean.annotate({
        description:
          "Add the meetings of calendar invitations to Google Calendar.",
      })
    ),
  }),
  output: Put,
});

export const insertMessage = defineFunction({
  ...writes,
  description:
    "Puts a message straight into a Gmail account, like IMAP APPEND: no checks, no sending.",
  error: PutFailure,
  id: "gmail::messages::insert",
  input: Schema.Struct(Placed),
  output: Put,
});

export const startWatch = defineFunction({
  ...writes,
  description:
    "Has Gmail publish a notice to a Google Cloud Pub/Sub topic whenever the mailbox changes, for about a week (call again before expiration). The topic must exist and let Gmail publish. Reading the notices is Pub/Sub's, not this worker's.",
  error: Failure,
  id: "gmail::watch::start",
  input: Schema.Struct({
    account,
    labelFilterBehavior: opt(Schema.Literals(["include", "exclude"])),
    labelIds: opt(Schema.Array(Schema.String)),
    topicName: Schema.String.check(
      Schema.isPattern(/^projects\/[^/]+\/topics\/[^/]+$/u)
    ).annotate({ description: "projects/<project>/topics/<topic>" }),
  }),
  output: Watching,
});

export const stopWatch = defineFunction({
  ...writes,
  description: "Stops the Pub/Sub notices of a Gmail account.",
  error: Failure,
  id: "gmail::watch::stop",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ done: Schema.Literal(true) }),
});
