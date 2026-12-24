// The contracts of what reaches the others in a Google Doc's threads: commenting, replying, taking
// one's own words back, and deciding on suggestions. Each runs once the person approved exactly that
// call, so each carries what an id does not tell them: the document's title, who began the thread
// and with which words. The worker reads those again before it changes anything (threads-now.ts).
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { asking } from "google-suite/asking";
import { fitted, quoted, whole } from "google-suite/words";

import {
  account,
  documentId,
  documentTitle,
  Edited,
  editedFields,
  Failure,
  oneThread,
  rangeChecked,
  rangeFields,
  segmentId,
  tabId,
  TabNotFound,
  threadFields,
} from "./fields.ts";

/** How much of a text tells the person which one it is, in characters. */
export const ENOUGH = 200;

const start = (of: string) =>
  Schema.String.check(Schema.isMaxLength(ENOUGH)).annotate({
    description: `${of}, its first ${ENOUGH} characters at most, for the person approving the call. Another one is refused.`,
  });

const AskFailure = Schema.Union([Failure, TabNotFound]);

const inDocument = {
  account,
  document_id: documentId,
  document_title: documentTitle,
};

/** Google's limit is 2048 bytes of UTF-8, which a script other than Latin reaches sooner. */
const utf8 = (most: number) =>
  Schema.makeFilter(
    (text: string) =>
      new TextEncoder().encode(text).length <= most ||
      `longer than ${most} bytes of UTF-8`
  );

const content = Schema.String.check(Schema.isMinLength(1), utf8(2048));

const assignee = Schema.optionalKey(
  Schema.String.check(
    Schema.isPattern(/^[^@\s]+@[^@\s]+$/u),
    utf8(2048)
  ).annotate({
    description:
      "Assign the comment to this person, who gets an email. On a reply, Google refuses it unless the comment was assigned when it was made.",
  })
);

const author = Schema.NullOr(Schema.String).annotate({
  description:
    "Who began the thread, as its head's author reads: null when anonymous. Another one is refused.",
});

const replyAuthors = Schema.Array(Schema.NullOr(Schema.String)).annotate({
  description:
    "Who wrote each reply that goes with it, in order, as google-docs::comments::list or google-docs::suggestions::list answers them (null when anonymous), deleted ones left out; empty when it has none. Others are refused.",
});

/** The addresses in a text: Google tells those a comment names, as it does in the editor. */
const addressesIn = (text: string) => [
  ...new Set(
    text.match(/[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+\.[^\s@<>()[\]",;:]+/gu)
  ),
];

const naming = (text: string) => {
  const named = addressesIn(text).map(whole);
  return named.length === 0 ? "" : `, naming ${named.join(", ")}`;
};

const docOf = (input: { readonly document_title: string }) =>
  `the Google Doc ${whole(input.document_title)}`;

const by = (name: string | null) =>
  name === null ? "by someone anonymous" : `by ${whole(name)}`;

const handedTo = (email: string | undefined) =>
  email === undefined ? "" : `, assigned to ${whole(email)}, who gets an email`;

/** Google mails each person as they set it for the document's comments. */
const TOLD = "People in the document may get an email";

const withReplies = (authors: readonly (string | null)[]) => {
  if (authors.length === 0) {
    return "";
  }
  const who = [...new Set(authors)].map((each) =>
    each === null ? "someone anonymous" : whole(each)
  );
  return ` with ${authors.length === 1 ? "its reply" : `its ${authors.length} replies`} by ${who.join(", ")}`;
};

export const { contract: createComment, describe: describeCreateComment } =
  asking({
    description:
      "Comments on a range of a Google Doc, as Insert > Comment does, optionally assigning it to someone. Everyone who can open the document can read it.",
    error: AskFailure,
    id: "google-docs::comments::create",
    input: Schema.Struct({
      ...inDocument,
      ...rangeFields,
      assignee_email: assignee,
      content,
      on_text: start("The text between start_index and end_index"),
      segment_id: segmentId,
      tab_id: tabId,
    }).check(rangeChecked),
    line: (input) =>
      fitted(
        (most) =>
          `Comment ${quoted(input.content, most)}${naming(input.content)} on ${quoted(input.on_text, most)} in ${docOf(input)}${handedTo(input.assignee_email)}. ${TOLD}`,
        input.account
      ),
    output: Schema.Struct({ ...editedFields, comment_id: Schema.String }),
  });

const ACTIONS = { REOPEN: "reopen", RESOLVE: "resolve" } as const;
const upper = (words: string) =>
  `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

export const { contract: replyComment, describe: describeReplyComment } =
  asking({
    description:
      "Replies to a comment or a suggestion of a Google Doc. With action RESOLVE or REOPEN it resolves or reopens the comment, with or without words.",
    error: AskFailure,
    id: "google-docs::comments::reply",
    input: Schema.Struct({
      ...inDocument,
      ...threadFields,
      action: Schema.optionalKey(Schema.Literals(["RESOLVE", "REOPEN"])),
      assignee_email: assignee,
      content: Schema.optionalKey(content),
      thread_author: author,
      thread_text: start("The comment's own words, or a suggestion's summary"),
    }).check(
      oneThread,
      Schema.makeFilter(
        (input: { readonly content?: string; readonly action?: string }) =>
          input.content !== undefined ||
          input.action !== undefined ||
          "give content, action, or both"
      ),
      // Google refuses an assignee on a suggestion, or with a resolve or reopen.
      Schema.makeFilter(
        (input: {
          readonly assignee_email?: string;
          readonly action?: string;
          readonly suggestion_id?: string;
        }) =>
          input.assignee_email === undefined ||
          (input.action === undefined && input.suggestion_id === undefined) || {
            issue:
              "assignee_email goes with a reply to a comment that changes nothing else",
            path: ["assignee_email"],
          }
      )
    ),
    line: (input) =>
      fitted((most) => {
        const words =
          input.content === undefined
            ? []
            : [
                `reply ${quoted(input.content, most)}${naming(input.content)} to`,
              ];
        const acts = input.action === undefined ? [] : [ACTIONS[input.action]];
        const kind = input.comment_id === undefined ? "suggestion" : "comment";
        return `${upper([...words, ...acts].join(" and "))} the ${kind} ${by(input.thread_author)}, ${quoted(input.thread_text, most)}, in ${docOf(input)}${handedTo(input.assignee_email)}. ${TOLD}`;
      }, input.account),
    output: Schema.Struct({ ...editedFields, post_id: Schema.String }),
  });

export const { contract: updateComment, describe: describeUpdateComment } =
  asking({
    description:
      "Edits the words of a comment or reply of a Google Doc that the account wrote.",
    error: AskFailure,
    id: "google-docs::comments::update",
    input: Schema.Struct({
      ...inDocument,
      ...threadFields,
      content,
      content_now: start("What the comment or reply says now"),
      post_id: Schema.String,
    }).check(oneThread),
    line: (input) =>
      fitted(
        (most) =>
          `Change the account's own comment ${quoted(input.content_now, most)} in ${docOf(input)} to say ${quoted(input.content, most)}${naming(input.content)}. ${TOLD}`,
        input.account
      ),
    output: Edited,
  });

