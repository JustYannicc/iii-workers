import { Id } from "connect/service";
import { toolFailures } from "connect/tool-contract";
// The mailbox as a whole: who it is and how big, what changed since a point, conversations by
// search, messages put in without sending them, and push notifications to a Pub/Sub topic.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  ASKS,
  RunFailure,
  SendFailure,
  showsWhole,
  WriteFailure,
} from "./asks.ts";
import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import { LabelNotFound } from "./label-failures.ts";
import { LeftOut } from "./message-contracts.ts";
import { service } from "./service.ts";
import { importLine, watchLine } from "./setting-lines.ts";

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
  title: "Show the Gmail account",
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
  title: "List what changed in the mailbox",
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
  title: "List conversations",
  ...reads,
  description:
    "Lists conversations of a Gmail account, newest first, by Gmail search or label: each one's id and first words. Read one with gmail::threads::read.",
  error: Schema.Union([Failure, ...toolFailures]),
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
    left_out: LeftOut,
    threads: Schema.Array(
      Schema.Struct({
        history_id: Schema.NullOr(Schema.String),
        id: Schema.String,
        snippet: Schema.String,
      })
    ),
  }),
});

// The default of each is in Google's own description of the API:
// https://gmail.googleapis.com/$discovery/rest?version=v1
const dated = (unless: "dateHeader" | "receivedTime") =>
  opt(
    Schema.Literals(["receivedTime", "dateHeader"]).annotate({
      description: `Date the message by when Gmail took it (receivedTime) or by its Date header (dateHeader); ${unless} unless given.`,
    })
  );

const Placed = {
  account,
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

const Names = (what: string) =>
  opt(
    Schema.Array(Schema.String).annotate({
      description: `${what}, each by its name as Gmail shows it (INBOX and UNREAD are names too), never by an id such as Label_12, which the person approving could not read.`,
    })
  );

const IMPORT = { id: "gmail::messages::import" };
const ImportInput = Schema.Struct({
  ...Placed,
  internal_date_source: dated("dateHeader"),
  labels: Names("Labels it gets"),
  never_mark_spam: opt(Schema.Boolean),
  process_for_calendar: opt(
    Schema.Boolean.annotate({
      description:
        "Add the meetings of calendar invitations to Google Calendar.",
    })
  ),
});
export const importMessage = defineFunction({
  title: "Import a message as if it had arrived",
  ...writes,
  ...IMPORT,
  approvalDescribe: describeId(IMPORT),
  description: `Puts a message into a Gmail account as if it had arrived by mail, with spam and other checks, without sending it: for moving mail in from elsewhere. Google does not say whether filters that forward, or the vacation reply, act on it. ${ASKS}`,
  error: Schema.Union([SendFailure, InvalidMessage, TooLarge, LabelNotFound]),
  input: ImportInput.check(showsWhole(importLine)),
  onBehalf: "sends",
  output: Put,
});
export const describeImportMessage = describeContract({
  ...importMessage,
  input: ImportInput,
});

export const insertMessage = defineFunction({
  title: "Put a message into the mailbox",
  ...writes,
  description: `Puts a message straight into a Gmail account, like IMAP APPEND: no checks, no sending. One that goes to Spam fails with AsksFirst, putting nothing in: ${importMessage.id} takes it.`,
  error: Schema.Union([RunFailure, InvalidMessage, TooLarge]),
  id: "gmail::messages::insert",
  input: Schema.Struct({
    ...Placed,
    internal_date_source: dated("receivedTime"),
    label_ids: opt(
      Schema.Array(Id).annotate({ description: "Such as INBOX and UNREAD." })
    ),
  }),
  onBehalf: "nobody_else",
  output: Put,
});

const WATCH = { id: "gmail::watch::start" };
const WatchInput = Schema.Struct({
  account,
  labelFilterBehavior: opt(
    Schema.Literals(["include", "exclude"]).annotate({
      description: "Only changes to these labels, or all but those.",
    })
  ),
  labels: Names("Labels the notices are about"),
  topicName: Schema.String.check(
    Schema.isPattern(/^projects\/[^/]+\/topics\/[^/]+$/u)
  ).annotate({ description: "projects/<project>/topics/<topic>" }),
});
export const startWatch = defineFunction({
  title: "Start notices about new mail",
  ...writes,
  ...WATCH,
  approvalDescribe: describeId(WATCH),
  description: `Has Gmail publish a notice to a Google Cloud Pub/Sub topic whenever the mailbox changes, for about a week (call again before expiration). A notice has the account's address and a history id, never mail. The topic must exist and let Gmail publish. Reading the notices is Pub/Sub's, not this worker's. ${ASKS}`,
  error: Schema.Union([SendFailure, LabelNotFound]),
  input: WatchInput.check(showsWhole(watchLine)),
  onBehalf: "sends",
  output: Watching,
});
export const describeStartWatch = describeContract({
  ...startWatch,
  input: WatchInput,
});

export const stopWatch = defineFunction({
  title: "Stop notices about new mail",
  ...writes,
  description:
    "Stops the Pub/Sub notices of a Gmail account, whoever started them. Starting them again is gmail::watch::start, which asks the person.",
  error: WriteFailure,
  id: "gmail::watch::stop",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ done: Schema.Literal(true) }),
});
