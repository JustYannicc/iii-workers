// The contracts of what reaches the others in a Google Doc's threads: commenting, replying, taking
// one's own words back, and deciding on suggestions. Each runs once the person approved exactly that
// call, so each carries what an id does not tell them: the document's title, who began the thread
// and with which words. The worker reads those again before it changes anything (threads-now.ts).
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { asking } from "google-suite/asking";
import { allNamed } from "google-suite/mentions";
import { ENOUGH, fitted, isShown, quoted, whole } from "google-suite/words";
import type { SayAddress } from "google-suite/words";

import { handedTo, mentioned, TOLD } from "./comment-people.ts";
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

const start = (of: string) =>
  Schema.String.check(Schema.isMaxLength(ENOUGH)).annotate({
    description: `${of}, for the person approving the call: whole, or the first 150 to ${ENOUGH} characters of a longer one, cut between two characters. Anything else is refused.`,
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

const content = Schema.String.check(
  Schema.isMinLength(1),
  utf8(2048),
  allNamed
);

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

const docOf = (input: { readonly document_title: string }) =>
  `the Google Doc ${whole(input.document_title)}`;

const by = (name: string | null) =>
  name === null ? "by someone anonymous" : `by ${whole(name)}`;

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
      "Comments on a range of a Google Doc, as Insert > Comment does, optionally assigning it to someone. Whoever may comment on the document or edit it can read it; Google shows no comments to those who may only view it. Google may email each person named in it by address.",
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
        (most, address) =>
          `Comment ${quoted(input.content, most)}${mentioned(input.content, address, input.assignee_email)} on ${quoted(input.on_text, most)} in ${docOf(input)}${handedTo(input.assignee_email, address)}. ${TOLD}`,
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
      assigned_now: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "With assignee_email: who the comment is assigned to now, the last assignee_email of its thread in google-docs::comments::list. Another one is refused.",
        })
      ),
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
      Schema.makeFilter(
        (input: {
          readonly assigned_now?: string;
          readonly assignee_email?: string;
        }) =>
          (input.assigned_now === undefined) ===
            (input.assignee_email === undefined) || {
            issue: "assigned_now and assignee_email go together",
            path: ["assigned_now"],
          }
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
    line: (input) => {
      const says =
        (reassigned: (address: SayAddress) => string) =>
        (most: number, address: SayAddress) => {
          const words =
            input.content === undefined
              ? []
              : [
                  `reply ${quoted(input.content, most)}${mentioned(input.content, address, input.assignee_email)} to`,
                ];
          const acts =
            input.action === undefined ? [] : [ACTIONS[input.action]];
          const kind =
            input.comment_id === undefined ? "suggestion" : "comment";
          return `${upper([...words, ...acts].join(" and "))} the ${kind} ${by(input.thread_author)}, ${quoted(input.thread_text, most)}, in ${docOf(input)}${handedTo(input.assignee_email, address, reassigned(address))}. ${TOLD}`;
        };
      const full = fitted(
        says((address) =>
          input.assigned_now === undefined
            ? "reassigned"
            : `reassigned from ${address(input.assigned_now)}`
        ),
        input.account
      );
      // Who has it now goes first where room is short: the call is held to it either way.
      return isShown(full)
        ? full
        : fitted(
            says(() => "reassigned"),
            input.account
          );
    },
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
        (most, address) =>
          `Change the account's own comment ${quoted(input.content_now, most)} in ${docOf(input)} to say ${quoted(input.content, most)}${mentioned(input.content, address)}. ${TOLD}`,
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

/**
 * A published document can "Automatically republish when changes are made":
 * https://support.google.com/docs/answer/183965
 * And Google gives a document "without suggestions" to whoever may only view it, so accepting one shows
 * them its words for the first time (SuggestionsViewMode, DEFAULT_FOR_CURRENT_ACCESS):
 * https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get
 */
const SHOWN_THEN =
  "; viewers then see the change, and a published copy may too";

export const {
  contract: acceptSuggestion,
  describe: describeAcceptSuggestion,
} = asking({
  description:
    "Accepts a suggested edit of a Google Doc, as the tick on the suggestion does; it needs edit access. Those who may only view the document see the change from then on: Google shows them no suggestions. If it is published to the web, so may its readers there.",
  error: AskFailure,
  id: "google-docs::suggestions::accept",
  input: Schema.Struct(decided),
  line: (input) =>
    fitted(
      (most) => `${decide("Accept", input, most)}${SHOWN_THEN}`,
      input.account
    ),
  output: Edited,
});

export const {
  contract: rejectSuggestion,
  describe: describeRejectSuggestion,
} = asking({
  description:
    "Rejects a suggested edit of a Google Doc, as the cross on it does; it needs edit access, unless the account made the suggestion.",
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