export const { contract: deleteComment, describe: describeDeleteComment } =
  asking({
    description:
      "Deletes a comment of a Google Doc for good, with everyone's replies to it; only its author may.",
    error: AskFailure,
    id: "google-docs::comments::delete",
    input: Schema.Struct({
      ...inDocument,
      comment_id: Schema.String,
      reply_authors: replyAuthors,
      thread_text: start("The comment's own words"),
    }),
    line: (input) =>
      fitted(
        (most) =>
          `Delete for good, for everyone, the account's own comment ${quoted(input.thread_text, most)}${withReplies(input.reply_authors)} in ${docOf(input)}`,
        input.account
      ),
    output: Edited,
  });

export const { contract: deleteReply, describe: describeDeleteReply } = asking({
  description:
    "Deletes one reply to a comment or a suggestion of a Google Doc for good; only its author may. Google refuses one that resolves, reopens or assigns.",
  error: AskFailure,
  id: "google-docs::comments::delete-reply",
  input: Schema.Struct({
    ...inDocument,
    ...threadFields,
    content_now: start("What the reply says"),
    post_id: Schema.String,
  }).check(oneThread),
  line: (input) =>
    fitted(
      (most) =>
        `Delete for good, for everyone, the account's own reply ${quoted(input.content_now, most)} in ${docOf(input)}`,
      input.account
    ),
  output: Edited,
});

const suggestion = {
  ...inDocument,
  suggestion_id: Schema.String.annotate({
    description: "From google-docs::suggestions::list.",
  }),
  summary: start(
    "What it changes, as google-docs::suggestions::list says it; may be empty"
  ),
};

/** What a suggestion changes, or that Google does not say. */
const changing = (summary: string, most: number) =>
  summary === ""
    ? "(Google does not say what it changes)"
    : quoted(summary, most);

const decided = {
  ...suggestion,
  suggested_by: author,
};
interface Decided {
  readonly document_title: string;
  readonly suggested_by: string | null;
  readonly summary: string;
}
const decide = (verb: string, input: Decided, most: number) =>
  `${verb} the suggestion ${by(input.suggested_by)} in ${docOf(input)}: ${changing(input.summary, most)}. They may be told`;

export const {
  contract: acceptSuggestion,
  describe: describeAcceptSuggestion,
} = asking({
  description:
    "Accepts a suggested edit of a Google Doc, as the tick on the suggestion does; it needs edit access.",
  error: AskFailure,
  id: "google-docs::suggestions::accept",
  input: Schema.Struct(decided),
  line: (input) =>
    fitted((most) => decide("Accept", input, most), input.account),
  output: Edited,
});

export const {
  contract: rejectSuggestion,
  describe: describeRejectSuggestion,
} = asking({
  description:
    "Rejects a suggested edit of a Google Doc, as the cross on it does.",
  error: AskFailure,
  id: "google-docs::suggestions::reject",
  input: Schema.Struct(decided),
  line: (input) =>
    fitted((most) => decide("Reject", input, most), input.account),
  output: Edited,
});

export const {
  contract: deleteSuggestion,
  describe: describeDeleteSuggestion,
} = asking({
  description:
    "Withdraws a suggestion of a Google Doc that the account made itself, for good, with everyone's replies to it.",
  error: AskFailure,
  id: "google-docs::suggestions::delete",
  input: Schema.Struct({ ...suggestion, reply_authors: replyAuthors }),
  line: (input) =>
    fitted(
      (most) =>
        `Withdraw for good the account's own suggestion${withReplies(input.reply_authors)} in ${docOf(input)}: ${changing(input.summary, most)}`,
      input.account
    ),
  output: Edited,
});
