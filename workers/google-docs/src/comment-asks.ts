// The contracts of what reaches the others in a Google Doc's threads: commenting, replying, taking
// one's own words back, and deciding on suggestions. Each runs once the person approved exactly that
// call, so each carries what an id does not tell them: the document's title, who began the thread
// and with which words. The worker reads those again before it changes anything (threads-now.ts).
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { asking } from "google-suite/asking";
import { allNamed } from "google-suite/mentions";
import { ENOUGH, clearest, knownBy } from "google-suite/words";
import {
  address,
  approvalLine,
  cut,
  exact,
  joined,
  line,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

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
  line`the Google Doc ${exact(input.document_title)}`;

const by = (name: string | null) =>
  name === null ? line`by someone anonymous` : line`by ${exact(name)}`;

const withReplies = (authors: readonly (string | null)[]) => {
  if (authors.length === 0) {
    return nothing;
  }
  const who = [...new Set(authors)].map((each) =>
    each === null ? line`someone anonymous` : exact(each)
  );
  return line` with ${authors.length === 1 ? line`its reply` : line`its ${authors.length} replies`} by ${joined(who)}`;
};

export const { contract: createComment, describe: describeCreateComment } =
  asking({
    title: "Write a comment",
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
      approvalLine(
        line`Comment ${cut(input.content)}${mentioned(input.content, input.assignee_email)} on ${cut(input.on_text)} in ${docOf(input)}${handedTo(input.assignee_email)}. ${TOLD}`,
        { account: input.account }
      ),
    output: Schema.Struct({ ...editedFields, comment_id: Schema.String }),
  });

const ACTIONS = { REOPEN: "reopen", RESOLVE: "resolve" } as const;
const BEGIN = { REOPEN: "Reopen", RESOLVE: "Resolve" } as const;

export const { contract: replyComment, describe: describeReplyComment } =
  asking({
    title: "Reply to a comment",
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
      const { action, content: words } = input;
      const kind = input.comment_id === undefined ? "suggestion" : "comment";
      const does =
        words === undefined
          ? own(BEGIN[action ?? "RESOLVE"])
          : line`Reply ${cut(words)}${mentioned(words, input.assignee_email)} to${action === undefined ? nothing : line` and ${own(ACTIONS[action])}`}`;
      // From whom it is taken is always said, and without room for it the call is refused; the end is
      // said shorter where even cut texts leave none.
      const how =
        input.assigned_now === undefined
          ? undefined
          : line`reassigned from ${address(input.assigned_now)}`;
      const ends =
        how === undefined ? [TOLD] : [TOLD, line`Others in it may too`];
      return clearest(
        ends.map((told) =>
          approvalLine(
            line`${does} the ${own(kind)} ${by(input.thread_author)}, ${cut(input.thread_text)}, in ${docOf(input)}${handedTo(input.assignee_email, how)}. ${told}`,
            { account: input.account }
          )
        )
      );
    },
    output: Schema.Struct({ ...editedFields, post_id: Schema.String }),
  });

export const { contract: updateComment, describe: describeUpdateComment } =
  asking({
    title: "Edit a comment",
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
      approvalLine(
        line`Change the account's own comment ${cut(input.content_now)} in ${docOf(input)} to say ${cut(input.content)}${mentioned(input.content)}. ${TOLD}`,
        { account: input.account }
      ),
    output: Edited,
  });

export const { contract: deleteComment, describe: describeDeleteComment } =
  asking({
    title: "Delete a comment",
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
      knownBy(input.thread_text, (text) =>
        approvalLine(
          line`Delete for good, for everyone, the account's own comment ${text}${withReplies(input.reply_authors)} in ${docOf(input)}`,
          { account: input.account }
        )
      ),
    output: Edited,
  });

export const { contract: deleteReply, describe: describeDeleteReply } = asking({
  title: "Delete a reply",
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
    knownBy(input.content_now, (text) =>
      approvalLine(
        line`Delete for good, for everyone, the account's own reply ${text} in ${docOf(input)}`,
        { account: input.account }
      )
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
const changing = (summary: string) =>
  summary === "" ? line`(Google does not say what it changes)` : cut(summary);

const decided = {
  ...suggestion,
  suggested_by: author,
};
interface Decided {
  readonly document_title: string;
  readonly suggested_by: string | null;
  readonly summary: string;
}
const decide = (verb: Said, input: Decided) =>
  line`${verb} the suggestion ${by(input.suggested_by)} in ${docOf(input)}: ${changing(input.summary)}. They may be told`;

/**
 * A published document can "Automatically republish when changes are made":
 * https://support.google.com/docs/answer/183965
 * And Google gives a document "without suggestions" to whoever may only view it, so accepting one shows
 * them its words for the first time (SuggestionsViewMode, DEFAULT_FOR_CURRENT_ACCESS):
 * https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get
 */
const SHOWN_THEN = line`; viewers then see the change, and a published copy may too`;

export const {
  contract: acceptSuggestion,
  describe: describeAcceptSuggestion,
} = asking({
  title: "Accept a suggested edit",
  description:
    "Accepts a suggested edit of a Google Doc, as the tick on the suggestion does; it needs edit access. Those who may only view the document see the change from then on: Google shows them no suggestions. If it is published to the web, so may its readers there.",
  error: AskFailure,
  id: "google-docs::suggestions::accept",
  input: Schema.Struct(decided),
  line: (input) =>
    approvalLine(line`${decide(line`Accept`, input)}${SHOWN_THEN}`, {
      account: input.account,
    }),
  output: Edited,
});

export const {
  contract: rejectSuggestion,
  describe: describeRejectSuggestion,
} = asking({
  title: "Reject a suggested edit",
  description:
    "Rejects a suggested edit of a Google Doc, as the cross on it does; it needs edit access, unless the account made the suggestion.",
  error: AskFailure,
  id: "google-docs::suggestions::reject",
  input: Schema.Struct(decided),
  line: (input) =>
    approvalLine(decide(line`Reject`, input), { account: input.account }),
  output: Edited,
});

export const {
  contract: deleteSuggestion,
  describe: describeDeleteSuggestion,
} = asking({
  title: "Withdraw a suggested edit",
  description:
    "Withdraws a suggestion of a Google Doc that the account made itself, for good, with everyone's replies to it.",
  error: AskFailure,
  id: "google-docs::suggestions::delete",
  input: Schema.Struct({ ...suggestion, reply_authors: replyAuthors }),
  line: (input) =>
    approvalLine(
      line`Withdraw for good the account's own suggestion${withReplies(input.reply_authors)} in ${docOf(input)}: ${changing(input.summary)}`,
      { account: input.account }
    ),
  output: Edited,
});
